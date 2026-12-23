import { Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { AuditService } from '../../core/audit/audit.service.js';
import type { AuthUser } from '../../core/auth/auth-user.js';
import { DatabaseService } from '../../core/database/database.service.js';
import type { Executor } from '../../core/database/database.types.js';
import { conferenceSmtpSettings } from '../../core/database/schema/index.js';
import {
  ConferenceSmtpStore,
  fromHeader,
} from '../../core/email/conference-smtp.store.js';
import { EmailRecipientsService } from '../../core/email/email-recipients.service.js';
import { AppException } from '../../core/errors/app.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import * as rules from '../../core/rbac/access-rules.js';
import { AccessService } from '../../core/rbac/access.service.js';
import type {
  SaveSmtpDto,
  SmtpSettingsResponse,
  SmtpTestResponse,
} from './dto/smtp.dto.js';

type Row = typeof conferenceSmtpSettings.$inferSelect;

const EMPTY: SmtpSettingsResponse = {
  configured: false,
  host: null,
  port: null,
  secure: false,
  username: null,
  passwordSet: false,
  fromName: null,
  fromEmail: null,
  replyTo: null,
  enabled: false,
  verifiedAt: null,
  lastError: null,
  lastErrorAt: null,
};

/** What a chair sees: never the password. */
const toResponse = (row: Row | undefined): SmtpSettingsResponse =>
  row
    ? {
        configured: true,
        host: row.host,
        port: row.port,
        secure: row.secure,
        username: row.username,
        passwordSet: true,
        fromName: row.fromName,
        fromEmail: row.fromEmail,
        replyTo: row.replyTo,
        enabled: row.enabled,
        verifiedAt: row.verifiedAt?.toISOString() ?? null,
        lastError: row.lastError,
        lastErrorAt: row.lastErrorAt?.toISOString() ?? null,
      }
    : EMPTY;

/** Conference Settings > Email Server: the chair's own SMTP server for the conference's emails. */
@Injectable()
export class ConferenceSmtpService {
  constructor(
    private readonly database: DatabaseService,
    private readonly access: AccessService,
    private readonly store: ConferenceSmtpStore,
    private readonly recipients: EmailRecipientsService,
    private readonly audit: AuditService,
  ) {}

  private async requireChair(
    user: AuthUser,
    conferenceId: string,
    executor: Executor,
  ) {
    const access = await this.access.requireConference(
      user,
      conferenceId,
      executor,
    );
    if (!rules.canManageEmailTemplates(access)) {
      throw AppException.forbidden(
        'Only a chair of this conference can manage its email server.',
      );
    }
    if (!(await this.store.platformEnabled())) {
      throw AppException.forbidden(
        'The Email Server is not available on this platform.',
      );
    }
  }

  async get(
    user: AuthUser,
    conferenceId: string,
  ): Promise<SmtpSettingsResponse> {
    await this.requireChair(user, conferenceId, this.database.db);
    return toResponse(await this.store.rowOf(conferenceId));
  }

  async save(
    user: AuthUser,
    conferenceId: string,
    dto: SaveSmtpDto,
    client: ClientInfo,
  ): Promise<SmtpSettingsResponse> {
    await this.requireChair(user, conferenceId, this.database.db);
    try {
      await this.store.assertHostAllowed(dto.host);
    } catch (error) {
      throw AppException.validation(
        error instanceof Error ? error.message : 'This server cannot be used.',
      );
    }
    const saved = await this.database.transaction(async (tx) => {
      const [old] = await tx
        .select()
        .from(conferenceSmtpSettings)
        .where(eq(conferenceSmtpSettings.conferenceId, conferenceId))
        .for('update');
      if (!old && !dto.password) {
        throw AppException.validation('Enter the password of the mail server.');
      }
      const password = dto.password
        ? this.store.seal(dto.password)
        : old!.passwordEncrypted;
      const fromEmail = dto.fromEmail.toLowerCase();
      // A change to how we connect or who we send as must be tested again before the server is used.
      const reconnect =
        !old ||
        old.host !== dto.host ||
        old.port !== dto.port ||
        old.secure !== dto.secure ||
        old.username !== dto.username ||
        old.fromEmail !== fromEmail ||
        Boolean(dto.password);
      const values = {
        host: dto.host,
        port: dto.port,
        secure: dto.secure,
        username: dto.username,
        passwordEncrypted: password,
        fromName: dto.fromName ?? null,
        fromEmail,
        replyTo: dto.replyTo ? dto.replyTo.toLowerCase() : null,
        updatedBy: user.id,
        updatedAt: new Date(),
        ...(reconnect
          ? {
              enabled: false,
              verifiedAt: null,
              lastError: null,
              lastErrorAt: null,
            }
          : {}),
      };
      const [row] = await tx
        .insert(conferenceSmtpSettings)
        .values({ conferenceId, ...values })
        .onConflictDoUpdate({
          target: conferenceSmtpSettings.conferenceId,
          set: values,
        })
        .returning();
      await this.audit.record(
        {
          action: 'conference.smtp_saved',
          actorId: user.id,
          entityType: 'conference',
          entityId: conferenceId,
          client,
          // Never the password.
          data: {
            host: dto.host,
            port: dto.port,
            secure: dto.secure,
            username: dto.username,
            fromEmail,
            passwordChanged: Boolean(dto.password),
            switchedOff: Boolean(old?.enabled && reconnect),
          },
        },
        tx,
      );
      return row;
    });
    this.store.forget(conferenceId);
    return toResponse(saved);
  }

  async setEnabled(
    user: AuthUser,
    conferenceId: string,
    enabled: boolean,
    client: ClientInfo,
  ): Promise<SmtpSettingsResponse> {
    await this.requireChair(user, conferenceId, this.database.db);
    const row = await this.database.transaction(async (tx) => {
      const [old] = await tx
        .select()
        .from(conferenceSmtpSettings)
        .where(eq(conferenceSmtpSettings.conferenceId, conferenceId))
        .for('update');
      if (!old) {
        throw AppException.businessRule('Save the email server first.');
      }
      if (enabled && !old.verifiedAt) {
        throw AppException.businessRule(
          'Send a test email first. The server can be switched on once a test email has got through.',
        );
      }
      const [updated] = await tx
        .update(conferenceSmtpSettings)
        .set({ enabled, updatedBy: user.id, updatedAt: new Date() })
        .where(eq(conferenceSmtpSettings.conferenceId, conferenceId))
        .returning();
      await this.audit.record(
        {
          action: enabled
            ? 'conference.smtp_enabled'
            : 'conference.smtp_disabled',
          actorId: user.id,
          entityType: 'conference',
          entityId: conferenceId,
          client,
          data: {},
        },
        tx,
      );
      return updated;
    });
    this.store.forget(conferenceId);
    return toResponse(row);
  }

  /** Connects with the saved settings and sends a test email to the chair's own address. */
  async test(user: AuthUser, conferenceId: string): Promise<SmtpTestResponse> {
    await this.requireChair(user, conferenceId, this.database.db);
    const row = await this.store.rowOf(conferenceId);
    if (!row) {
      throw AppException.businessRule('Save the email server first.');
    }
    const person = (
      await this.recipients.people(this.database.db, [user.id])
    ).get(user.id);
    if (!person) {
      throw AppException.businessRule(
        'Your account has no email address to send the test to.',
      );
    }
    const stamp = (error: string | null) =>
      this.database.db
        .update(conferenceSmtpSettings)
        .set(
          error
            ? { lastError: error.slice(0, 500), lastErrorAt: new Date() }
            : { lastError: null, lastErrorAt: null, verifiedAt: new Date() },
        )
        .where(eq(conferenceSmtpSettings.conferenceId, conferenceId));
    // A fresh connection (not the shared one): what was just saved is what gets tested.
    const transport = await (async () => {
      await this.store.assertHostAllowed(row.host);
      return this.store.build({
        host: row.host,
        port: row.port,
        secure: row.secure,
        user: row.username,
        pass: this.store.open(row.passwordEncrypted),
      });
    })().catch(async (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      await stamp(message);
      throw AppException.businessRule(message);
    });
    try {
      await transport.verify();
      await transport.send({
        from: fromHeader(row.fromName, row.fromEmail),
        to: person.email,
        toName: person.name,
        subject: 'Test email from your conference email server',
        text: 'This is a test email. Your conference email server is set up correctly.',
        html: '<p>This is a test email. Your conference email server is set up correctly.</p>',
        replyTo: row.replyTo,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await stamp(message);
      throw AppException.businessRule(`The mail server said: ${message}`);
    } finally {
      transport.close();
    }
    await stamp(null);
    this.store.forget(conferenceId);
    return { ok: true, sentTo: person.email };
  }

  async remove(
    user: AuthUser,
    conferenceId: string,
    client: ClientInfo,
  ): Promise<SmtpSettingsResponse> {
    await this.requireChair(user, conferenceId, this.database.db);
    await this.database.transaction(async (tx) => {
      await tx
        .delete(conferenceSmtpSettings)
        .where(eq(conferenceSmtpSettings.conferenceId, conferenceId));
      await this.audit.record(
        {
          action: 'conference.smtp_removed',
          actorId: user.id,
          entityType: 'conference',
          entityId: conferenceId,
          client,
          data: {},
        },
        tx,
      );
    });
    this.store.forget(conferenceId);
    return EMPTY;
  }
}
