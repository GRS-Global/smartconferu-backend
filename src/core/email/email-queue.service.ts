import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { Env } from '../../config/env.js';
import type { Executor } from '../database/database.types.js';
import {
  conferenceEmailTemplates,
  conferences,
  type EmailAttachment,
  emailLog,
  emailTemplates,
  profiles,
  users,
} from '../database/schema/index.js';
import {
  frameEmail,
  htmlToText,
  renderTemplate,
  type TemplateValues,
  VALID_EMAIL,
} from './email-render.js';
import { sanitizeEmailHtml } from './email-sanitize.js';
import { isCustomVersionKey, versionKey } from './template-fields.js';

/** The conference an email is about: its templates are used, its name fills the frame. */
export interface EmailConference {
  id: string;
  title: string;
  acronym: string;
  contactEmail?: string | null;
}

interface EmailBase {
  to: { email: string; name?: string | null };
  /** Who the person is to this email, for Email Logs ("Author", "Chair", "Reviewer"…). */
  recipientType?: string;
  conference?: EmailConference | null;
  submissionId?: string | null;
  /** Files to send with it (FileStorage paths), e.g. the plagiarism report on a screening email. */
  attachments?: EmailAttachment[];
}

/** An email from a template (the conference's copy, else the platform default). */
export interface TemplateEmail extends EmailBase {
  template: string;
  /**
   * The version of the email to send when its wording depends on the case (TEMPLATE_VERSIONS, e.g. "ai"); its
   * text comes from `<template>__<version>`. On/Off, label and Email Logs stay the email's own.
   */
  version?: string;
  values?: TemplateValues;
  /** Trusted HTML added after the template's text (e.g. "the paper is too big to attach: download it here"). */
  afterBodyHtml?: string;
}

/** An email whose subject and HTML body are written by the caller (a chair's own message). */
export interface WrittenEmail extends EmailBase {
  /** Recorded as the template key in Email Logs, e.g. "custom". */
  key: string;
  /** The email's name in Email Logs. */
  label: string;
  /**
   * The large title at the top of the email. Left out: the label (the platform's own emails); empty: none (a
   * message the chair wrote has only what they wrote).
   */
  heading?: string;
  subject: string;
  body: string;
}

export type OutgoingEmail = TemplateEmail | WrittenEmail;

interface AccountName {
  firstName: string;
  lastName: string;
}

/**
 * `{{first_name}}`, `{{last_name}}` and `{{full_name}}` of the person an email goes to, the same way in every email:
 * - with an account: the first name and full name from their profile;
 * - without one (an author listed on a paper who hasn't registered): the full name as written on the
 *   paper for first and full name (the last name stays empty), since which word is the first name can't be told;
 * - with neither: what the caller passed (e.g. the part of the address before the @).
 */
export function recipientNames(
  email: TemplateEmail,
  account: AccountName | undefined,
): { first_name?: string; last_name?: string; full_name?: string } {
  const passed = email.values ?? {};
  if (account?.firstName) {
    return {
      first_name: account.firstName,
      last_name: account.lastName,
      full_name: `${account.firstName} ${account.lastName}`.trim(),
    };
  }
  const name = (email.to.name ?? '').trim();
  if (name) {
    return { first_name: name, full_name: name };
  }
  const fallback = String(passed.first_name ?? '').trim();
  return fallback ? { first_name: fallback, full_name: fallback } : {};
}

export interface QueueResult {
  queued: number;
  /** Emails the conference turned off, or duplicates / invalid addresses left out. */
  skipped: number;
}

interface Template {
  /** The email's name (Email Logs). */
  label: string;
  /** The large title inside the email; empty: the email has none. */
  heading: string;
  subject: string;
  body: string;
}

/**
 * The heading a conference sends an email with: its own wording once it saved one (empty = no heading at all),
 * else the platform's.
 */
export const headingOf = (
  copy: { label: string | null } | undefined,
  base: { label: string },
): string => (copy && copy.label !== null ? copy.label.trim() : base.label);

/**
 * Queues emails: one or many in a single call. Each email is rendered now (template + values, in
 * the platform frame) and written to email_log as `queued` inside the caller's transaction, so it
 * is sent exactly when the change it reports is saved. The EmailWorker sends the queue in the
 * background, retrying failures.
 *
 * Templates: a conference's own copy (Conference Settings › Email Templates; `enabled: false` turns
 * that email off) wins over the platform default (Super Admin › Email Templates). Account emails
 * always use the platform default.
 */
@Injectable()
export class EmailQueueService {
  /** EMAIL_ONLY_TO_ROLES (testing): the recipient types that are sent, lower case; null = everyone. */
  private readonly onlyTo: Set<string> | null;

  constructor(config: ConfigService<Env, true>) {
    const only = (config.get('EMAIL_ONLY_TO_ROLES', { infer: true }) ?? '')
      .split(',')
      .map((r) => r.trim().toLowerCase())
      .filter(Boolean);
    this.onlyTo = only.length ? new Set(only) : null;
    this.authorTemplates = (
      config.get('EMAIL_AUTHOR_ONLY_TEMPLATES', { infer: true }) ?? ''
    )
      .split(',')
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean);
  }

  /**
   * EMAIL_AUTHOR_ONLY_TEMPLATES (testing): template-key prefixes (lower case) an Author may be sent
   * (e.g. "screening"); empty = no limit.
   */
  private readonly authorTemplates: string[];

  /** Why an email is held back in test mode, or null when it is sent. */
  private heldBack(
    recipientType: string | null | undefined,
    templateKey: string,
  ): string | null {
    const type = (recipientType ?? '').trim().toLowerCase();
    if (this.onlyTo && !this.onlyTo.has(type)) {
      return `Not sent: test mode (EMAIL_ONLY_TO_ROLES only sends to ${[...this.onlyTo].join(', ')})`;
    }
    if (
      type === 'author' &&
      this.authorTemplates.length > 0 &&
      !this.authorTemplates.some((p) => templateKey.toLowerCase().startsWith(p))
    ) {
      return `Not sent: test mode (EMAIL_AUTHOR_ONLY_TEMPLATES only sends authors: ${this.authorTemplates.join(', ')})`;
    }
    return null;
  }

  async enqueue(
    executor: Executor,
    event: string,
    emails: OutgoingEmail | readonly OutgoingEmail[],
    options: { sentBy?: string | null } = {},
  ): Promise<QueueResult> {
    const list = Array.isArray(emails) ? emails : [emails as OutgoingEmail];
    const templates = await this.loadTemplates(executor, list);
    const names = await this.accountNames(executor, list);
    const contacts = await this.contactEmails(executor, list);
    // A person whose account was deleted hears nothing from the conferences any more.
    const gone = await this.deletedAddresses(executor, list);
    const seen = new Set<string>();
    const rows: (typeof emailLog.$inferInsert)[] = [];
    let skipped = 0;

    for (const email of list) {
      const address = email.to.email.trim();
      const key = 'template' in email ? email.template : email.key;
      const dedupe = `${key}:${address.toLowerCase()}`;
      if (
        !VALID_EMAIL.test(address) ||
        seen.has(dedupe) ||
        gone.has(address.toLowerCase())
      ) {
        skipped += 1;
        continue;
      }
      seen.add(dedupe);

      let subject: string;
      let body: string;
      let label: string;
      let heading: string;
      if ('template' in email) {
        const template = templates.resolve(
          email.template,
          email.conference,
          email.version,
        );
        if (!template) {
          skipped += 1; // turned off by the conference
          continue;
        }
        const values = {
          conference_name: email.conference?.title ?? '',
          conference_acronym: email.conference?.acronym ?? '',
          contact_email: contacts.get(email.conference?.id ?? '') ?? '',
          ...email.values,
          ...recipientNames(email, names.get(address.toLowerCase())),
        };
        subject = renderTemplate(template.subject, values, { html: false });
        body =
          renderTemplate(sanitizeEmailHtml(template.body), values, {
            html: true,
          }) + (email.afterBodyHtml ?? '');
        // The heading can use merge fields too ("Action required – {{conference_name}}").
        heading = renderTemplate(template.heading, values, { html: false });
        label = heading || template.label;
      } else {
        subject = email.subject;
        body = email.body;
        label = email.label;
        heading = email.heading ?? email.label;
      }

      const heldBack = this.heldBack(email.recipientType, key);
      rows.push({
        conferenceId: email.conference?.id ?? null,
        submissionId: email.submissionId ?? null,
        event,
        templateKey: key,
        templateLabel: label,
        toEmail: address,
        toName: email.to.name?.trim() || null,
        recipientType: email.recipientType ?? null,
        subject,
        body,
        html: frameEmail(body, { title: heading }),
        text: htmlToText(body),
        replyTo:
          email.conference?.contactEmail &&
          VALID_EMAIL.test(email.conference.contactEmail)
            ? email.conference.contactEmail
            : null,
        // Test mode (EMAIL_ONLY_TO_ROLES): kept in Email Logs, never sent.
        ...(heldBack === null
          ? { status: 'queued' }
          : { status: 'failed', error: heldBack, nextAttemptAt: null }),
        sentBy: options.sentBy ?? null,
        attachments: email.attachments?.length ? email.attachments : null,
      });
    }

    if (rows.length > 0) {
      await executor.insert(emailLog).values(rows);
    }
    return { queued: rows.length, skipped };
  }

  /**
   * One templated email exactly as it would be sent (the conference's copy of the template wins over the
   * platform default), without queueing it. `off` is true when the conference turned that email off.
   */
  async preview(
    executor: Executor,
    email: TemplateEmail,
  ): Promise<{
    subject: string;
    html: string;
    text: string;
    off: boolean;
    /** The template (or version) whose words these are: what "Change the wording" opens. */
    templateKey: string;
  }> {
    const templates = await this.loadTemplates(executor, [email]);
    const names = await this.accountNames(executor, [email]);
    const contacts = await this.contactEmails(executor, [email]);
    const templateKey = versionKey(email.template, email.version);
    const template = templates.resolve(
      email.template,
      email.conference,
      email.version,
    );
    if (!template) {
      return { subject: '', html: '', text: '', off: true, templateKey };
    }
    const values = {
      conference_name: email.conference?.title ?? '',
      conference_acronym: email.conference?.acronym ?? '',
      contact_email: contacts.get(email.conference?.id ?? '') ?? '',
      ...email.values,
      ...recipientNames(email, names.get(email.to.email.trim().toLowerCase())),
    };
    const body =
      renderTemplate(sanitizeEmailHtml(template.body), values, { html: true }) +
      (email.afterBodyHtml ?? '');
    return {
      subject: renderTemplate(template.subject, values, { html: false }),
      html: frameEmail(body, {
        title: renderTemplate(template.heading, values, { html: false }),
      }),
      text: htmlToText(body),
      off: false,
      templateKey,
    };
  }

  /**
   * `{{contact_email}}` of every conference email: the conference's contact email, else the email of the account
   * that created it, so "write to us at …" is never empty. By conference id.
   */
  private async contactEmails(
    executor: Executor,
    emails: readonly OutgoingEmail[],
  ): Promise<Map<string, string>> {
    const ids = [
      ...new Set(
        emails.flatMap((e) =>
          'template' in e && e.conference ? [e.conference.id] : [],
        ),
      ),
    ];
    if (ids.length === 0) return new Map();
    const rows = await executor
      .select({
        id: conferences.id,
        contact: conferences.contactEmail,
        creator: users.email,
      })
      .from(conferences)
      .leftJoin(users, eq(users.id, conferences.createdBy))
      .where(inArray(conferences.id, ids));
    return new Map(
      rows.map((r) => [r.id, r.contact?.trim() || r.creator?.trim() || '']),
    );
  }

  /** The profile names of the accounts these template emails go to, by lower-case address. */
  /** The addresses (lower case) of accounts that were deleted: nothing is sent to them. */
  private async deletedAddresses(
    executor: Executor,
    emails: readonly OutgoingEmail[],
  ): Promise<Set<string>> {
    const addresses = [
      ...new Set(
        emails.map((e) => e.to.email.trim().toLowerCase()).filter(Boolean),
      ),
    ];
    if (addresses.length === 0) return new Set();
    const rows = await executor
      .select({ email: users.email })
      .from(users)
      .where(
        and(
          eq(users.status, 'deleted'),
          inArray(sql`lower(${users.email})`, addresses),
        ),
      );
    return new Set(rows.map((r) => (r.email ?? '').toLowerCase()));
  }

  private async accountNames(
    executor: Executor,
    emails: readonly OutgoingEmail[],
  ): Promise<Map<string, AccountName>> {
    const addresses = [
      ...new Set(
        emails
          .filter((e) => 'template' in e)
          .map((e) => e.to.email.trim().toLowerCase())
          .filter(Boolean),
      ),
    ];
    if (addresses.length === 0) return new Map();
    const rows = await executor
      .select({
        email: users.email,
        firstName: profiles.firstName,
        lastName: profiles.lastName,
      })
      .from(users)
      .innerJoin(profiles, eq(profiles.id, users.id))
      .where(inArray(sql`lower(${users.email})`, addresses));
    return new Map(
      rows.map((r) => [
        (r.email ?? '').toLowerCase(),
        { firstName: r.firstName.trim(), lastName: r.lastName.trim() },
      ]),
    );
  }

  private async loadTemplates(
    executor: Executor,
    emails: readonly OutgoingEmail[],
  ) {
    const templated = emails.filter((e): e is TemplateEmail => 'template' in e);
    const keys = [
      ...new Set(
        templated.flatMap((e) =>
          e.version
            ? [e.template, versionKey(e.template, e.version)]
            : [e.template],
        ),
      ),
    ];
    const platform = new Map<string, typeof emailTemplates.$inferSelect>();
    const own = new Map<string, typeof conferenceEmailTemplates.$inferSelect>();
    if (keys.length > 0) {
      for (const row of await executor
        .select()
        .from(emailTemplates)
        .where(inArray(emailTemplates.key, keys))) {
        platform.set(row.key, row);
      }
      const conferenceIds = [
        ...new Set(
          templated.flatMap((e) => (e.conference ? [e.conference.id] : [])),
        ),
      ];
      if (conferenceIds.length > 0) {
        for (const row of await executor
          .select()
          .from(conferenceEmailTemplates)
          .where(
            and(
              inArray(conferenceEmailTemplates.conferenceId, conferenceIds),
              inArray(conferenceEmailTemplates.key, keys),
            ),
          )) {
          own.set(`${row.conferenceId}:${row.key}`, row);
        }
      }
    }

    return {
      /**
       * The template to send, or null when the conference turned the email off. With a version, its words
       * come from that version (the conference's copy, else the default; the email's own if it has none).
       */
      resolve(
        key: string,
        conference: EmailConference | null | undefined,
        version?: string,
      ): Template | null {
        const base = platform.get(key);
        if (!base) {
          throw new Error(`Unknown email template "${key}"`);
        }
        const copyOf = (k: string) =>
          base.module === 'account' || !conference
            ? undefined
            : own.get(`${conference.id}:${k}`);
        const copy = copyOf(key);
        if (copy && !copy.enabled) {
          return null;
        }
        const vKey = versionKey(key, version);
        // A reason the conference added has no platform row: its words are the conference's own row.
        const reason =
          !platform.has(vKey) && isCustomVersionKey(vKey)
            ? copyOf(vKey)
            : undefined;
        if (reason) {
          return {
            label: base.label,
            heading: headingOf(copy, base),
            subject: reason.subject.trim() ? reason.subject : base.subject,
            body: reason.body.trim() ? reason.body : base.body,
          };
        }
        const words = platform.get(vKey) ?? base;
        const wordsCopy = platform.has(vKey) ? copyOf(vKey) : copy;
        return {
          label: base.label,
          heading: headingOf(copy, base),
          subject: wordsCopy?.subject.trim()
            ? wordsCopy.subject
            : words.subject,
          body: wordsCopy?.body.trim() ? wordsCopy.body : words.body,
        };
      },
    };
  }
}
