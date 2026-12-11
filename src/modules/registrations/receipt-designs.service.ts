import { Injectable } from '@nestjs/common';
import { and, asc, eq, sql } from 'drizzle-orm';
import { AuditService } from '../../core/audit/audit.service.js';
import type { AuthUser } from '../../core/auth/auth-user.js';
import { DatabaseService } from '../../core/database/database.service.js';
import type { Executor, Tx } from '../../core/database/database.types.js';
import {
  profiles,
  receiptDesigns,
  registrationSettings,
} from '../../core/database/schema/index.js';
import { AppException } from '../../core/errors/app.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import {
  MAX_RECEIPT_DESIGN_BYTES,
  type CreateReceiptDesignDto,
  type ReceiptDesignResponse,
  type UpdateReceiptDesignDto,
} from './dto/receipt.dto.js';
import { ParticipantsService } from './participants.service.js';

type Row = typeof receiptDesigns.$inferSelect;

/** A design document must be an object with a list of elements, and stay small (pictures are references, never inside it). */
function checkDocument(design: Record<string, unknown>): void {
  if (!Array.isArray(design.elements)) {
    throw AppException.validation('The design is not a studio document.', [
      { field: 'design', errors: ['must have an elements list'] },
    ]);
  }
  if (Buffer.byteLength(JSON.stringify(design)) > MAX_RECEIPT_DESIGN_BYTES) {
    throw AppException.validation(
      'The design is too large. Use pictures from the library instead of pasting them in.',
      [{ field: 'design', errors: ['at most 2 MB'] }],
    );
  }
}

/**
 * A conference's payment-receipt designs (chairs), made in the same design studio as certificates. One of them is in use
 * (registration_settings.active_design_id) and every receipt is drawn with it. The web app creates the conference's Default design from
 * its Classic template the first time Registration is opened; after that the chair adds designs from the templates, customises,
 * duplicates, renames, deletes them (not the one in use) and switches the one in use. Saves of the document itself (the studio saves as
 * the chair edits) are not in the Activity Logs; the other changes are.
 */
@Injectable()
export class ReceiptDesignsService {
  constructor(
    private readonly database: DatabaseService,
    private readonly participants: ParticipantsService,
    private readonly audit: AuditService,
  ) {}

  async list(
    user: AuthUser,
    conferenceId: string,
  ): Promise<ReceiptDesignResponse[]> {
    const db = this.database.db;
    await this.participants.requireChair(db, user, conferenceId);
    const [rows, active] = await Promise.all([
      db
        .select({
          d: receiptDesigns,
          by: sql<
            string | null
          >`nullif(trim(${profiles.firstName} || ' ' || ${profiles.lastName}), '')`,
        })
        .from(receiptDesigns)
        .leftJoin(profiles, eq(profiles.id, receiptDesigns.updatedBy))
        .where(eq(receiptDesigns.conferenceId, conferenceId))
        .orderBy(asc(receiptDesigns.createdAt)),
      this.activeId(db, conferenceId),
    ]);
    return rows.map((r) => this.toResponse(r.d, active, r.by));
  }

  async create(
    user: AuthUser,
    conferenceId: string,
    dto: CreateReceiptDesignDto,
    client: ClientInfo,
  ): Promise<ReceiptDesignResponse> {
    return this.database.transaction(async (tx) => {
      // Who may first: someone who isn't a chair gets 404 whatever they sent.
      await this.participants.requireChair(tx, user, conferenceId);
      checkDocument(dto.design);
      const [row] = await tx
        .insert(receiptDesigns)
        .values({
          conferenceId,
          name: dto.name,
          templateKey: dto.templateKey,
          design: dto.design,
          createdBy: user.id,
          updatedBy: user.id,
        })
        .returning();
      // The first design of a conference is the one in use.
      const active = await this.activeId(tx, conferenceId);
      if (dto.use || !active)
        await this.setActive(tx, conferenceId, row.id, user.id);
      await this.audit.record(
        {
          action: 'receipt.design_created',
          actorId: user.id,
          entityType: 'conference',
          entityId: conferenceId,
          client,
          data: { name: row.name, templateKey: row.templateKey },
        },
        tx,
      );
      return this.toResponse(row, dto.use || !active ? row.id : active, null);
    });
  }

  async update(
    user: AuthUser,
    conferenceId: string,
    id: string,
    dto: UpdateReceiptDesignDto,
    client: ClientInfo,
  ): Promise<ReceiptDesignResponse> {
    return this.database.transaction(async (tx) => {
      // Who may and which design first, so a stranger or a wrong id gets 404, not a 400.
      await this.participants.requireChair(tx, user, conferenceId);
      const before = await this.find(tx, conferenceId, id);
      if (dto.design) checkDocument(dto.design);
      const [row] = await tx
        .update(receiptDesigns)
        .set({
          ...(dto.name !== undefined ? { name: dto.name } : {}),
          ...(dto.templateKey !== undefined
            ? { templateKey: dto.templateKey }
            : {}),
          ...(dto.design !== undefined ? { design: dto.design } : {}),
          updatedBy: user.id,
          updatedAt: new Date(),
        })
        .where(eq(receiptDesigns.id, id))
        .returning();
      // A rename is worth a line in the Activity Logs; the studio's autosaves are not.
      if (dto.name !== undefined && dto.name !== before.name) {
        await this.audit.record(
          {
            action: 'receipt.design_renamed',
            actorId: user.id,
            entityType: 'conference',
            entityId: conferenceId,
            client,
            data: { name: row.name, before: before.name },
          },
          tx,
        );
      }
      return this.toResponse(row, await this.activeId(tx, conferenceId), null);
    });
  }

  /** Deletes a design; the one in use can't be deleted (switch to another first). */
  async remove(
    user: AuthUser,
    conferenceId: string,
    id: string,
    client: ClientInfo,
  ): Promise<void> {
    await this.database.transaction(async (tx) => {
      await this.participants.requireChair(tx, user, conferenceId);
      const row = await this.find(tx, conferenceId, id);
      if ((await this.activeId(tx, conferenceId)) === id) {
        throw AppException.businessRule(
          'This design is in use. Use another design first, then delete it.',
        );
      }
      await tx.delete(receiptDesigns).where(eq(receiptDesigns.id, id));
      await this.audit.record(
        {
          action: 'receipt.design_deleted',
          actorId: user.id,
          entityType: 'conference',
          entityId: conferenceId,
          client,
          data: { name: row.name },
        },
        tx,
      );
    });
  }

  /** Makes a design the one every receipt of the conference uses. */
  async use(
    user: AuthUser,
    conferenceId: string,
    id: string,
    client: ClientInfo,
  ): Promise<ReceiptDesignResponse> {
    return this.database.transaction(async (tx) => {
      await this.participants.requireChair(tx, user, conferenceId);
      const row = await this.find(tx, conferenceId, id);
      await this.setActive(tx, conferenceId, id, user.id);
      await this.audit.record(
        {
          action: 'receipt.design_used',
          actorId: user.id,
          entityType: 'conference',
          entityId: conferenceId,
          client,
          data: { name: row.name },
        },
        tx,
      );
      return this.toResponse(row, id, null);
    });
  }

  private async find(
    tx: Executor,
    conferenceId: string,
    id: string,
  ): Promise<Row> {
    const [row] = await tx
      .select()
      .from(receiptDesigns)
      .where(
        and(
          eq(receiptDesigns.id, id),
          eq(receiptDesigns.conferenceId, conferenceId),
        ),
      );
    if (!row) throw AppException.notFound('The design');
    return row;
  }

  private async activeId(
    executor: Executor,
    conferenceId: string,
  ): Promise<string | null> {
    const [row] = await executor
      .select({ id: registrationSettings.activeDesignId })
      .from(registrationSettings)
      .where(eq(registrationSettings.conferenceId, conferenceId));
    return row?.id ?? null;
  }

  private async setActive(
    tx: Tx,
    conferenceId: string,
    id: string,
    userId: string,
  ): Promise<void> {
    await tx
      .insert(registrationSettings)
      .values({ conferenceId, activeDesignId: id, updatedBy: userId })
      .onConflictDoUpdate({
        target: registrationSettings.conferenceId,
        set: { activeDesignId: id, updatedBy: userId, updatedAt: new Date() },
      });
  }

  private toResponse(
    row: Row,
    activeId: string | null,
    updatedByName: string | null,
  ): ReceiptDesignResponse {
    return {
      id: row.id,
      name: row.name,
      templateKey: row.templateKey,
      design: row.design as Record<string, unknown>,
      inUse: row.id === activeId,
      updatedByName,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}
