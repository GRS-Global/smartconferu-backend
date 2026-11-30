import { Injectable } from '@nestjs/common';
import { and, eq, gt, inArray, ne, sql } from 'drizzle-orm';
import type { Tx } from '../../../core/database/database.types.js';
import {
  conferences,
  emailLog,
  submissionFiles,
  submissions,
} from '../../../core/database/schema/index.js';
import { offsetMinutes } from '../../reviews/reminders/review-reminders.js';
import { ScreeningNoticeService } from '../screening-notice.service.js';
import { screeningConfigOf } from './screening-rules.js';
import {
  planScreeningReminders,
  SCREENING_STAGES,
  screeningRemindersOf,
  type ScreeningStageKey,
} from './screening-reminders.js';

/** What the reminders read of a version's screening record (the chair's saved decision and the date the author was emailed). */
interface WaitingRecord {
  check?: { decision?: string; emailedAt?: unknown };
  correction?: { deadline?: string; emailedAt?: unknown };
  outcome?: { kind?: string; deadline?: string; emailedAt?: unknown };
}

/** The two reminder emails (the ones a chair can also send by hand), for both stages. */
const REMINDER_TEMPLATES = [
  'screeningCorrectionReminder',
  'screeningCorrectionLastChance',
  'screeningRevisionReminder',
  'screeningRevisionLastChance',
];
/** Nobody gets the same reminder for the same paper twice within this many hours. */
const ONCE_PER_HOURS = 20;
/** Papers still being screened: nothing is sent once a paper has gone on, been decided or withdrawn. */
const SCREENING_OUTCOMES = ['no_decision', 'upload_pending'] as const;

export interface ScreeningReminderRun {
  conferences: number;
  remindersDue: number;
  queued: number;
}

/**
 * Sends the screening reminders due today: to the authors of a paper whose Initial Check (a corrected
 * version) or Plagiarism Check (a revised version) was emailed with a deadline and who have not
 * uploaded a newer version since. Settings: Initial Check / Plagiarism pages, "reminders" (the days
 * the authors get are in the screening criteria). Safe to run every hour: a reminder already queued
 * or sent in the last 20 hours is not sent again.
 */
@Injectable()
export class ScreeningRemindersService {
  constructor(private readonly notices: ScreeningNoticeService) {}

  async run(tx: Tx, now: Date = new Date()): Promise<ScreeningReminderRun> {
    const active = await tx
      .select({
        id: conferences.id,
        details: conferences.details,
        settings: conferences.settings,
      })
      .from(conferences)
      .where(eq(conferences.status, 'active'));
    let remindersDue = 0;
    let queued = 0;

    for (const conf of active) {
      const config = screeningConfigOf(conf.settings);
      const reminders = screeningRemindersOf(
        (conf.settings as Record<string, unknown>).screeningReminders,
      );
      const stages = SCREENING_STAGES.filter(
        (stage) =>
          config.settings[stage] &&
          (reminders[stage].reminder1Enabled ||
            reminders[stage].reminder2Enabled),
      );
      if (stages.length === 0) continue;

      const papers = await tx
        .select()
        .from(submissions)
        .where(
          and(
            eq(submissions.conferenceId, conf.id),
            eq(submissions.status, 'submitted'),
            inArray(submissions.outcome, [...SCREENING_OUTCOMES]),
          ),
        );
      if (papers.length === 0) continue;
      const versions = new Map(
        (
          await tx
            .select({
              id: submissionFiles.submissionId,
              count: sql<number>`count(*)::int`,
            })
            .from(submissionFiles)
            .where(
              and(
                inArray(
                  submissionFiles.submissionId,
                  papers.map((p) => p.id),
                ),
                ne(submissionFiles.kind, 'supplementary'),
              ),
            )
            .groupBy(submissionFiles.submissionId)
        ).map((r) => [r.id, r.count]),
      );
      const earlier = await tx
        .select({ id: emailLog.submissionId })
        .from(emailLog)
        .where(
          and(
            eq(emailLog.conferenceId, conf.id),
            inArray(emailLog.templateKey, REMINDER_TEMPLATES),
            inArray(emailLog.status, ['queued', 'sending', 'sent']),
            gt(
              emailLog.createdAt,
              new Date(now.getTime() - ONCE_PER_HOURS * 3_600_000),
            ),
          ),
        );
      const already = new Set(earlier.map((e) => e.id));
      const offsetMin = offsetMinutes(
        (conf.details as Record<string, unknown>).timezone,
      );

      for (const stage of stages) {
        const waiting = papers.flatMap((paper) => {
          const version = versions.get(paper.id) ?? 0;
          const record = (
            paper.screening as Record<string, WaitingRecord | undefined>
          )[String(version)];
          const deadline = waitingDeadline(stage, record);
          return deadline === null
            ? []
            : [{ paper, version, submissionId: paper.id, deadline }];
        });
        const plan = planScreeningReminders({
          now,
          offsetMin,
          timeline: reminders[stage],
          items: waiting,
        });
        remindersDue += plan.length;
        for (const due of plan) {
          if (already.has(due.submissionId)) continue;
          const item = waiting.find(
            (w) => w.submissionId === due.submissionId,
          )!;
          const sent = await this.notices.send(
            tx,
            item.paper,
            item.version,
            {
              stage: stage === 'initialCheck' ? 'correction' : 'revision',
              kind: due.kind,
              coAuthors: false,
            },
            null,
          );
          queued += sent.queued;
          already.add(due.submissionId);
        }
      }
    }
    return { conferences: active.length, remindersDue, queued };
  }
}

/**
 * The deadline an author is working to, when this version is waiting for their new file: the check
 * (or the plagiarism outcome) asked for a correction / revision, the author was emailed, and a date
 * was given. null when the paper isn't waiting for the author.
 */
function waitingDeadline(
  stage: ScreeningStageKey,
  record: WaitingRecord | undefined,
): string | null {
  if (!record) return null;
  if (stage === 'initialCheck') {
    const told = record.correction?.emailedAt || record.check?.emailedAt;
    return record.check?.decision === 'revision' &&
      told &&
      record.correction?.deadline
      ? record.correction.deadline
      : null;
  }
  return record.outcome?.kind === 'revision' &&
    record.outcome.emailedAt &&
    record.outcome.deadline
    ? record.outcome.deadline
    : null;
}
