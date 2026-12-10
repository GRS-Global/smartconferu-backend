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
  AdminSystemNoticeResponse,
  NoticeTone,
  ShowSystemNoticeDto,
  ShowUpdatingScreenDto,
  SystemNoticeResponse,
  SystemNoticeView,
  UpdatingScreenView,
} from './dto/system-notice.dto.js';

type NoticeRow = typeof systemNotice.$inferSelect;

/** Showing right now: switched on, and its hide time (if any) not reached. */
export const isShowing = (row: NoticeRow, now = new Date()): boolean =>
  row.active &&
  row.message !== '' &&
  (!row.hideAt || row.hideAt.getTime() > now.getTime());

/** The "System is updating" screen is on: switched on, and its end time not reached. */
export const isUpdating = (row: NoticeRow, now = new Date()): boolean =>
  Boolean(
    row.updatingSince &&
    row.updatingUntil &&
    row.updatingUntil.getTime() > now.getTime(),
  );

const view = (row: NoticeRow): SystemNoticeView => ({
  message: row.message,
  tone: row.tone as NoticeTone,
  hideAt: row.hideAt?.toISOString() ?? null,
  updatedAt: row.updatedAt.toISOString(),
});

const updatingView = (row: NoticeRow | null): UpdatingScreenView | null =>
  row?.updatingSince && row.updatingUntil && isUpdating(row)
    ? {
        since: row.updatingSince.toISOString(),
        until: row.updatingUntil.toISOString(),
      }
    : null;

/**
 * The Super Admin's "System update notice" page: two switches on the one row of `system_notice`.
 * - The notice: a message at the top of every screen, to warn people before an update.
 * - The "System is updating" screen: over every screen while an update runs (the backend or the
 *   website), until an admin turns it off or its time runs out.
 * Each shows only when an admin turns it on. A change is pushed at once to every open screen (live
 * events, to all streams); a screen opened later reads it from GET /system-notice. (The app also
 * shows the updating screen by itself when the server can't be reached, see LiveEventsService.)
 */
@Injectable()
export class SystemNoticeService {
  constructor(
    private readonly database: DatabaseService,
    private readonly live: LiveEventsService,
    private readonly audit: AuditService,
  ) {}

  /** For everyone, signed in or not. */
  async current(): Promise<SystemNoticeResponse> {
    const row = await this.row(this.database.db);
    return {
      notice: row && isShowing(row) ? view(row) : null,
      updating: updatingView(row),
    };
  }

  /** The admin page: the last message, shown or not, and the updating screen. */
  async forAdmin(): Promise<AdminSystemNoticeResponse> {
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
      return { notice: null, updating: null };
    }
    const name =
      [found.firstName, found.lastName]
        .filter((x) => x && x.trim())
        .join(' ') ||
      found.email ||
      null;
    return {
      // Only the updating screen was ever used: there is no message yet.
      notice:
        found.notice.message === ''
          ? null
          : Object.assign(view(found.notice), {
              active: isShowing(found.notice),
              updatedByName: name,
            }),
      updating: updatingView(found.notice),
    };
  }

  async show(
    admin: AuthUser,
    dto: ShowSystemNoticeDto,
    client: ClientInfo,
  ): Promise<AdminSystemNoticeResponse> {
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
    return this.forAdmin();
  }

  async hide(
    admin: AuthUser,
    client: ClientInfo,
  ): Promise<AdminSystemNoticeResponse> {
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

  /** Turns the "System is updating" screen on for everyone. Already on: same start, new end time. */
  async startUpdating(
    admin: AuthUser,
    dto: ShowUpdatingScreenDto,
    client: ClientInfo,
  ): Promise<AdminSystemNoticeResponse> {
    await this.database.transaction(async (tx) => {
      const row = await this.row(tx);
      const now = new Date();
      const values = {
        // Already on: it is the same update, so screens that have it open keep it open.
        updatingSince:
          row?.updatingSince && isUpdating(row, now) ? row.updatingSince : now,
        updatingUntil: new Date(now.getTime() + dto.minutes * 60_000),
      };
      await tx
        .insert(systemNotice)
        .values({ id: 1, message: '', active: false, ...values })
        .onConflictDoUpdate({ target: systemNotice.id, set: values });
      await this.audit.record(
        {
          action: 'system_notice.updating_on',
          actorId: admin.id,
          entityType: 'system_notice',
          entityId: '1',
          client,
          data: { minutes: dto.minutes },
        },
        tx,
      );
      this.announceAfter(tx);
    });
    return this.forAdmin();
  }

  /** Turns the "System is updating" screen off: every screen shows "We're back". */
  async stopUpdating(
    admin: AuthUser,
    client: ClientInfo,
  ): Promise<AdminSystemNoticeResponse> {
    await this.database.transaction(async (tx) => {
      const row = await this.row(tx);
      if (!row || !isUpdating(row)) {
        return; // already off
      }
      await tx
        .update(systemNotice)
        .set({ updatingSince: null, updatingUntil: null })
        .where(eq(systemNotice.id, 1));
      await this.audit.record(
        {
          action: 'system_notice.updating_off',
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

  /** Once saved, every open screen gets both as they now are (null: not shown). */
  private announceAfter(executor: Executor): void {
    this.database.afterCommit(executor, async () => {
      await this.live.broadcast({
        type: 'system-notice',
        data: Object.assign({}, await this.current()),
      });
    });
  }
}
