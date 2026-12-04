import { Injectable } from '@nestjs/common';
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
  stage: 'correction' | 'revision' | 'reject';
  /** main: the first email; reminder: Reminder 1; last: Reminder 2 (the last day); final: the chair's Last chance after the deadline. */
  kind: 'main' | 'reminder' | 'last' | 'final';
  coAuthors: boolean;
  /** Only these authors (emails): a reminder sent at each one's own morning. */
  only?: readonly string[];
  /** The bell for the paper's linked accounts (default true; once per reminder, not per author). */
  bell?: boolean;
  /** Report files (names) the chair took off this email; they stay on the version. */
  skipFiles?: readonly string[];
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
   * The email a screening notice would send to the corresponding author, rendered from the template as it is
   * now (the conference's copy wins), without sending anything. `deadline` (ISO day) stands in for the due
   * date the chair is choosing in the dialog and has not saved yet.
   */
  async preview(
    tx: Tx,
    submission: SubmissionRow,
    version: number,
    notice: Pick<ScreeningNotice, 'stage' | 'kind' | 'version'>,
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
    const record: ScreeningRecord = deadline
      ? { ...saved, outcome: { ...saved.outcome, deadline } }
      : saved;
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
    });
    const first = emails.find(
      (e): e is Extract<typeof e, { template: string }> => 'template' in e,
    );
    if (!first) {
      throw AppException.businessRule(
        'No author of this paper has an email address on file.',
      );
    }
    const email = await this.emails.preview(tx, first);
    const versions =
      first.version !== undefined
        ? TEMPLATE_VERSIONS[first.template]
        : undefined;
    if (!versions) {
      return email;
    }
    // The versions the chair can pick, the one shown, and the one that fits (and why).
    const shownId = email.templateKey.includes('__')
      ? email.templateKey.split('__')[1]
      : '';
    const fits = plagiarism
      ? plagiarismVersion(plagiarismFigures(record, plagiarism))
      : correctionVersion(correction!);
    return {
      ...email,
      versions: versions.map((v) => ({
        id: v.choice,
        label: v.label,
        hint: v.hint,
      })),
      version: choiceOf(first.template, shownId),
      suggestedVersion: choiceOf(first.template, fits),
      ...(plagiarism
        ? { figures: plagiarismFigures(record, plagiarism) }
        : { suggestionNote: correctionNote(correction!) }),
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
    if (stage === 'reject') return {};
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
    const record = (
      submission.screening as Record<string, ScreeningRecord | undefined>
    )[String(version)];
    if (!record) {
      throw AppException.businessRule(
        'Save the screening decision before emailing the authors.',
      );
    }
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
            }[notice.stage],
          body: screeningReasons(record, notice.stage).text.slice(0, 300),
          conferenceId: info.id,
          submissionId: submission.id,
          link: appPaths.authorPaper(info.slug, pid),
        },
      );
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
