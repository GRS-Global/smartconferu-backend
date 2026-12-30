import { Injectable } from '@nestjs/common';
import { and, asc, eq, like } from 'drizzle-orm';
import {
  conferenceEmailTemplates,
  conferences,
} from '../../core/database/schema/index.js';
import { emailAttachesPaper } from '../../core/policy/conference-policy.js';
import type { AuthUser } from '../../core/auth/auth-user.js';
import type { Tx } from '../../core/database/database.types.js';
import { EmailQueueService } from '../../core/email/email-queue.service.js';
import { AppException } from '../../core/errors/app.exception.js';
import { NotificationsService } from '../../core/notifications/notifications.service.js';
import {
  type PlagiarismContext,
  type ScreeningRecord,
  screeningReasons,
  SubmissionEmailsService,
} from './submission-emails.service.js';
import { paperId } from './submission.mapper.js';
import {
  type SubmissionRow,
  SubmissionsRepository,
} from './submissions.repository.js';
import { SubmissionsService } from './submissions.service.js';
import { appPaths } from '../../core/http/app-paths.js';
import { screeningConfigOf } from './screening/screening-rules.js';
import {
  plagiarismFigures,
  plagiarismVersion,
} from './screening/plagiarism-notice.js';
import {
  choiceOf,
  CUSTOM_VERSION_EMAILS,
  CUSTOM_VERSION_ID,
  isCustomVersionKey,
  reasonFamilyOf,
  TEMPLATE_VERSIONS,
} from '../../core/email/template-fields.js';
import {
  type CorrectionFacts,
  correctionFacts,
  correctionNote,
  correctionVersion,
} from './screening/correction-notice.js';
import type { AutoCheck } from './screening/auto-check.js';
import {
  countryCode,
  isTimeZone,
  zoneOfPlace,
} from '../../core/time/time-zones.js';

export interface ScreeningNotice {
  stage: 'correction' | 'revision' | 'reject' | 'clear';
  /** main: the first email; reminder: Reminder 1; last: Reminder 2 (the last day); final: the chair's Last chance after the deadline. */
  kind: 'main' | 'reminder' | 'last' | 'final';
  coAuthors: boolean;
  /** Only these authors (emails): a reminder sent at each one's own morning. */
  only?: readonly string[];
  /** The bell for the paper's linked accounts (default true; once per reminder, not per author). */
  bell?: boolean;
  /** Report files (names) the chair took off this email; they stay on the version. */
  skipFiles?: readonly string[];
  /** Plagiarism check passed email: send the report(s) of the version too (default no). */
  attachReport?: boolean;
  /** Plagiarism Check revision emails: the version the chair picked (else the saved one, else the report's). */
  version?: string;
}

/**
 * Tells the authors a screening decision saved on a version: their bell, and the email (queued in
 * the caller's transaction). Used by the chair's "send" and by AI mode's automatic send-back.
 */
@Injectable()
export class ScreeningNoticeService {
  constructor(
    private readonly submissions: SubmissionsRepository,
    private readonly papers: SubmissionsService,
    private readonly notifications: NotificationsService,
    private readonly emails: EmailQueueService,
    private readonly paperEmails: SubmissionEmailsService,
  ) {}

  /**
   * Who a screening email goes to (the submitter and the corresponding authors, never a chair who
   * submitted for them), each with the time zone they are most likely in, best first:
   * 1. their own device's zone, saved when they use the app (where they really are);
   * 2. their profile country (refined by their affiliation's city when that is the same country);
   * 3. their affiliation's city and country on this paper.
   * null when none is known (the caller uses the conference's zone).
   */
  async recipientZones(
    tx: Tx,
    submission: SubmissionRow,
  ): Promise<{ email: string; zone: string | null }[]> {
    const info = (await this.submissions.conferenceInfo(
      tx,
      submission.conferenceId,
    ))!;
    const ctx = await this.papers.context(tx, null, info, submission.id);
    const people = await this.paperEmails.authorUpdates(tx, ctx);
    const places = await this.submissions.placesByEmail(
      tx,
      people.map((p) => p.email),
    );
    return people.map(({ email }) => {
      const key = email.trim().toLowerCase();
      const account = places.get(key);
      if (account?.timeZone && isTimeZone(account.timeZone)) {
        return { email, zone: account.timeZone };
      }
      const author = ctx.authors.find(
        (a) => a.email?.trim().toLowerCase() === key,
      );
      const affiliation = zoneOfPlace(author?.country, author?.city);
      const profileCode = countryCode(account?.country);
      const zone =
        profileCode && profileCode !== countryCode(author?.country)
          ? zoneOfPlace(account?.country)
          : (affiliation ?? zoneOfPlace(account?.country));
      return { email, zone };
    });
  }

  /**
   * The reasons the conference added to an email in its Email Templates ("<email>__x_<id>"): id and name, in the order they were added
   * (the id starts from the time).
   */
  private async reasonsOf(tx: Tx, conferenceId: string, email: string) {
    const rows = await tx
      .select({
        key: conferenceEmailTemplates.key,
        label: conferenceEmailTemplates.label,
      })
      .from(conferenceEmailTemplates)
      .where(
        and(
          eq(conferenceEmailTemplates.conferenceId, conferenceId),
          like(conferenceEmailTemplates.key, `${email}\\_\\_x\\_%`),
        ),
      )
      .orderBy(asc(conferenceEmailTemplates.key));
    return rows
      .filter((r) => isCustomVersionKey(r.key))
      .map((r) => ({
        id: r.key.split('__')[1],
        label: r.label ?? 'New reason',
      }));
  }

  /**
   * The record without a reason that has been deleted since: the reason an earlier email went out in is kept in the record so the
   * reminders follow it, but a reminder must not fall back to the email's own words when that reason is gone (the fitting one is used).
   */
  private async withoutGoneReason(
    tx: Tx,
    conferenceId: string,
    record: ScreeningRecord,
    stage: ScreeningNotice['stage'],
  ): Promise<ScreeningRecord> {
    const family =
      stage === 'revision'
        ? 'screeningRevision'
        : stage === 'correction'
          ? 'screeningCorrection'
          : null;
    const saved =
      stage === 'revision'
        ? record.outcome?.emailVersion
        : record.correction?.emailVersion;
    if (!family || !saved || !CUSTOM_VERSION_ID.test(saved)) return record;
    const live = await this.reasonsOf(tx, conferenceId, family);
    if (live.some((r) => r.id === saved)) return record;
    return stage === 'revision'
      ? { ...record, outcome: { ...record.outcome, emailVersion: undefined } }
      : {
          ...record,
          correction: { ...record.correction, emailVersion: undefined },
        };
  }

  /** A reason the chair picked must still be on the conference's list (it can be deleted in Email Templates meanwhile). */
  private async requireReason(
    tx: Tx,
    conferenceId: string,
    email: string,
    choice: string | undefined,
  ) {
    if (!choice || !CUSTOM_VERSION_ID.test(choice)) return;
    const reasons = await this.reasonsOf(tx, conferenceId, email);
    if (!reasons.some((r) => r.id === choice)) {
      throw AppException.validation(
        'This reason was removed from Email Templates. Pick another one.',
      );
    }
  }

  /**
   * The email a screening notice would send to the corresponding author, rendered from the template as it is
   * now (the conference's copy wins), without sending anything. `deadline` (ISO day) stands in for the due
   * date the chair is choosing in the dialog and has not saved yet.
   */
  async preview(
    tx: Tx,
    submission: SubmissionRow,
    version: number,
    notice: Pick<
      ScreeningNotice,
      'stage' | 'kind' | 'version' | 'attachReport'
    >,
    by: AuthUser,
    deadline?: string,
  ) {
    const saved = (
      submission.screening as Record<string, ScreeningRecord | undefined>
    )[String(version)];
    if (!saved) {
      throw AppException.businessRule(
        'Save the screening decision before previewing the email.',
      );
    }
    // Each stage reads its own date: an Initial Check correction from `correction`, a Plagiarism Check from `outcome`.
    const dated: ScreeningRecord = !deadline
      ? saved
      : notice.stage === 'correction'
        ? { ...saved, correction: { ...saved.correction, deadline } }
        : { ...saved, outcome: { ...saved.outcome, deadline } };
    const record = await this.withoutGoneReason(
      tx,
      submission.conferenceId,
      dated,
      notice.stage,
    );
    const info = (await this.submissions.conferenceInfo(
      tx,
      submission.conferenceId,
    ))!;
    const ctx = await this.papers.context(tx, by, info, submission.id);
    const { plagiarism, correction } = await this.contextsFor(
      tx,
      submission,
      version,
      record,
      notice.stage,
    );
    const emails = await this.paperEmails.screening(tx, ctx, {
      record,
      stage: notice.stage,
      kind: notice.kind,
      coAuthors: false,
      ...(plagiarism ? { plagiarism } : {}),
      ...(correction ? { correction } : {}),
      ...(notice.version ? { version: notice.version } : {}),
      ...(notice.attachReport ? { attachReport: true } : {}),
    });
    if (notice.stage === 'clear') {
      return this.clearPreview(tx, submission, emails, notice.version);
    }
    const first = emails.find(
      (e): e is Extract<typeof e, { template: string }> => 'template' in e,
    );
    if (!first) {
      throw AppException.businessRule(
        'No author of this paper has an email address on file.',
      );
    }
    // The reasons are shared by the emails of a family (the first email and its reminders): the first one names them.
    const familyEmail = reasonFamilyOf(first.template)[0] ?? first.template;
    await this.requireReason(
      tx,
      submission.conferenceId,
      familyEmail,
      notice.version,
    );
    // The files that go with it (the paper, when the conference sends it): the dialog names them.
    const email = {
      ...(await this.emails.preview(tx, first)),
      attachments: (first.attachments ?? []).map((a) => a.fileName),
      // Whether the conference sends the paper with this email at all (its switch in Email Templates).
      attachPaper: emailAttachesPaper(
        (
          await tx
            .select({ settings: conferences.settings })
            .from(conferences)
            .where(eq(conferences.id, submission.conferenceId))
        )[0]?.settings,
        first.template,
      ),
    };
    const versions =
      first.version !== undefined
        ? TEMPLATE_VERSIONS[first.template]
        : undefined;
    if (!versions) {
      return email;
    }
    // The reasons this conference added to the email come after the fixed ones.
    const reasons = CUSTOM_VERSION_EMAILS.includes(first.template)
      ? await this.reasonsOf(tx, submission.conferenceId, familyEmail)
      : [];
    // The versions the chair can pick, the one shown, and the one that fits (and why).
    const shownId = email.templateKey.includes('__')
      ? email.templateKey.split('__')[1]
      : '';
    const fits = plagiarism
      ? plagiarismVersion(plagiarismFigures(record, plagiarism))
      : correctionVersion(correction!);
    return {
      ...email,
      versions: [
        ...versions.map((v) => ({
          id: v.choice,
          label: v.label,
          hint: v.hint,
        })),
        ...reasons.map((r) => ({
          id: r.id,
          label: r.label,
          hint: 'A reason you added in Email Templates.',
        })),
      ],
      version: choiceOf(first.template, shownId),
      suggestedVersion: choiceOf(first.template, fits),
      ...(plagiarism
        ? { figures: plagiarismFigures(record, plagiarism) }
        : { suggestionNote: correctionNote(correction!) }),
    };
  }

  /**
   * The preview of the optional "Plagiarism check passed" email. It has no fixed versions (no figures, no reasons to
   * tick): the chair can pick the standard wording or a wording the conference added in Email Templates.
   */
  private async clearPreview(
    tx: Tx,
    submission: SubmissionRow,
    emails: Awaited<ReturnType<SubmissionEmailsService['screening']>>,
    picked: string | undefined,
  ) {
    const first = emails.find(
      (e): e is Extract<typeof e, { template: string }> => 'template' in e,
    );
    if (!first) {
      throw AppException.businessRule(
        'No author of this paper has an email address on file.',
      );
    }
    await this.requireReason(
      tx,
      submission.conferenceId,
      'screeningPassed',
      picked,
    );
    const email = await this.emails.preview(tx, first);
    const reasons = await this.reasonsOf(
      tx,
      submission.conferenceId,
      'screeningPassed',
    );
    const shownId = email.templateKey.includes('__')
      ? email.templateKey.split('__')[1]
      : '';
    return {
      ...email,
      attachments: (first.attachments ?? []).map((a) => a.fileName),
      // Whether the conference sends the paper with this email (its switch in Email Templates; off by default).
      attachPaper: emailAttachesPaper(
        (
          await tx
            .select({ settings: conferences.settings })
            .from(conferences)
            .where(eq(conferences.id, submission.conferenceId))
        )[0]?.settings,
        'screeningPassed',
      ),
      versions: [
        {
          id: 'standard',
          label: 'Standard email',
          hint: 'The platform wording, or your own edit of it in Email Templates.',
        },
        ...reasons.map((r) => ({
          id: r.id,
          label: r.label,
          hint: 'A wording you added in Email Templates.',
        })),
      ],
      version: shownId || 'standard',
      suggestedVersion: 'standard',
    };
  }

  /**
   * What the email needs about the paper's check: for a Plagiarism Check revision the conference's limits
   * and place, for an Initial Check correction the check's values (saved, else found in the PDF) and what failed.
   */
  private async contextsFor(
    tx: Tx,
    submission: SubmissionRow,
    version: number,
    record: ScreeningRecord,
    stage: ScreeningNotice['stage'],
  ): Promise<{ plagiarism?: PlagiarismContext; correction?: CorrectionFacts }> {
    if (stage === 'reject' || stage === 'clear') return {};
    const config = screeningConfigOf(
      await this.submissions.conferenceSettings(tx, submission.conferenceId),
    );
    if (stage === 'revision') {
      return {
        plagiarism: {
          limits: config.criteria,
          place: await this.submissions.conferencePlace(
            tx,
            submission.conferenceId,
          ),
        },
      };
    }
    const auto = await this.submissions.versionAutoCheck(
      tx,
      submission.id,
      version,
    );
    return {
      correction: correctionFacts(
        record.check as Record<string, unknown> | undefined,
        auto && typeof auto === 'object' ? (auto as AutoCheck) : null,
        config,
      ),
    };
  }

  /** `by` is the chair, or null when AI mode sends it. */
  async send(
    tx: Tx,
    submission: SubmissionRow,
    version: number,
    notice: ScreeningNotice,
    by: AuthUser | null,
  ) {
    const saved = (
      submission.screening as Record<string, ScreeningRecord | undefined>
    )[String(version)];
    if (!saved) {
      throw AppException.businessRule(
        'Save the screening decision before emailing the authors.',
      );
    }
    const record = await this.withoutGoneReason(
      tx,
      submission.conferenceId,
      saved,
      notice.stage,
    );
    const info = (await this.submissions.conferenceInfo(
      tx,
      submission.conferenceId,
    ))!;
    const ctx = await this.papers.context(tx, by, info, submission.id);
    const pid = paperId(info.acronym, submission.paperNo);
    if (notice.bell !== false)
      await this.notifications.notify(
        tx,
        await this.submissions.linkedUserIds(tx, submission.id),
        {
          kind: 'screening',
          title:
            {
              main: '',
              reminder: 'Reminder: ',
              last: 'Last day: ',
              final: 'Last chance: ',
            }[notice.kind ?? 'main'] +
            {
              correction: `Correction needed: ${pid}`,
              revision: `Revision required: ${pid}`,
              reject: `Not accepted at screening: ${pid}`,
              clear: `Plagiarism check passed: ${pid}`,
            }[notice.stage],
          body:
            notice.stage === 'clear'
              ? 'Your paper moves on to peer review.'
              : screeningReasons(record, notice.stage).text.slice(0, 300),
          conferenceId: info.id,
          submissionId: submission.id,
          link: appPaths.authorPaper(info.slug, pid),
        },
      );
    if (notice.stage !== 'reject') {
      await this.requireReason(
        tx,
        submission.conferenceId,
        notice.stage === 'revision'
          ? 'screeningRevision'
          : notice.stage === 'clear'
            ? 'screeningPassed'
            : 'screeningCorrection',
        notice.version,
      );
    }
    const { plagiarism, correction } = await this.contextsFor(
      tx,
      submission,
      version,
      record,
      notice.stage,
    );
    return this.emails.enqueue(
      tx,
      'screening_notified',
      await this.paperEmails.screening(tx, ctx, {
        record,
        ...notice,
        ...(plagiarism ? { plagiarism } : {}),
        ...(correction ? { correction } : {}),
      }),
      { sentBy: by?.id ?? null },
    );
  }
}
