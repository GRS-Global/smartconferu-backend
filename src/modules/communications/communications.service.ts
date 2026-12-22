import { Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { AuditService } from '../../core/audit/audit.service.js';
import type { AuthUser } from '../../core/auth/auth-user.js';
import { DatabaseService } from '../../core/database/database.service.js';
import type { Executor } from '../../core/database/database.types.js';
import {
  conferenceEmailTemplates,
  conferenceMembers,
  conferences,
  emailLog,
  emailTemplates,
  profiles,
  submissionAuthors,
  submissions,
} from '../../core/database/schema/index.js';
import {
  EmailQueueService,
  headingOf,
} from '../../core/email/email-queue.service.js';
import type { WrittenEmail } from '../../core/email/email-queue.service.js';
import { EmailRecipientsService } from '../../core/email/email-recipients.service.js';
import {
  emailDate,
  renderTemplate,
  stripTags,
  VALID_EMAIL,
} from '../../core/email/email-render.js';
import {
  sanitizeEmailHtml,
  sanitizeStoredRichText,
} from '../../core/email/email-sanitize.js';
import { EMAIL_SAMPLE_VALUES } from '../../core/email/email-samples.js';
import { emailAttachesPaper } from '../../core/policy/conference-policy.js';
import {
  CUSTOM_VERSION_EMAILS,
  emailOfKey,
  CUSTOM_VERSION_KEY,
  fieldsKeyOf,
  reasonBaseKey,
  isCustomVersionKey,
  reasonFamilyOf,
  TEMPLATE_ALSO_FILLED,
  TEMPLATE_FIELDS,
  TEMPLATE_VERSIONS,
  versionKey,
} from '../../core/email/template-fields.js';
import { AppException } from '../../core/errors/app.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { decodeCursor, keyset, page } from '../../core/http/pagination.js';
import * as rules from '../../core/rbac/access-rules.js';
import { AccessService } from '../../core/rbac/access.service.js';
import { paperId } from '../submissions/submission.mapper.js';
import { SubmissionsRepository } from '../submissions/submissions.repository.js';
import {
  AUDIENCES,
  type Audience,
  type ConferenceTemplatesResponse,
  CUSTOM_KEY,
  CUSTOM_PREFIX,
  type CustomEmailQueuedResponse,
  type EmailAudiencesResponse,
  type EmailLogEntry,
  type EmailLogPage,
  type EmailLogQuery,
  type PlatformTemplateResponse,
  type SendCustomEmailDto,
  type SentEmailGroupResponse,
  type UpdateConferenceTemplateDto,
  type UpdatePlatformTemplateDto,
} from './dto/communications.dto.js';
import { appPaths } from '../../core/http/app-paths.js';

const MAX_CUSTOM_RECIPIENTS = 2000;
const TOLD_ACCEPTED = ['accept', 'registered'];
const TOLD_FINAL = ['accept', 'registered', 'reject'];

type PlatformRow = typeof emailTemplates.$inferSelect;

const toPlatform = (t: PlatformRow): PlatformTemplateResponse => ({
  key: t.key,
  module: t.module,
  role: t.role,
  label: t.label,
  sendType: t.sendType,
  triggerText: t.triggerText,
  recipients: t.recipients,
  subject: t.subject,
  body: t.body,
  fields: TEMPLATE_FIELDS[t.key] ? [...TEMPLATE_FIELDS[t.key]] : null,
  alsoFilled: [...(TEMPLATE_ALSO_FILLED[t.key] ?? [])],
  versions: (TEMPLATE_VERSIONS[t.key] ?? []).map((v) => ({
    key: versionKey(t.key, v.id),
    label: v.label,
    hint: v.hint,
  })),
  updatedAt: t.updatedAt.toISOString(),
});

/** Strips "Dr." and friends and splits a name: the first_name / last_name placeholders. */
function nameParts(name: string, email: string) {
  const [first, ...rest] = name
    .replace(/^(Dr\.?|Prof\.?|Mr\.?|Ms\.?|Mrs\.?)\s+/i, '')
    .trim()
    .split(/\s+/);
  return {
    first_name: first || email.split('@')[0] || 'there',
    last_name: rest.join(' '),
  };
}

/**
 * Email Templates (the platform's defaults and each conference's own copies and custom emails),
 * Email Logs, and the chair's own emails (Email Communication › Send Email).
 *
 * Replaces: copy_email_templates reads, the app's direct writes to email_templates and
 * conference_email_templates, the email_log reads, and the custom_email / template_test events of
 * the old send-email function.
 */
@Injectable()
export class CommunicationsService {
  constructor(
    private readonly database: DatabaseService,
    private readonly access: AccessService,
    private readonly submissions: SubmissionsRepository,
    private readonly emails: EmailQueueService,
    private readonly recipients: EmailRecipientsService,
    private readonly audit: AuditService,
  ) {}

  // A conference's templates --------------------------------------------------------------------

  async conferenceTemplates(
    user: AuthUser,
    conferenceId: string,
  ): Promise<ConferenceTemplatesResponse> {
    return this.database.transaction(async (tx) => {
      await this.requireChair(user, conferenceId, tx);
      await this.completeReasonFamilies(tx, conferenceId, user.id);
      return this.readConferenceTemplates(tx, conferenceId);
    });
  }

  /**
   * A reason has one row per email of its family. Reasons saved before an email joined the family (the Initial Check
   * reminders) get their missing rows here, so the reminders follow them.
   */
  private async completeReasonFamilies(
    tx: Executor,
    conferenceId: string,
    userId: string,
  ): Promise<void> {
    const rows = await tx
      .select({
        key: conferenceEmailTemplates.key,
        label: conferenceEmailTemplates.label,
      })
      .from(conferenceEmailTemplates)
      .where(eq(conferenceEmailTemplates.conferenceId, conferenceId));
    const keys = new Set(rows.map((r) => r.key));
    for (const r of rows) {
      const m = CUSTOM_VERSION_KEY.exec(r.key);
      if (!m || !isCustomVersionKey(r.key)) continue;
      const missing = reasonFamilyOf(m[1]).some(
        (email) => !keys.has(`${email}__${m[2]}`),
      );
      if (missing) {
        await this.syncReasonSiblings(
          tx,
          conferenceId,
          r.key,
          r.label ?? 'New reason',
          userId,
        );
      }
    }
  }

  /**
   * Changes the conference's copy of a platform email (on/off, subject, body), or creates or
   * changes one of its custom emails (`custom:<id>`). Account emails always use the platform's.
   */
  async updateConferenceTemplate(
    user: AuthUser,
    conferenceId: string,
    key: string,
    dto: UpdateConferenceTemplateDto,
    client: ClientInfo,
  ): Promise<ConferenceTemplatesResponse> {
    return this.database.transaction(async (tx) => {
      await this.requireChair(user, conferenceId, tx);
      const custom = key.startsWith(CUSTOM_PREFIX);
      if (custom && !CUSTOM_KEY.test(key)) {
        throw AppException.validation(
          'A custom email key is "custom:" and up to 64 letters, digits, "-" or "_".',
        );
      }
      // A reason the conference adds to an email ("screeningCorrection__x_k3j2"): worded like the email's "Other reason" version.
      const extra = isCustomVersionKey(key);
      if (CUSTOM_VERSION_KEY.test(key) && !extra) {
        throw AppException.validation(
          'This email cannot have reasons of its own.',
        );
      }
      const base = custom
        ? undefined
        : (
            await tx
              .select()
              .from(emailTemplates)
              .where(
                eq(
                  emailTemplates.key,
                  extra ? reasonBaseKey(CUSTOM_VERSION_KEY.exec(key)![1]) : key,
                ),
              )
          )[0];
      if (!custom && !base) {
        throw AppException.notFound('The email template');
      }
      if (base?.module === 'account') {
        throw AppException.businessRule(
          'Account emails are the same for every conference; a Super Admin changes them.',
        );
      }
      // Only the "send the paper with it" switch: no copy of the email is made for it.
      if (
        dto.attachPaper !== undefined &&
        !custom &&
        !extra &&
        dto.subject === undefined &&
        dto.body === undefined &&
        dto.enabled === undefined &&
        dto.label === undefined
      ) {
        await this.setAttachPaper(tx, conferenceId, key, dto.attachPaper);
        return this.readConferenceTemplates(tx, conferenceId);
      }
      const [current] = await tx
        .select()
        .from(conferenceEmailTemplates)
        .where(
          and(
            eq(conferenceEmailTemplates.conferenceId, conferenceId),
            eq(conferenceEmailTemplates.key, key),
          ),
        );
      if (extra) {
        await this.checkReasonName(
          tx,
          conferenceId,
          key,
          current === undefined,
          dto.label,
        );
      }
      if (!custom) {
        this.refuseUnknownFields(
          key,
          { subject: dto.subject, body: dto.body },
          {
            subject: current?.subject ?? base?.subject ?? '',
            body: current?.body ?? base?.body ?? '',
          },
        );
      }
      const values = {
        enabled: dto.enabled ?? current?.enabled ?? true,
        subject: dto.subject ?? current?.subject ?? base?.subject ?? '',
        // What the chair typed is cleaned before it is stored (the editor shows it again), as at send time.
        body:
          dto.body !== undefined
            ? sanitizeStoredRichText(dto.body)
            : (current?.body ?? base?.body ?? ''),
        label: custom
          ? (dto.label ?? current?.label ?? 'Untitled Email') ||
            'Untitled Email'
          : extra
            ? // A reason's label is its name (the choice the chair sees when sending).
              dto.label?.trim() || current?.label || 'New reason'
            : // A platform email's label is the heading inside it, as this conference words it: empty = no heading,
              // null = the platform's heading; left out of the request: kept.
              dto.label !== undefined
              ? dto.label.trim()
              : (current?.label ?? null),
        isCustom: custom,
        updatedBy: user.id,
      };
      await tx
        .insert(conferenceEmailTemplates)
        .values({ conferenceId, key, ...values })
        .onConflictDoUpdate({
          target: [
            conferenceEmailTemplates.conferenceId,
            conferenceEmailTemplates.key,
          ],
          set: { ...values, updatedAt: new Date() },
        });
      if (extra) {
        await this.syncReasonSiblings(
          tx,
          conferenceId,
          key,
          values.label ?? 'New reason',
          user.id,
        );
      }
      if (dto.attachPaper !== undefined) {
        await this.setAttachPaper(tx, conferenceId, key, dto.attachPaper);
      }
      await this.audit.record(
        {
          action: 'conference.email_template_updated',
          actorId: user.id,
          entityType: 'conference',
          entityId: conferenceId,
          client,
          data: { key, enabled: values.enabled },
        },
        tx,
      );
      return this.readConferenceTemplates(tx, conferenceId);
    });
  }

  /** The chair's switch "send the author's latest paper with this email" (conferences.settings.emailAttachPaper). */
  private async setAttachPaper(
    tx: Executor,
    conferenceId: string,
    key: string,
    on: boolean,
  ): Promise<void> {
    const email = emailOfKey(key);
    if (!CUSTOM_VERSION_EMAILS.includes(email)) {
      throw AppException.validation(
        'Only the Initial Check and Plagiarism Check emails can go with the paper.',
      );
    }
    await tx
      .update(conferences)
      .set({
        settings: sql`jsonb_set(coalesce(${conferences.settings}, '{}'::jsonb), '{emailAttachPaper}', coalesce(${conferences.settings} -> 'emailAttachPaper', '{}'::jsonb) || ${JSON.stringify({ [email]: on })}::jsonb)`,
      })
      .where(eq(conferences.id, conferenceId));
  }

  /**
   * A reason is one row per email of its family (Plagiarism Check: the first email, its reminder, last chance and final
   * email): after one is saved, the others get a row with the same name (a new one starts from that email's "Other
   * reason" words), so a reminder can follow the reason the first email went out in.
   */
  private async syncReasonSiblings(
    tx: Executor,
    conferenceId: string,
    key: string,
    label: string,
    userId: string,
  ): Promise<void> {
    const m = CUSTOM_VERSION_KEY.exec(key)!;
    for (const email of reasonFamilyOf(m[1]).filter((e) => e !== m[1])) {
      const siblingKey = `${email}__${m[2]}`;
      const [row] = await tx
        .select()
        .from(conferenceEmailTemplates)
        .where(
          and(
            eq(conferenceEmailTemplates.conferenceId, conferenceId),
            eq(conferenceEmailTemplates.key, siblingKey),
          ),
        );
      if (row) {
        if (row.label !== label) {
          await tx
            .update(conferenceEmailTemplates)
            .set({ label, updatedBy: userId, updatedAt: new Date() })
            .where(
              and(
                eq(conferenceEmailTemplates.conferenceId, conferenceId),
                eq(conferenceEmailTemplates.key, siblingKey),
              ),
            );
        }
        continue;
      }
      const otherKey = reasonBaseKey(email);
      const [platform] = await tx
        .select()
        .from(emailTemplates)
        .where(eq(emailTemplates.key, otherKey));
      const [mine] = await tx
        .select()
        .from(conferenceEmailTemplates)
        .where(
          and(
            eq(conferenceEmailTemplates.conferenceId, conferenceId),
            eq(conferenceEmailTemplates.key, otherKey),
          ),
        );
      await tx.insert(conferenceEmailTemplates).values({
        conferenceId,
        key: siblingKey,
        label,
        enabled: true,
        subject: mine?.subject.trim()
          ? mine.subject
          : (platform?.subject ?? ''),
        // A reminder's own wording lists the failed checks ({{problem_list}}); a reason of the chair's names its own problem.
        body: (mine?.body.trim() ? mine.body : (platform?.body ?? '')).replace(
          '{{problem_list}}',
          '',
        ),
        isCustom: false,
        updatedBy: userId,
      });
    }
  }

  /**
   * A reason a conference adds to an email: its name is wanted, differs from the email's own reasons and the conference's other
   * ones, and there are at most 20.
   */
  private async checkReasonName(
    tx: Executor,
    conferenceId: string,
    key: string,
    creating: boolean,
    label: string | undefined,
  ): Promise<void> {
    const email = CUSTOM_VERSION_KEY.exec(key)![1];
    if (creating && !label?.trim()) {
      throw AppException.validation('Give the reason a name.');
    }
    if (!label?.trim()) return;
    const name = label.trim().toLowerCase();
    const taken = [
      ...(TEMPLATE_VERSIONS[email] ?? []).map((v) => v.label),
      ...(
        await tx
          .select({
            key: conferenceEmailTemplates.key,
            label: conferenceEmailTemplates.label,
          })
          .from(conferenceEmailTemplates)
          .where(eq(conferenceEmailTemplates.conferenceId, conferenceId))
      )
        .filter((r) => r.key !== key && r.key.startsWith(`${email}__x_`))
        .map((r) => r.label ?? ''),
    ];
    if (taken.some((t) => t.trim().toLowerCase() === name)) {
      throw AppException.conflict('There is already a reason with this name.');
    }
    if (
      creating &&
      taken.length - (TEMPLATE_VERSIONS[email] ?? []).length >= 20
    ) {
      throw AppException.businessRule(
        'A conference can have at most 20 reasons of its own.',
      );
    }
  }

  /**
   * A merge field the email does not fill would go out empty, so a chair cannot save one. A field that is
   * already in the saved text is left alone (an older copy still saves); emails without a list are not checked.
   */
  private refuseUnknownFields(
    key: string,
    edited: { subject?: string; body?: string },
    saved: { subject: string; body: string },
  ): void {
    const known = TEMPLATE_FIELDS[fieldsKeyOf(key)];
    if (!known) return;
    const allowed = new Set([
      ...known,
      ...(TEMPLATE_ALSO_FILLED[fieldsKeyOf(key)] ?? []),
    ]);
    const used = (text: string) =>
      [...text.matchAll(/{{\s*(\w+)\s*}}/g)].map((m) => m[1]);
    const already = new Set([...used(saved.subject), ...used(saved.body)]);
    const unknown = [
      ...new Set(
        [...used(edited.subject ?? ''), ...used(edited.body ?? '')].filter(
          (name) => !allowed.has(name) && !already.has(name),
        ),
      ),
    ];
    if (unknown.length > 0) {
      // The chair's screen shows the first line of `details`, so it carries the whole sentence.
      const message = `This email does not fill ${unknown.map((n) => `{{${n}}}`).join(', ')}, so it would go out empty. Use the merge fields listed under the editor.`;
      throw AppException.validation(message, [
        { field: 'body', errors: [message] },
      ]);
    }
  }

  /** Deletes a custom email, or puts a platform email back to the platform default. */
  async resetConferenceTemplate(
    user: AuthUser,
    conferenceId: string,
    key: string,
    client: ClientInfo,
  ): Promise<ConferenceTemplatesResponse> {
    return this.database.transaction(async (tx) => {
      await this.requireChair(user, conferenceId, tx);
      const where = and(
        eq(conferenceEmailTemplates.conferenceId, conferenceId),
        eq(conferenceEmailTemplates.key, key),
      );
      if (key.startsWith(CUSTOM_PREFIX) || isCustomVersionKey(key)) {
        // A reason is one row per email of its family (the first email and its reminders): all go.
        const reason = CUSTOM_VERSION_KEY.exec(key);
        const keys =
          reason && isCustomVersionKey(key)
            ? reasonFamilyOf(reason[1]).map((e) => `${e}__${reason[2]}`)
            : [key];
        const gone = await tx
          .delete(conferenceEmailTemplates)
          .where(
            and(
              eq(conferenceEmailTemplates.conferenceId, conferenceId),
              inArray(conferenceEmailTemplates.key, keys),
            ),
          )
          .returning({ key: conferenceEmailTemplates.key });
        if (gone.length === 0) {
          throw AppException.notFound('The email');
        }
      } else {
        const [base] = await tx
          .select()
          .from(emailTemplates)
          .where(eq(emailTemplates.key, key));
        if (!base) {
          throw AppException.notFound('The email template');
        }
        await tx
          .update(conferenceEmailTemplates)
          .set({
            subject: base.subject,
            body: base.body,
            label: base.label,
            enabled: true,
            updatedBy: user.id,
            updatedAt: new Date(),
          })
          .where(where);
      }
      await this.audit.record(
        {
          action: 'conference.email_template_reset',
          actorId: user.id,
          entityType: 'conference',
          entityId: conferenceId,
          client,
          data: { key },
        },
        tx,
      );
      return this.readConferenceTemplates(tx, conferenceId);
    });
  }

  private async readConferenceTemplates(
    executor: Executor,
    conferenceId: string,
  ): Promise<ConferenceTemplatesResponse> {
    const platform = await executor
      .select()
      .from(emailTemplates)
      .orderBy(asc(emailTemplates.module), asc(emailTemplates.key));
    const own = await executor
      .select()
      .from(conferenceEmailTemplates)
      .where(eq(conferenceEmailTemplates.conferenceId, conferenceId))
      .orderBy(asc(conferenceEmailTemplates.updatedAt));
    const copies = new Map(own.map((c) => [c.key, c]));
    const [conference] = await executor
      .select({ settings: conferences.settings })
      .from(conferences)
      .where(eq(conferences.id, conferenceId));
    const settings = conference?.settings;
    // The reasons the conference added to an email, by email.
    const extraOf = (email: string) =>
      own.filter((c) => {
        const m = CUSTOM_VERSION_KEY.exec(c.key);
        return m !== null && m[1] === email && isCustomVersionKey(c.key);
      });
    return {
      templates: platform
        .filter((t) => t.module !== 'account')
        .map((t) => {
          const copy = copies.get(t.key);
          const subject = copy?.subject.trim() ? copy.subject : t.subject;
          const body = copy?.body.trim() ? copy.body : t.body;
          // The heading inside the email: the conference's own wording, else the platform's (what the email is sent with).
          const label = headingOf(copy, t);
          const shown = toPlatform(t);
          if (CUSTOM_VERSION_EMAILS.includes(t.key)) {
            shown.canAddVersions = true;
            shown.attachPaper = emailAttachesPaper(settings, t.key);
            shown.versions = [
              ...shown.versions,
              ...extraOf(t.key).map((c) => ({
                key: c.key,
                label: c.label ?? 'New reason',
                hint: 'A reason you added: sent when you pick it.',
                custom: true,
              })),
            ];
          }
          return Object.assign(shown, {
            label,
            subject,
            body,
            updatedAt: (copy?.updatedAt ?? t.updatedAt).toISOString(),
            enabled: copy?.enabled ?? true,
            customized:
              subject !== t.subject || body !== t.body || label !== t.label,
            defaultLabel: t.label,
            defaultSubject: t.subject,
            defaultBody: t.body,
          });
        }),
      versionTemplates: own
        .filter((c) => isCustomVersionKey(c.key))
        .map((c) => ({
          key: c.key,
          id: c.key.split('__')[1],
          name: c.label ?? '',
          enabled: c.enabled,
          subject: c.subject,
          body: c.body,
          updatedAt: c.updatedAt.toISOString(),
        })),
      customEmails: own
        .filter(
          (c) =>
            !isCustomVersionKey(c.key) &&
            (c.isCustom || c.key.startsWith(CUSTOM_PREFIX)),
        )
        .map((c) => ({
          key: c.key,
          id: c.key.slice(CUSTOM_PREFIX.length),
          name: c.label ?? '',
          enabled: c.enabled,
          subject: c.subject,
          body: c.body,
          updatedAt: c.updatedAt.toISOString(),
        })),
    };
  }

  // Email Logs ----------------------------------------------------------------------------------

  /**
   * The people in each Send Email audience (and in the asked ones together): what the Email page shows, worked out here
   * so the browser does not read every paper. Keep the rules in step with `sendCustom`.
   */
  async audienceCounts(
    user: AuthUser,
    conferenceId: string,
    asked: Audience[],
  ): Promise<EmailAudiencesResponse> {
    const db = this.database.db;
    await this.requireChair(user, conferenceId, db);
    const papers = await db
      .select({
        id: submissions.id,
        notifiedOutcome: submissions.notifiedOutcome,
      })
      .from(submissions)
      .where(
        and(
          eq(submissions.conferenceId, conferenceId),
          eq(submissions.status, 'submitted'),
        ),
      );
    const authors = papers.length
      ? await db
          .select({
            submissionId: submissionAuthors.submissionId,
            email: submissionAuthors.email,
            corresponding: submissionAuthors.isCorresponding,
          })
          .from(submissionAuthors)
          .where(
            inArray(
              submissionAuthors.submissionId,
              papers.map((p) => p.id),
            ),
          )
      : [];
    const told = new Map(papers.map((p) => [p.id, p.notifiedOutcome]));
    const sets: Record<Audience, Set<string>> = {
      all_authors: new Set(),
      corresponding_authors: new Set(),
      accepted_authors: new Set(),
      under_review_authors: new Set(),
      reviewers: new Set(),
    };
    for (const a of authors) {
      const address = a.email?.trim() ?? '';
      if (!VALID_EMAIL.test(address)) continue;
      const key = address.toLowerCase();
      const t = told.get(a.submissionId) ?? null;
      sets.all_authors.add(key);
      if (a.corresponding) sets.corresponding_authors.add(key);
      if (t !== null && TOLD_ACCEPTED.includes(t))
        sets.accepted_authors.add(key);
      if (t === null || !TOLD_FINAL.includes(t))
        sets.under_review_authors.add(key);
    }
    const reviewers = await db
      .select({ userId: conferenceMembers.userId })
      .from(conferenceMembers)
      .where(
        and(
          eq(conferenceMembers.conferenceId, conferenceId),
          eq(conferenceMembers.role, 'reviewer'),
          eq(conferenceMembers.status, 'active'),
        ),
      );
    const found = await this.recipients.people(
      db,
      reviewers.flatMap((r) => (r.userId ? [r.userId] : [])),
    );
    for (const p of found.values()) {
      if (VALID_EMAIL.test(p.email.trim())) {
        sets.reviewers.add(p.email.trim().toLowerCase());
      }
    }
    const together = new Set<string>();
    for (const key of asked) {
      for (const e of sets[key]) together.add(e);
    }
    return {
      counts: Object.fromEntries(AUDIENCES.map((key) => [key, sets[key].size])),
      total: together.size,
    };
  }

  /** The emails the chair sent from Email Communication, grouped by subject and the minute they went out, newest first (the 50 latest). */
  async sentGroups(
    user: AuthUser,
    conferenceId: string,
  ): Promise<SentEmailGroupResponse[]> {
    await this.requireChair(user, conferenceId, this.database.db);
    const minute = sql`date_trunc('minute', ${emailLog.createdAt})`;
    const rows = await this.database.db
      .select({
        subject: emailLog.subject,
        at: sql<Date>`${minute}`.as('at'),
        people: sql<number>`count(*)::int`,
        failed: sql<number>`(count(*) filter (where ${emailLog.status} = 'failed'))::int`,
        template: sql<string>`max(coalesce(${emailLog.templateLabel}, ${emailLog.templateKey}))`,
      })
      .from(emailLog)
      .where(
        and(
          eq(emailLog.conferenceId, conferenceId),
          eq(emailLog.event, 'custom_email'),
        ),
      )
      .groupBy(emailLog.subject, minute)
      .orderBy(sql`2 desc`)
      .limit(50);
    return rows.map((r) => ({
      subject: r.subject,
      at: new Date(r.at).toISOString(),
      people: r.people,
      failed: r.failed,
      template: r.template ?? '',
    }));
  }

  /** The conference's emails, newest first (chairs). */
  async conferenceLog(
    user: AuthUser,
    conferenceId: string,
    query: EmailLogQuery,
  ): Promise<EmailLogPage> {
    const access = await this.access.requireConference(user, conferenceId);
    if (!rules.canViewEmailLog(access)) {
      throw AppException.forbidden(
        'Only a chair of this conference can see its Email Logs.',
      );
    }
    return this.log(query, eq(emailLog.conferenceId, conferenceId));
  }

  /** Every email the platform sent (super admins), optionally one conference's. */
  platformLog(
    query: EmailLogQuery & { conferenceId?: string },
  ): Promise<EmailLogPage> {
    return this.log(
      query,
      query.conferenceId
        ? eq(emailLog.conferenceId, query.conferenceId)
        : undefined,
    );
  }

  private async log(
    query: EmailLogQuery,
    scope: SQL | undefined,
  ): Promise<EmailLogPage> {
    const limit = query.limit ?? 50;
    const order = keyset(
      emailLog.createdAt,
      emailLog.id,
      decodeCursor(query.cursor),
      'newest-first',
    );
    const sender = sql<
      string | null
    >`nullif(trim(${profiles.firstName} || ' ' || ${profiles.lastName}), '')`;
    const rows = await this.database.db
      .select({ row: emailLog, sentByName: sender })
      .from(emailLog)
      .leftJoin(profiles, eq(profiles.id, emailLog.sentBy))
      .where(
        and(
          scope,
          query.status ? eq(emailLog.status, query.status) : undefined,
          query.submissionId
            ? eq(emailLog.submissionId, query.submissionId)
            : undefined,
          query.templateKey
            ? eq(emailLog.templateKey, query.templateKey)
            : undefined,
          order.where,
        ),
      )
      .orderBy(...order.orderBy)
      .limit(limit + 1);
    const result = page(rows, limit, (r) => ({
      at: r.row.createdAt,
      id: r.row.id,
    }));
    return {
      data: result.data.map(({ row, sentByName }): EmailLogEntry => ({
        id: row.id,
        conferenceId: row.conferenceId,
        submissionId: row.submissionId,
        event: row.event,
        templateKey: row.templateKey,
        templateLabel: row.templateLabel,
        toEmail: row.toEmail,
        toName: row.toName,
        recipientType: row.recipientType,
        subject: row.subject,
        body: row.body,
        status: row.status,
        attempts: row.attempts,
        error: row.error,
        sentAt: row.sentAt?.toISOString() ?? null,
        sentByName,
        createdAt: row.createdAt.toISOString(),
      })),
      nextCursor: result.nextCursor,
    };
  }

  // The chair's own emails ----------------------------------------------------------------------

  /**
   * Email Communication › Send Email: the chair's message to the chosen audiences. Each person gets
   * it once, with their own placeholders filled in (their name, and their paper when they have one).
   */
  async sendCustom(
    user: AuthUser,
    conferenceId: string,
    dto: SendCustomEmailDto,
    client: ClientInfo,
  ): Promise<CustomEmailQueuedResponse> {
    if (!stripTags(dto.body)) {
      throw AppException.validation('The email needs a message.');
    }
    return this.database.transaction(async (tx) => {
      await this.requireChair(user, conferenceId, tx);
      const info = (await this.submissions.conferenceInfo(tx, conferenceId))!;
      const conference = await this.recipients.conference(tx, conferenceId);

      type Paper = {
        id: string;
        paperNo: number;
        title: string;
        details: unknown;
      };
      const people = new Map<
        string,
        {
          to: { email: string; name: string };
          recipientType: string;
          papers: Paper[];
        }
      >();
      const add = (
        email: string,
        name: string,
        recipientType: string,
        paper?: Paper,
      ) => {
        const address = email.trim();
        if (!VALID_EMAIL.test(address)) {
          return;
        }
        const key = address.toLowerCase();
        const entry = people.get(key) ?? {
          to: { email: address, name },
          recipientType,
          papers: [],
        };
        if (paper && !entry.papers.some((p) => p.id === paper.id)) {
          entry.papers.push(paper);
        }
        if (!entry.to.name && name) {
          entry.to.name = name;
        }
        people.set(key, entry);
      };

      const authorAudiences = dto.audiences.filter((a) => a !== 'reviewers');
      if (authorAudiences.length > 0) {
        const papers = await tx
          .select({
            id: submissions.id,
            paperNo: submissions.paperNo,
            title: submissions.title,
            details: submissions.details,
            notifiedOutcome: submissions.notifiedOutcome,
          })
          .from(submissions)
          .where(
            and(
              eq(submissions.conferenceId, conferenceId),
              eq(submissions.status, 'submitted'),
            ),
          )
          .orderBy(asc(submissions.paperNo));
        const authorRows =
          papers.length > 0
            ? await tx
                .select({
                  submissionId: submissionAuthors.submissionId,
                  name: submissionAuthors.name,
                  email: submissionAuthors.email,
                  corresponding: submissionAuthors.isCorresponding,
                })
                .from(submissionAuthors)
                .where(
                  inArray(
                    submissionAuthors.submissionId,
                    papers.map((p) => p.id),
                  ),
                )
                .orderBy(asc(submissionAuthors.position))
            : [];
        const picks: Record<
          Exclude<Audience, 'reviewers'>,
          (told: string | null) => boolean
        > = {
          all_authors: () => true,
          corresponding_authors: () => true,
          accepted_authors: (told) =>
            told !== null && TOLD_ACCEPTED.includes(told),
          under_review_authors: (told) =>
            told === null || !TOLD_FINAL.includes(told),
        };
        for (const audience of authorAudiences as Exclude<
          Audience,
          'reviewers'
        >[]) {
          for (const paper of papers.filter((p) =>
            picks[audience](p.notifiedOutcome),
          )) {
            for (const a of authorRows) {
              if (
                a.email &&
                a.submissionId === paper.id &&
                (audience !== 'corresponding_authors' || a.corresponding)
              ) {
                add(a.email, a.name, 'Author', paper);
              }
            }
          }
        }
      }
      if (dto.audiences.includes('reviewers')) {
        const reviewers = await tx
          .select({ userId: conferenceMembers.userId })
          .from(conferenceMembers)
          .where(
            and(
              eq(conferenceMembers.conferenceId, conferenceId),
              eq(conferenceMembers.role, 'reviewer'),
              eq(conferenceMembers.status, 'active'),
            ),
          );
        const found = await this.recipients.people(
          tx,
          reviewers.flatMap((r) => (r.userId ? [r.userId] : [])),
        );
        for (const p of found.values()) {
          add(p.email, p.name, 'Reviewer');
        }
      }
      if (people.size > MAX_CUSTOM_RECIPIENTS) {
        throw AppException.businessRule(
          `That's ${people.size} people — one email can go to at most ${MAX_CUSTOM_RECIPIENTS}.`,
        );
      }
      if (people.size === 0) {
        throw AppException.businessRule(
          'Nobody in these groups has an email address yet.',
        );
      }

      const label = dto.templateLabel?.trim() || 'Email from the chair';
      const emails = [...people.values()].map(
        ({ to, recipientType, papers }): WrittenEmail => {
          const one = papers.length === 1 ? papers[0] : undefined;
          const details = (one?.details ?? {}) as Record<string, unknown>;
          const pid = one ? paperId(info.acronym, one.paperNo) : '';
          const values = {
            conference_name: conference.title,
            conference_acronym: conference.acronym,
            ...nameParts(to.name, to.email),
            deadline: emailDate(info.submissionDeadline),
            paper_title: papers.map((p) => p.title).join('; '),
            submission_id: papers.map((p) => String(p.paperNo)).join(', '),
            track: typeof details.track === 'string' ? details.track : '',
            presentation_type:
              typeof details.presentationType === 'string'
                ? details.presentationType
                : '',
            submission_link: pid
              ? this.recipients.link(appPaths.authorPaper(conference.slug, pid))
              : this.recipients.link('/'),
          };
          return {
            key: 'custom',
            label,
            heading: '', // the chair's own message: only what they wrote
            recipientType,
            conference,
            submissionId: one?.id ?? null,
            to,
            subject: renderTemplate(dto.subject, values, { html: false }),
            body: renderTemplate(sanitizeEmailHtml(dto.body), values, {
              html: true,
            }),
          };
        },
      );
      const result = await this.emails.enqueue(tx, 'custom_email', emails, {
        sentBy: user.id,
      });
      await this.audit.record(
        {
          action: 'conference.custom_email_sent',
          actorId: user.id,
          entityType: 'conference',
          entityId: conferenceId,
          client,
          data: { audiences: dto.audiences, label, queued: result.queued },
        },
        tx,
      );
      return result;
    });
  }

  // The platform's templates (super admins) -----------------------------------------------------

  async platformTemplates(): Promise<PlatformTemplateResponse[]> {
    const rows = await this.database.db
      .select()
      .from(emailTemplates)
      .orderBy(asc(emailTemplates.module), asc(emailTemplates.key));
    return rows.map(toPlatform);
  }

  /**
   * Changes a platform default. Conferences approved from now on get it in their copy; conferences
   * whose copy still has the old default text follow the new default too (an unchanged copy is
   * moved along with it).
   */
  async updatePlatformTemplate(
    user: AuthUser,
    key: string,
    dto: UpdatePlatformTemplateDto,
    client: ClientInfo,
  ): Promise<PlatformTemplateResponse> {
    const body = sanitizeStoredRichText(dto.body);
    return this.database.transaction(async (tx) => {
      const [base] = await tx
        .select()
        .from(emailTemplates)
        .where(eq(emailTemplates.key, key))
        .for('update');
      if (!base) {
        throw AppException.notFound('The email template');
      }
      const [row] = await tx
        .update(emailTemplates)
        .set({
          subject: dto.subject,
          body,
          updatedBy: user.id,
          updatedAt: new Date(),
        })
        .where(eq(emailTemplates.key, key))
        .returning();
      // Copies nobody changed keep following the platform default.
      await tx
        .update(conferenceEmailTemplates)
        .set({ subject: dto.subject, body, updatedAt: new Date() })
        .where(
          and(
            eq(conferenceEmailTemplates.key, key),
            eq(conferenceEmailTemplates.subject, base.subject),
            eq(conferenceEmailTemplates.body, base.body),
          ),
        );
      await this.audit.record(
        {
          action: 'admin.email_template_updated',
          actorId: user.id,
          entityType: 'email_template',
          client,
          data: { key },
        },
        tx,
      );
      return toPlatform(row);
    });
  }

  /** "Send me a test": the template (or an unsaved edit of it) with example values, to the admin. */
  async testTemplate(
    user: AuthUser,
    key: string,
    edit: { subject?: string; body?: string },
  ): Promise<CustomEmailQueuedResponse> {
    return this.database.transaction(async (tx) => {
      const [base] = await tx
        .select()
        .from(emailTemplates)
        .where(eq(emailTemplates.key, key));
      if (!base) {
        throw AppException.notFound('The email template');
      }
      const me = (await this.recipients.people(tx, [user.id])).get(user.id);
      if (!me) {
        throw AppException.businessRule(
          'Your account has no email address to send the test to.',
        );
      }
      const subject = edit.subject?.trim() || base.subject;
      const body = stripTags(edit.body) ? edit.body! : base.body;
      return this.emails.enqueue(
        tx,
        'template_test',
        {
          key,
          label: `Test: ${base.label}`,
          heading: base.label,
          recipientType: 'Super Admin',
          to: { email: me.email, name: me.name },
          subject: `[Test] ${renderTemplate(subject, EMAIL_SAMPLE_VALUES, { html: false })}`,
          body: renderTemplate(sanitizeEmailHtml(body), EMAIL_SAMPLE_VALUES, {
            html: true,
          }),
        },
        { sentBy: user.id },
      );
    });
  }

  // Helpers -----------------------------------------------------------------------------------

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
        'Only a chair of this conference can manage its emails.',
      );
    }
    return access;
  }
}
