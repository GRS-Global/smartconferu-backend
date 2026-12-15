import { Injectable } from '@nestjs/common';
import { and, desc, eq, inArray } from 'drizzle-orm';
import {
  conferences,
  submissionFiles,
} from '../../core/database/schema/index.js';
import { emailAttachesPaper } from '../../core/policy/conference-policy.js';
import type { Executor } from '../../core/database/database.types.js';
import {
  emailDate,
  escapeHtml,
  firstName,
  renderTemplate,
  VALID_EMAIL,
} from '../../core/email/email-render.js';
import { sanitizeEmailHtml } from '../../core/email/email-sanitize.js';
import type {
  EmailConference,
  OutgoingEmail,
  WrittenEmail,
  TemplateEmail,
} from '../../core/email/email-queue.service.js';
import {
  EmailRecipientsService,
  type Person,
} from '../../core/email/email-recipients.service.js';
import { paperId } from './submission.mapper.js';
import type { AuthorRow, SubmissionRow } from './submissions.repository.js';
import { appPaths } from '../../core/http/app-paths.js';
import { isOnBehalf } from '../../core/rbac/authorship.js';
import { versionIdOf } from '../../core/email/template-fields.js';
import {
  type CorrectionFacts,
  correctionValues,
  correctionVersion,
} from './screening/correction-notice.js';
import {
  longDeadline,
  plagiarismFigures,
  plagiarismVersion,
  plagiarismWording,
} from './screening/plagiarism-notice.js';
import { deadlineDay } from './screening/screening-reminders.js';

/** A paper bigger than this goes as a link, not an attachment (the email worker sends at most 20 MB in all, reports included). */
const PAPER_ATTACH_MAX_BYTES = 15 * 1024 * 1024;

/** Everything the paper emails are built from. */
export interface PaperContext {
  conference: EmailConference & {
    slug: string;
    submissionDeadline: Date | null;
  };
  submission: SubmissionRow;
  authors: AuthorRow[];
  /** Who did the action. */
  actor: Person;
}

interface Recipient {
  email: string;
  name: string;
  hasAccount: boolean;
  corresponding: boolean;
}

const key = (email: string) => email.trim().toLowerCase();

function unique(list: Recipient[]): Recipient[] {
  const seen = new Set<string>();
  return list.filter((r) => {
    if (!VALID_EMAIL.test(r.email.trim()) || seen.has(key(r.email))) {
      return false;
    }
    seen.add(key(r.email));
    return true;
  });
}

/**
 * Builds the emails about a paper (who gets which template, with which values), as the app's old
 * src/shared/emailRequest.js did. The callers queue them in the same transaction as the change.
 *
 * Who hears what:
 * - updates (received, screening, withdrawal) go to the submitter and every corresponding author;
 * - the other authors are told once that they were added as a co-author;
 * - people without an account are also welcomed to Smartconferu (once).
 */
@Injectable()
export class SubmissionEmailsService {
  constructor(private readonly recipients: EmailRecipientsService) {}

  private link(path: string) {
    return this.recipients.link(path);
  }

  /** The submitter and the corresponding authors; the other authors separately. */
  private async authorRecipients(executor: Executor, ctx: PaperContext) {
    const submitter = (
      await this.recipients.people(executor, [ctx.submission.submitterId])
    ).get(ctx.submission.submitterId);
    // Authors whose email is still to come hear nothing until it is added.
    const reachable = ctx.authors.filter(
      (a): a is AuthorRow & { email: string } => a.email !== null,
    );
    const person = (a: AuthorRow & { email: string }): Recipient => ({
      email: a.email,
      name: a.name,
      hasAccount: a.userId !== null,
      corresponding: a.isCorresponding,
    });
    // A chair who submitted for the authors is not one of them: the authors' emails go to the
    // corresponding authors only.
    const updates = unique([
      ...(submitter && !isOnBehalf(ctx.submission.details)
        ? [
            {
              email: submitter.email,
              name: submitter.name,
              hasAccount: true,
              corresponding: true,
            },
          ]
        : []),
      ...reachable.filter((a) => a.isCorresponding).map(person),
    ]);
    const submitterEmail = submitter ? key(submitter.email) : '';
    const coAuthors = unique(reachable.map(person)).filter(
      (a) => key(a.email) !== submitterEmail,
    );
    return { updates, coAuthors, submitterEmail };
  }

  /** Who hears about a paper's updates: the submitter and every corresponding author, once each. */
  async authorUpdates(
    executor: Executor,
    ctx: PaperContext,
  ): Promise<{ email: string; name: string }[]> {
    return (await this.authorRecipients(executor, ctx)).updates;
  }

  private common(ctx: PaperContext) {
    const details = ctx.submission.details as Record<string, unknown>;
    return {
      // The paper's number only (no acronym) in every email.
      submission_id: String(ctx.submission.paperNo),
      paper_number: String(ctx.submission.paperNo),
      paper_title: ctx.submission.title,
      track:
        typeof details.track === 'string' ? details.track : 'General Track',
      presentation_type:
        typeof details.presentationType === 'string'
          ? details.presentationType
          : 'Paper Presentation',
      edit_deadline:
        emailDate(ctx.conference.submissionDeadline) ||
        'the submission deadline',
      submitter_name: ctx.actor.name,
    };
  }

  private paperId(ctx: PaperContext) {
    return paperId(ctx.conference.acronym, ctx.submission.paperNo);
  }

  private base(ctx: PaperContext) {
    return { conference: ctx.conference, submissionId: ctx.submission.id };
  }

  private coAuthorAdded(
    ctx: PaperContext,
    to: Recipient,
    submitterIsAuthor: boolean,
  ): TemplateEmail {
    return {
      ...this.base(ctx),
      template: 'coAuthorAdded',
      recipientType: 'Co-author',
      to,
      values: {
        ...this.common(ctx),
        first_name: firstName(to.name, to.email),
        claim_link: this.link(to.hasAccount ? '/login' : '/register'),
        updates_note:
          submitterIsAuthor && to.corresponding
            ? 'You are marked as a corresponding author, so you will receive every update about this paper by email.'
            : 'You can follow the paper from your dashboard; the corresponding authors receive the email updates.',
      },
    };
  }

  private async chairAlerts(executor: Executor, ctx: PaperContext) {
    const pid = this.paperId(ctx);
    return (await this.recipients.chairs(executor, ctx.conference.id)).map(
      (c): TemplateEmail => ({
        ...this.base(ctx),
        template: 'newSubmissionAlert',
        recipientType: 'Chair',
        to: c,
        values: {
          ...this.common(ctx),
          first_name: firstName(c.name, c.email),
          submission_link: this.link(
            appPaths.chairPaper(ctx.conference.slug, pid),
          ),
        },
      }),
    );
  }

  /** An author submitted: "Submission received", co-authors told, chairs alerted. */
  async received(
    executor: Executor,
    ctx: PaperContext,
  ): Promise<OutgoingEmail[]> {
    const pid = this.paperId(ctx);
    const { updates, coAuthors, submitterEmail } = await this.authorRecipients(
      executor,
      ctx,
    );
    const receipt = updates
      .filter((a) => key(a.email) === submitterEmail)
      .map((a): TemplateEmail => ({
        ...this.base(ctx),
        template: 'submissionReceived',
        recipientType: 'Author',
        to: a,
        values: {
          ...this.common(ctx),
          first_name: firstName(a.name, a.email),
          submission_link: this.link(
            appPaths.authorPaper(ctx.conference.slug, pid),
          ),
        },
      }));
    return [
      ...receipt,
      ...(await this.recipients.welcomeEmails(
        executor,
        coAuthors.filter((a) => !a.hasAccount),
      )),
      ...coAuthors.map((a) => this.coAuthorAdded(ctx, a, true)),
      ...(await this.chairAlerts(executor, ctx)),
    ];
  }

  /**
   * A chair submitted for an author: the corresponding authors get "Submitted on your behalf", the
   * others "added as a co-author", the chairs the alert. `only`: resend to these authors only.
   */
  async onBehalf(
    executor: Executor,
    ctx: PaperContext,
    only?: readonly string[],
  ): Promise<OutgoingEmail[]> {
    const pid = this.paperId(ctx);
    const { updates, coAuthors, submitterEmail } = await this.authorRecipients(
      executor,
      ctx,
    );
    const forAuthors = updates.filter((a) => key(a.email) !== submitterEmail);
    const behalf = (a: Recipient): TemplateEmail => ({
      ...this.base(ctx),
      template: 'submittedOnBehalf',
      recipientType: 'Author',
      to: a,
      values: {
        ...this.common(ctx),
        chair_name: ctx.actor.name,
        first_name: firstName(a.name, a.email),
        submission_link: this.link(
          a.hasAccount
            ? appPaths.authorPaper(ctx.conference.slug, pid)
            : '/register',
        ),
      },
    });

    if (only) {
      const wanted = new Set(only.map(key));
      const sendTo = forAuthors.filter(
        (a) => wanted.size === 0 || wanted.has(key(a.email)),
      );
      return [
        ...sendTo.map(behalf),
        ...(await this.recipients.welcomeEmails(
          executor,
          sendTo.filter((a) => !a.hasAccount),
        )),
      ];
    }

    const forKeys = new Set(forAuthors.map((a) => key(a.email)));
    return [
      ...forAuthors.map(behalf),
      ...(await this.recipients.welcomeEmails(
        executor,
        coAuthors.filter((a) => !a.hasAccount),
      )),
      ...coAuthors
        .filter((a) => !forKeys.has(key(a.email)))
        .map((a) => this.coAuthorAdded(ctx, a, false)),
      ...(await this.chairAlerts(executor, ctx)),
    ];
  }

  /**
   * Authors were added to the list. On a paper a chair submitted for its authors, a new
   * corresponding author is who it was submitted for ("Submitted on your behalf"); everyone else is
   * told they were added as a co-author.
   */
  async authorsAdded(
    executor: Executor,
    ctx: PaperContext,
    added: readonly AuthorRow[],
    onBehalf: boolean,
  ): Promise<OutgoingEmail[]> {
    if (added.length === 0) {
      return [];
    }
    const { coAuthors } = await this.authorRecipients(executor, ctx);
    const addedKeys = new Set(
      added.flatMap((a) => (a.email ? [key(a.email)] : [])),
    );
    const list = coAuthors.filter((a) => addedKeys.has(key(a.email)));
    const behalfTo = onBehalf ? list.filter((a) => a.corresponding) : [];
    const others = list.filter((a) => !behalfTo.includes(a));
    return [
      ...(behalfTo.length > 0
        ? await this.onBehalf(
            executor,
            ctx,
            behalfTo.map((a) => a.email),
          )
        : []),
      ...others.map((a) => this.coAuthorAdded(ctx, a, !onBehalf)),
      ...(await this.recipients.welcomeEmails(
        executor,
        others.filter((a) => !a.hasAccount),
      )),
    ];
  }

  /**
   * The chair's own email to some of a paper's authors ("Email authors" on a paper). `{{first_name}}`,
   * `{{paper_title}}`, `{{submission_id}}`, `{{conference_name}}`... are filled in per person.
   */
  message(
    ctx: PaperContext,
    to: readonly { email: string; name: string }[],
    message: { subject: string; body: string },
  ): WrittenEmail[] {
    const link = this.link(
      appPaths.authorPaper(ctx.conference.slug, this.paperId(ctx)),
    );
    return to.map((a): WrittenEmail => {
      const values = {
        ...this.common(ctx),
        first_name: firstName(a.name, a.email),
        conference_name: ctx.conference.title,
        conference_acronym: ctx.conference.acronym,
        submission_link: link,
      };
      return {
        ...this.base(ctx),
        key: 'paperMessage',
        label: 'Message from the chair',
        heading: '', // the chair's own message: only what they wrote
        recipientType: 'Author',
        to: a,
        subject: renderTemplate(message.subject, values, { html: false }),
        body: renderTemplate(sanitizeEmailHtml(message.body), values, {
          html: true,
        }),
      };
    });
  }

  /** The chair asks the authors to fix something by a date. */
  async fixRequested(
    executor: Executor,
    ctx: PaperContext,
    ask: { issue: string; fixBy: string },
  ): Promise<OutgoingEmail[]> {
    const { updates } = await this.authorRecipients(executor, ctx);
    const link = this.link(
      appPaths.authorPaper(ctx.conference.slug, this.paperId(ctx)),
    );
    return updates.map((a): OutgoingEmail => ({
      ...this.base(ctx),
      template: 'fixSubmission',
      recipientType: 'Author',
      to: a,
      values: {
        ...this.common(ctx),
        first_name: firstName(a.name, a.email),
        issue_text: escapeHtml(ask.issue).replace(/\n/g, '<br>'),
        fix_by: emailDate(ask.fixBy),
        submission_link: link,
      },
    }));
  }

  /** The paper was withdrawn: its authors (updates list) and the chairs. */
  async withdrawn(
    executor: Executor,
    ctx: PaperContext,
  ): Promise<OutgoingEmail[]> {
    const values = {
      // The paper's number only (no acronym) in every email.
      submission_id: String(ctx.submission.paperNo),
      paper_title: ctx.submission.title,
    };
    const { updates } = await this.authorRecipients(executor, ctx);
    const chairs = await this.recipients.chairs(executor, ctx.conference.id);
    const email = (
      to: { email: string; name: string },
      recipientType: string,
    ): TemplateEmail => ({
      ...this.base(ctx),
      template: 'submissionWithdrawn',
      recipientType,
      to,
      values: { ...values, first_name: firstName(to.name, to.email) },
    });
    return [
      ...updates.map((a) => email(a, 'Author')),
      ...chairs.map((c) => email(c, 'Chair')),
    ];
  }

  /**
   * The values of the standard Plagiarism Check revision email (template screeningRevision): which findings it
   * carries (similarity, AI, or both), their figures and limits, the deadline with its time, the contact and the place.
   */
  private plagiarismValues(
    ctx: PaperContext,
    record: ScreeningRecord,
    p: PlagiarismContext,
    step: 'main' | 'reminder' | 'last' | 'final',
  ): Record<string, string> {
    const figures = plagiarismFigures(record, p);
    // The old sentences, only for a conference's edited older text; the versions write their own words.
    const wording = plagiarismWording(figures, step);
    const day = deadlineDay(record.outcome?.deadline);
    const link = this.link(
      appPaths.authorPaper(ctx.conference.slug, this.paperId(ctx)),
    );
    const contact = ctx.conference.contactEmail?.trim();
    return {
      // Data: the report's figures and the conference's limits ("—" for a figure not read).
      similarity_percent:
        figures.similarity == null ? '—' : String(figures.similarity),
      similarity_limit: String(figures.similarityLimit),
      ai_percent: figures.ai == null ? '—' : String(figures.ai),
      ai_limit: String(figures.aiLimit),
      // Where the revised paper goes: the conference's contact email, else the author's submission page
      // (the template says "must be submitted only to {{contact_email}}").
      contact_email: contact || `your submission page: ${link}`,
      plagiarism_kind: wording.kind,
      plagiarism_findings: wording.findingsHtml,
      closing_request: wording.closingRequest,
      report_note: wording.reportNote,
      thanks_line: wording.thanks,
      revision_deadline:
        longDeadline(day, p.place.timezone) ||
        'the date on your submission page',
      submit_line: contact
        ? `The revised manuscript must be submitted only to ${contact}.`
        : `The revised manuscript must be uploaded only from your submission page: ${link}`,
      conference_location:
        [p.place.city, p.place.country].filter(Boolean).join(', ') ||
        ctx.conference.title,
    };
  }

  /**
   * The author's latest paper file as an email attachment, when the conference switched "send the paper with this email" on for the email
   * (null otherwise, or when the paper has no file yet). `already` = paths that go anyway.
   */
  private async latestPaperFor(
    executor: Executor,
    ctx: PaperContext,
    template: string,
    already: readonly string[],
  ): Promise<{
    file: { path: string; fileName: string } | null;
    tooBig: { fileName: string; sizeBytes: number } | null;
  }> {
    const none = { file: null, tooBig: null };
    const [conference] = await executor
      .select({ settings: conferences.settings })
      .from(conferences)
      .where(eq(conferences.id, ctx.conference.id));
    if (!emailAttachesPaper(conference?.settings, template)) return none;
    const [file] = await executor
      .select({
        path: submissionFiles.storagePath,
        fileName: submissionFiles.fileName,
        sizeBytes: submissionFiles.sizeBytes,
      })
      .from(submissionFiles)
      .where(
        and(
          eq(submissionFiles.submissionId, ctx.submission.id),
          inArray(submissionFiles.kind, ['paper', 'revision', 'camera_ready']),
        ),
      )
      .orderBy(desc(submissionFiles.version), desc(submissionFiles.uploadedAt))
      .limit(1);
    if (!file || already.includes(file.path) || file.path.includes('..')) {
      return none;
    }
    // A mail carries at most ~20 MB: a bigger paper goes as a link to the author's submission page instead.
    if ((file.sizeBytes ?? 0) > PAPER_ATTACH_MAX_BYTES) {
      return {
        file: null,
        tooBig: { fileName: file.fileName, sizeBytes: file.sizeBytes ?? 0 },
      };
    }
    return { file: { path: file.path, fileName: file.fileName }, tooBig: null };
  }

  /**
   * A screening decision on version n: correction (Initial Check), revision (Plagiarism Check) or
   * a rejection. Uses what the chair saved on that version. Co-authors only when asked.
   */
  async screening(
    executor: Executor,
    ctx: PaperContext,
    notice: {
      record: ScreeningRecord;
      stage: 'correction' | 'revision' | 'reject' | 'clear';
      kind: 'main' | 'reminder' | 'last' | 'final';
      coAuthors: boolean;
      /** Only these authors (emails), for a reminder timed to each one's morning. */
      only?: readonly string[];
      /** Report files (names) left off this email. */
      skipFiles?: readonly string[];
      /** Plagiarism check passed: send the version's report(s) too. */
      attachReport?: boolean;
      /** Plagiarism Check revisions: the conference's limits and place, for the standard wording. */
      plagiarism?: PlagiarismContext;
      /** Initial Check corrections: the check's values and what failed, for the checklist and the version. */
      correction?: CorrectionFacts;
      /** The version the chair picked (else the one the paper was sent before, else the one that fits). */
      version?: string;
    },
  ): Promise<OutgoingEmail[]> {
    const { record, stage, kind } = notice;
    const pid = this.paperId(ctx);
    const reasons = screeningReasons(
      record,
      stage === 'clear' ? 'revision' : stage,
    );
    const suffix =
      stage === 'reject' || stage === 'clear'
        ? ''
        : (
            {
              reminder: 'Reminder',
              last: 'LastChance',
              // The chair's Last chance after the deadline: its own email (Reminder 2, the last day, is "LastChance").
              final: 'Final',
              main: '',
            } as const
          )[kind];
    const template =
      stage === 'correction'
        ? `screeningCorrection${suffix}`
        : stage === 'revision'
          ? `screeningRevision${suffix}`
          : stage === 'clear'
            ? 'screeningPassed'
            : 'deskRejection';
    const values = {
      submission_id: String(ctx.submission.paperNo),
      paper_title: ctx.submission.title,
      upload_link: this.link(appPaths.authorPaper(ctx.conference.slug, pid)),
      correction_reasons: reasons.html,
      correction_deadline:
        reasons.deadline || 'the date on your submission page',
      revision_reasons: reasons.html,
      revision_deadline: reasons.deadline || 'the date on your submission page',
      similarity_percent:
        record.report?.similarity != null
          ? String(record.report.similarity)
          : '—',
      reason: reasons.html,
      // Where authors write back (Initial Check and Plagiarism Check emails): the conference's contact
      // email, else the author's submission page.
      contact_email:
        ctx.conference.contactEmail?.trim() ||
        `your submission page: ${this.link(appPaths.authorPaper(ctx.conference.slug, pid))}`,
      ...(notice.plagiarism
        ? this.plagiarismValues(ctx, record, notice.plagiarism, kind)
        : {}),
      ...(stage === 'correction' && notice.correction
        ? {
            ...correctionValues(notice.correction),
            // Only what the chair typed as a note ('' when nothing); the failed checks are the version's own text.
            chair_note: chairNoteOf(record),
          }
        : {}),
    };
    const all = await this.authorRecipients(executor, ctx);
    const only = notice.only ? new Set(notice.only.map(key)) : null;
    const updates = only
      ? all.updates.filter((a) => only.has(key(a.email)))
      : all.updates;
    const coAuthors = only ? [] : all.coAuthors;
    // A Plagiarism Check revision or rejection carries the report(s) the chair added to that version.
    const reportFiles =
      stage === 'correction' || (stage === 'clear' && !notice.attachReport)
        ? []
        : screeningReportFiles(record, notice.skipFiles);
    // The conference can send the author's latest paper (PDF) with an Initial Check / Plagiarism Check email (Email Templates).
    const { file: paper, tooBig } =
      stage === 'reject'
        ? { file: null, tooBig: null }
        : await this.latestPaperFor(
            executor,
            ctx,
            template,
            reportFiles.map((f) => f.path),
          );
    const attachments = paper ? [...reportFiles, paper] : reportFiles;
    const afterBodyHtml = tooBig
      ? `<p>Your paper (${escapeHtml(tooBig.fileName)}, ${Math.round(tooBig.sizeBytes / 1048576)} MB) is too large to attach to an email. You can download it from your submission page: <a href="${escapeHtml(this.link(appPaths.authorPaper(ctx.conference.slug, pid)))}">${escapeHtml(this.link(appPaths.authorPaper(ctx.conference.slug, pid)))}</a></p>`
      : undefined;
    // The version that fits: a Plagiarism Check revision by the report (similarity, AI, both, other), an
    // Initial Check correction's first email by the checks that failed. Such an email always names its
    // version ('' = its own text), so the dialog can offer the others.
    const hasVersions =
      stage === 'clear' ||
      (stage === 'revision' && Boolean(notice.plagiarism)) ||
      (stage === 'correction' && Boolean(notice.correction));
    const version =
      stage === 'clear'
        ? // Only a wording the conference added changes it (the email has no fixed versions).
          chosenVersion(template, undefined, notice.version, () => '')
        : stage === 'revision' && notice.plagiarism
          ? chosenVersion(
              template,
              record.outcome?.emailVersion,
              notice.version,
              () =>
                plagiarismVersion(
                  plagiarismFigures(record, notice.plagiarism!),
                ),
            )
          : stage === 'correction' && notice.correction
            ? chosenVersion(
                template,
                record.correction?.emailVersion,
                notice.version,
                // The reminders have no fixed versions: only a reason of the conference's own changes them.
                () =>
                  kind === 'main' ? correctionVersion(notice.correction!) : '',
              )
            : '';
    // Every author who gets this notice gets the same email, the conference's own wording for it (same version, reason,
    // deadline, report and paper), each greeted by their own first name.
    const mailTo = (a: Recipient): TemplateEmail => ({
      ...this.base(ctx),
      template,
      ...(hasVersions ? { version } : {}),
      ...(afterBodyHtml ? { afterBodyHtml } : {}),
      recipientType: 'Author',
      to: a,
      values: { ...values, first_name: firstName(a.name, a.email) },
      ...(attachments.length ? { attachments } : {}),
    });
    const out: OutgoingEmail[] = updates.map(mailTo);
    if (notice.coAuthors && stage !== 'reject' && stage !== 'clear') {
      const already = new Set(updates.map((a) => key(a.email)));
      out.push(
        ...coAuthors.filter((c) => !already.has(key(c.email))).map(mailTo),
      );
    }
    return out;
  }
}

/**
 * The version of an email a paper gets (its TEMPLATE_VERSIONS id): the chair's pick for this email, else
 * the one the paper was sent before (so the reminders follow it), else the one that fits (`fits`).
 * `email` names the versions (the first email's key: the reminders share its version names).
 */
export function chosenVersion(
  email: string,
  saved: string | undefined,
  picked: string | undefined,
  fits: () => string,
): string {
  for (const choice of [picked, saved]) {
    const id = choice ? versionIdOf(email, choice) : undefined;
    if (id !== undefined) return id;
  }
  return fits();
}

/** The parts of a screening record the emails use. */
/** What the standard Plagiarism Check email needs about the conference: its limits and place. */
export interface PlagiarismContext {
  limits: { similarityLimit: number; aiLimit: number };
  place: {
    city: string | null;
    country: string | null;
    timezone: string | null;
  };
}

export interface ScreeningRecord {
  check?: { comment?: string };
  correction?: {
    reasons?: string[];
    note?: string;
    deadline?: string;
    /** The version of the first correction email the chair sent (TEMPLATE_VERSIONS choice). */
    emailVersion?: string;
  };
  outcome?: {
    kind?: string;
    reasons?: string[];
    note?: string;
    deadline?: string;
    /** The version of the revision email the chair sent (similarity / ai / both / other): its reminders follow it. */
    emailVersion?: string;
  };
  report?: {
    similarity?: number | string | null;
    ai?: number | string | null;
    /** The report files the chair added (names); `paths` maps each name to its stored file. */
    files?: unknown;
    file?: unknown;
  };
  /** Stored files of this version's record (only inside the paper's folder: checked when the record is saved). */
  paths?: Record<string, unknown>;
}

/** Similarity report first, AI report second, anything else after them. */
const reportRank = (name: string) =>
  /^sim_|similarity/i.test(name) ? 0 : /^ai_|_ai_report/i.test(name) ? 1 : 2;

/**
 * The plagiarism report files of a screening record, as email attachments (stored path + the name the
 * chair gave it), the Similarity report first and the AI report second. `skip` = names the chair took off.
 */
export function screeningReportFiles(
  record: ScreeningRecord,
  skip: readonly string[] = [],
): { path: string; fileName: string }[] {
  const names = Array.isArray(record.report?.files)
    ? record.report.files
    : [record.report?.file];
  const seen = new Set<string>();
  const out: { path: string; fileName: string }[] = [];
  for (const name of names) {
    if (typeof name !== 'string' || !name || seen.has(name)) continue;
    if (skip.includes(name)) continue;
    const path = record.paths?.[name];
    if (typeof path !== 'string' || !path || path.includes('..')) continue;
    seen.add(name);
    out.push({
      path,
      fileName: /\.pdf$/i.test(name) ? name : `${name}.pdf`,
    });
  }
  return out.sort((a, b) => reportRank(a.fileName) - reportRank(b.fileName));
}

/**
 * Whether the authors may open a plagiarism report stored at `path`: it belongs to a version whose
 * Plagiarism Check has a decision the authors were told — cleared, or a revision / rejection that
 * was emailed. Not while it is pending or on hold.
 */
export function reportSharedWithAuthors(
  screening: unknown,
  path: string,
): boolean {
  if (!screening || typeof screening !== 'object') return false;
  for (const value of Object.values(screening as Record<string, unknown>)) {
    if (!value || typeof value !== 'object') continue;
    const record = value as ScreeningRecord & {
      outcome?: { kind?: string; emailedAt?: unknown };
    };
    if (!screeningReportFiles(record).some((f) => f.path === path)) continue;
    const kind = record.outcome?.kind;
    if (kind === 'clear') return true;
    if (
      (kind === 'revision' || kind === 'reject') &&
      record.outcome?.emailedAt
    ) {
      return true;
    }
  }
  return false;
}

/** The reasons and note of a screening decision, as an HTML list, and its deadline. */
/** The chair's own note on an Initial Check correction, as a paragraph ('' when there is none). */
function chairNoteOf(record: ScreeningRecord): string {
  // The app also saves the failed checks' own sentences as reasons; the version already says those.
  const own = (record.correction?.reasons ?? [])
    .map((r) => String(r).trim())
    .filter((r) => r && !isCheckSentence(r));
  const note = String(
    record.check?.comment ?? record.correction?.note ?? '',
  ).trim();
  const lines = [...own.map((r) => `• ${r}`), ...(note ? [note] : [])];
  return lines.length
    ? `<p>${lines.map((l) => escapeHtml(l).replace(/\n/g, '<br>')).join('<br>')}</p>`
    : '';
}

/** A sentence the app writes for a failed Initial Check (evaluateCheck's `problem`), not the chair's own words. */
function isCheckSentence(text: string): boolean {
  return (
    text ===
      'The paper is not editable (scanned or image-only PDF). Please upload a text-based PDF or Word file.' ||
    text === 'The paper must be written in English.' ||
    /^Please use the (single|double) column conference template\.$/.test(
      text,
    ) ||
    /^The paper is too (short|long) \(\d+ pages?\)\. In (single|double) column the (minimum|maximum) is \d+ pages\.$/.test(
      text,
    )
  );
}

export function screeningReasons(
  record: ScreeningRecord,
  stage: 'correction' | 'revision' | 'reject',
): { html: string; text: string; deadline: string; lines: string[] } {
  const plagiarism =
    stage === 'revision' ||
    (stage === 'reject' && record.outcome?.kind === 'reject');
  const reasons =
    (plagiarism
      ? record.outcome?.reasons
      : (record.correction?.reasons ?? record.outcome?.reasons)) ?? [];
  const note = String(
    (plagiarism
      ? record.outcome?.note
      : (record.check?.comment ?? record.correction?.note)) ?? '',
  ).trim();
  const lines = [
    ...reasons.map((r) => `• ${String(r)}`),
    ...(note ? [note] : []),
  ];
  return {
    html:
      lines.map(escapeHtml).join('<br>') || 'Please see your submission page.',
    text: lines.join(' ') || 'Please see your submission page.',
    lines,
    deadline: emailDate(
      deadlineDay(
        plagiarism ? record.outcome?.deadline : record.correction?.deadline,
      ),
    ),
  };
}
