import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { and, asc, eq } from 'drizzle-orm';
import { AuditService } from '../../core/audit/audit.service.js';
import type { AuthUser } from '../../core/auth/auth-user.js';
import { DatabaseService } from '../../core/database/database.service.js';
import { receiptSignatures } from '../../core/database/schema/index.js';
import { AppException } from '../../core/errors/app.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { FileStorage } from '../../core/storage/file-storage.js';
import { SignedLinks } from '../../core/storage/signed-links.js';
import { storagePaths } from '../../core/storage/storage-paths.js';
import {
  IMAGE_KINDS,
  type UploadedImage,
} from '../certificates/image-kinds.js';
import type {
  CreateReceiptSignatureDto,
  ReceiptSignatureResponse,
} from './dto/receipt.dto.js';
import { ParticipantsService } from './participants.service.js';

export const RECEIPT_SIGNATURE_MAX_BYTES = 1024 * 1024;

type Row = typeof receiptSignatures.$inferSelect;
const toResponse = (r: Row, links: SignedLinks): ReceiptSignatureResponse => ({
  id: r.id,
  name: r.name,
  designation: r.designation,
  isDefault: r.isDefault,
  createdAt: r.createdAt.toISOString(),
  imageUrl: links.receiptSignature(r.id),
});

/**
 * The signatures a conference prints on its payment receipts (its own, not the certificates'). A chair adds one when it is first
 * needed (from the payment form) and picks it again for the next payments, or adds another. The first one is the default: a payment
 * without a chosen signature prints it. The pictures are read through signed links that expire within the hour (core/storage/signed-links.ts).
 */
@Injectable()
export class ReceiptSignaturesService {
  constructor(
    private readonly database: DatabaseService,
    private readonly participants: ParticipantsService,
    private readonly storage: FileStorage,
    private readonly audit: AuditService,
    private readonly links: SignedLinks,
  ) {}

  async list(
    user: AuthUser,
    conferenceId: string,
  ): Promise<ReceiptSignatureResponse[]> {
    const db = this.database.db;
    await this.participants.requireChair(db, user, conferenceId);
    const rows = await db
      .select()
      .from(receiptSignatures)
      .where(eq(receiptSignatures.conferenceId, conferenceId))
      .orderBy(asc(receiptSignatures.createdAt));
    return rows.map((r) => toResponse(r, this.links));
  }

  async create(
    user: AuthUser,
    conferenceId: string,
    fields: CreateReceiptSignatureDto,
    file: UploadedImage | undefined,
    client: ClientInfo,
  ): Promise<ReceiptSignatureResponse> {
    await this.participants.requireChair(this.database.db, user, conferenceId);
    if (!file?.buffer?.length) {
      throw AppException.validation('Choose the signature picture to upload.');
    }
    if (file.size > RECEIPT_SIGNATURE_MAX_BYTES) {
      throw AppException.validation(
        'That picture is larger than 1 MB. Please use a smaller one.',
      );
    }
    const kind = IMAGE_KINDS.find((k) => k.is(file.buffer));
    if (!kind) {
      throw AppException.validation(
        'A signature must be a PNG (transparent works best), JPG or WebP picture.',
      );
    }
    const id = randomUUID();
    const path = storagePaths.receiptSignature(conferenceId, id, kind.ext);
    await this.storage.put(path, file.buffer, kind.mime);
    try {
      const row = await this.database.transaction(async (tx) => {
        const [first] = await tx
          .select({ id: receiptSignatures.id })
          .from(receiptSignatures)
          .where(eq(receiptSignatures.conferenceId, conferenceId))
          .limit(1);
        const [created] = await tx
          .insert(receiptSignatures)
          .values({
            id,
            conferenceId,
            name: fields.name,
            designation: fields.designation ?? '',
            storagePath: path,
            contentType: kind.mime,
            sizeBytes: file.size,
            // The first signature of a conference is its default.
            isDefault: !first,
            createdBy: user.id,
          })
          .returning();
        await this.audit.record(
          {
            action: 'receipt.signature_added',
            actorId: user.id,
            entityType: 'conference',
            entityId: conferenceId,
            client,
            data: { name: created.name, designation: created.designation },
          },
          tx,
        );
        return created;
      });
      return toResponse(row, this.links);
    } catch (error) {
      await this.storage.delete(path).catch(() => undefined);
      throw error;
    }
  }

  /**
   * Removes a signature. Payments that chose it print the default one from then on; when it was the default, the oldest of the others
   * becomes the default. The picture stays in storage, so receipts already downloaded are not affected.
   */
  async remove(
    user: AuthUser,
    conferenceId: string,
    id: string,
    client: ClientInfo,
  ): Promise<void> {
    await this.database.transaction(async (tx) => {
      await this.participants.requireChair(tx, user, conferenceId);
      const [row] = await tx
        .delete(receiptSignatures)
        .where(
          and(
            eq(receiptSignatures.id, id),
            eq(receiptSignatures.conferenceId, conferenceId),
          ),
        )
        .returning();
      if (!row) throw AppException.notFound('The signature');
      if (row.isDefault) {
        const [next] = await tx
          .select({ id: receiptSignatures.id })
          .from(receiptSignatures)
          .where(eq(receiptSignatures.conferenceId, conferenceId))
          .orderBy(asc(receiptSignatures.createdAt))
          .limit(1);
        if (next) {
          await tx
            .update(receiptSignatures)
            .set({ isDefault: true })
            .where(eq(receiptSignatures.id, next.id));
        }
      }
      await this.audit.record(
        {
          action: 'receipt.signature_removed',
          actorId: user.id,
          entityType: 'conference',
          entityId: conferenceId,
          client,
          data: { name: row.name, designation: row.designation },
        },
        tx,
      );
    });
  }

  /** Makes a signature the default: payments without a chosen signature print it. */
  async makeDefault(
    user: AuthUser,
    conferenceId: string,
    id: string,
    client: ClientInfo,
  ): Promise<ReceiptSignatureResponse[]> {
    return this.database.transaction(async (tx) => {
      await this.participants.requireChair(tx, user, conferenceId);
      const [row] = await tx
        .select()
        .from(receiptSignatures)
        .where(
          and(
            eq(receiptSignatures.id, id),
            eq(receiptSignatures.conferenceId, conferenceId),
          ),
        );
      if (!row) throw AppException.notFound('The signature');
      // One default per conference (a unique index): the old one first.
      await tx
        .update(receiptSignatures)
        .set({ isDefault: false })
        .where(eq(receiptSignatures.conferenceId, conferenceId));
      await tx
        .update(receiptSignatures)
        .set({ isDefault: true })
        .where(eq(receiptSignatures.id, id));
      await this.audit.record(
        {
          action: 'receipt.signature_default',
          actorId: user.id,
          entityType: 'conference',
          entityId: conferenceId,
          client,
          data: { name: row.name },
        },
        tx,
      );
      const rows = await tx
        .select()
        .from(receiptSignatures)
        .where(eq(receiptSignatures.conferenceId, conferenceId))
        .orderBy(asc(receiptSignatures.createdAt));
      return rows.map((r) => toResponse(r, this.links));
    });
  }

  /** The picture, by its random id (no sign-in: it is printed on every receipt that uses it). */
  async image(id: string): Promise<{ data: Buffer; contentType: string }> {
    const [row] = await this.database.db
      .select()
      .from(receiptSignatures)
      .where(eq(receiptSignatures.id, id));
    if (!row) throw AppException.notFound('The signature');
    return {
      data: await this.storage.get(row.storagePath),
      contentType: row.contentType,
    };
  }
}
