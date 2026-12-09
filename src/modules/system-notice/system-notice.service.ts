import { Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { AuditService } from '../../core/audit/audit.service.js';
import type { AuthUser } from '../../core/auth/auth-user.js';
import { DatabaseService } from '../../core/database/database.service.js';
import type { Executor } from '../../core/database/database.types.js';
import {
  profiles,
  systemNotice,
  users,
} from '../../core/database/schema/index.js';
import { AppException } from '../../core/errors/app.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { LiveEventsService } from '../../core/realtime/live-events.service.js';
import type {
  AdminSystemNotice,
  NoticeTone,
  ShowSystemNoticeDto,
  SystemNoticeView,
} from './dto/system-notice.dto.js';

type NoticeRow = typeof systemNotice.$inferSelect;

/** Showing right now: switched on, and its hide time (if any) not reached. */
export const isShowing = (row: NoticeRow, now = new Date()): boolean =>
  row.active && (!row.hideAt || row.hideAt.getTime() > now.getTime());

const view = (row: NoticeRow): SystemNoticeView => ({
  message: row.message,
  tone: row.tone as NoticeTone,
  hideAt: row.hideAt?.toISOString() ?? null,
  updatedAt: row.updatedAt.toISOString(),
});

/**
 * The Super Admin's "System update notice": a message at the top of every screen, to warn people
 * before an update. It only shows when an admin turns it on. Turning it on or off pushes it at once
 * to every open screen (live events, to all streams); a screen opened later reads it from
 * GET /system-notice. (The "System is updating" screen during the restart itself needs nothing
 * here: the app shows it when the server stops, see LiveEventsService.)
 */
@Injectable()
export class SystemNoticeService {
  constructor(
    private readonly database: DatabaseService,
    private readonly live: LiveEventsService,
    private readonly audit: AuditService,
  ) {}

  /** For everyone, signed in or not. */
  async current(): Promise<SystemNoticeView | null> {
    const row = await this.row(this.database.db);
    return row && isShowing(row) ? view(row) : null;
  }

  /** The admin page: the last message, shown or not. */
  async forAdmin(): Promise<AdminSystemNotice | null> {
    const [found] = await this.database.db
      .select({
        notice: systemNotice,
        firstName: profiles.firstName,
        lastName: profiles.lastName,
        email: users.email,
      })
      .from(systemNotice)
      .leftJoin(users, eq(users.id, systemNotice.updatedBy))
      .leftJoin(profiles, eq(profiles.id, systemNotice.updatedBy))
      .where(eq(systemNotice.id, 1));
    if (!found) {
      return null;
    }
    const name =
      [found.firstName, found.lastName]
        .filter((x) => x && x.trim())
        .join(' ') ||
      found.email ||
      null;
    return Object.assign(view(found.notice), {
      active: isShowing(found.notice),
      updatedByName: name,
    });
  }

  async show(
    admin: AuthUser,
    dto: ShowSystemNoticeDto,
    client: ClientInfo,
  ): Promise<AdminSystemNotice> {
    const hideAt = dto.hideAt ? new Date(dto.hideAt) : null;
    if (hideAt && hideAt.getTime() <= Date.now()) {
      throw AppException.validation(
        'The time to hide it has already passed. Choose a later one.',
      );
    }
    const values = {
      message: dto.message,
      tone: dto.tone,
      active: true,
      hideAt,
      updatedBy: admin.id,
      updatedAt: new Date(),
    };
    await this.database.transaction(async (tx) => {
      await tx
        .insert(systemNotice)
        .values({ id: 1, ...values })
        .onConflictDoUpdate({ target: systemNotice.id, set: values });
      await this.audit.record(
        {
          action: 'system_notice.shown',
          actorId: admin.id,
          entityType: 'system_notice',
          entityId: '1',
          client,
          data: { message: dto.message, tone: dto.tone, hideAt: dto.hideAt },
        },
        tx,
      );
      this.announceAfter(tx);
    });
    return (await this.forAdmin())!;
  }

  async hide(
    admin: AuthUser,
    client: ClientInfo,
  ): Promise<AdminSystemNotice | null> {
    await this.database.transaction(async (tx) => {
      const row = await this.row(tx);
      if (!row?.active) {
        return; // already off
      }
      await tx
        .update(systemNotice)
        .set({ active: false, updatedBy: admin.id, updatedAt: new Date() })
        .where(eq(systemNotice.id, 1));
      await this.audit.record(
        {
          action: 'system_notice.hidden',
          actorId: admin.id,
          entityType: 'system_notice',
          entityId: '1',
          client,
        },
        tx,
      );
      this.announceAfter(tx);
    });
    return this.forAdmin();
  }

  private async row(executor: Executor): Promise<NoticeRow | null> {
    const [row] = await executor
      .select()
      .from(systemNotice)
      .where(eq(systemNotice.id, 1));
    return row ?? null;
  }

  /** Once saved, every open screen gets the notice as it now is (null: hide it). */
  private announceAfter(executor: Executor): void {
    this.database.afterCommit(executor, async () => {
      await this.live.broadcast({
        type: 'system-notice',
        data: { notice: await this.current() },
      });
    });
  }
}
