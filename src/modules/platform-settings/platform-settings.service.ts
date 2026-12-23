import { Injectable } from '@nestjs/common';
import { and, eq, isNotNull, isNull } from 'drizzle-orm';
import { AuditService } from '../../core/audit/audit.service.js';
import type { AuthUser } from '../../core/auth/auth-user.js';
import { DatabaseService } from '../../core/database/database.service.js';
import {
  platformSettings,
  profiles,
  sessions,
  users,
} from '../../core/database/schema/index.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import type {
  PlatformSettingsResponse,
  UpdatePlatformSettingsDto,
} from './dto/platform-settings.dto.js';

/**
 * The Super Admin's platform-wide switches. Every switch is off until an admin turns it on.
 * Turning "Switch account" off ends every parked account session at once, so a browser goes back to one account.
 * "Email Server" off hides the page and sends every conference's email through the platform's sender; saved settings stay.
 */
@Injectable()
export class PlatformSettingsService {
  constructor(
    private readonly database: DatabaseService,
    private readonly audit: AuditService,
  ) {}

  /** Is "Switch account" on? A failed read counts as off (the safe, old behaviour). */
  async multiAccountEnabled(): Promise<boolean> {
    try {
      const [row] = await this.database.db
        .select({ on: platformSettings.multiAccountEnabled })
        .from(platformSettings)
        .where(eq(platformSettings.id, 1));
      return row?.on ?? false;
    } catch {
      return false;
    }
  }

  /** Is the Email Server (a conference's own SMTP server) available? A failed read counts as off. */
  async emailServerEnabled(): Promise<boolean> {
    try {
      const [row] = await this.database.db
        .select({ on: platformSettings.emailServerEnabled })
        .from(platformSettings)
        .where(eq(platformSettings.id, 1));
      return row?.on ?? false;
    } catch {
      return false;
    }
  }

  async forAdmin(): Promise<PlatformSettingsResponse> {
    const [row] = await this.database.db
      .select({
        on: platformSettings.multiAccountEnabled,
        emailServer: platformSettings.emailServerEnabled,
        updatedAt: platformSettings.updatedAt,
        firstName: profiles.firstName,
        lastName: profiles.lastName,
        email: users.email,
      })
      .from(platformSettings)
      .leftJoin(users, eq(users.id, platformSettings.updatedBy))
      .leftJoin(profiles, eq(profiles.id, platformSettings.updatedBy))
      .where(eq(platformSettings.id, 1));
    if (!row) {
      return {
        multiAccountEnabled: false,
        emailServerEnabled: false,
        updatedAt: null,
        updatedByName: null,
      };
    }
    const name =
      [row.firstName, row.lastName].filter((x) => x && x.trim()).join(' ') ||
      row.email ||
      null;
    return {
      multiAccountEnabled: row.on,
      emailServerEnabled: row.emailServer,
      updatedAt: row.updatedAt.toISOString(),
      updatedByName: name,
    };
  }

  async update(
    admin: AuthUser,
    dto: UpdatePlatformSettingsDto,
    client: ClientInfo,
  ): Promise<PlatformSettingsResponse> {
    await this.database.transaction(async (tx) => {
      const [before] = await tx
        .select({
          multi: platformSettings.multiAccountEnabled,
          emailServer: platformSettings.emailServerEnabled,
        })
        .from(platformSettings)
        .where(eq(platformSettings.id, 1));
      const was = {
        multi: before?.multi ?? false,
        emailServer: before?.emailServer ?? false,
      };
      const next = {
        multi: dto.multiAccountEnabled ?? was.multi,
        emailServer: dto.emailServerEnabled ?? was.emailServer,
      };
      const values = {
        multiAccountEnabled: next.multi,
        emailServerEnabled: next.emailServer,
        updatedBy: admin.id,
        updatedAt: new Date(),
      };
      await tx
        .insert(platformSettings)
        .values({ id: 1, ...values })
        .onConflictDoUpdate({ target: platformSettings.id, set: values });
      if (dto.multiAccountEnabled !== undefined) {
        let ended = 0;
        if (!next.multi) {
          // Off: every account parked in a browser is signed out now.
          const done = await tx
            .update(sessions)
            .set({ revokedAt: new Date(), revokedReason: 'multi_account_off' })
            .where(
              and(isNotNull(sessions.parkedAt), isNull(sessions.revokedAt)),
            )
            .returning({ id: sessions.id });
          ended = done.length;
        }
        await this.audit.record(
          {
            action: 'platform_settings.multi_account',
            actorId: admin.id,
            entityType: 'platform_settings',
            entityId: '1',
            client,
            data: {
              from: was.multi,
              to: next.multi,
              parkedSessionsEnded: ended,
            },
          },
          tx,
        );
      }
      if (dto.emailServerEnabled !== undefined) {
        await this.audit.record(
          {
            action: 'platform_settings.email_server',
            actorId: admin.id,
            entityType: 'platform_settings',
            entityId: '1',
            client,
            data: { from: was.emailServer, to: next.emailServer },
          },
          tx,
        );
      }
    });
    return this.forAdmin();
  }
}
