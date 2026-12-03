import { Injectable } from '@nestjs/common';
import { and, eq, gt, inArray, ne, sql } from 'drizzle-orm';
import type { Tx } from '../../../core/database/database.types.js';
import {
  conferences,
  emailLog,
  submissionFiles,
  submissions,
} from '../../../core/database/schema/index.js';
import { localClock, offsetClock } from '../../../core/time/time-zones.js';
import {
  dayOf,
  daysBetween,
  offsetMinutes,
} from '../../reviews/reminders/review-reminders.js';
import { ScreeningNoticeService } from '../screening-notice.service.js';
import { screeningConfigOf } from './screening-rules.js';
import {
  deadlineDay,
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
/** Nobody gets a reminder for the same paper twice within this many hours. */
const ONCE_PER_HOURS = 20;
/** The local time a reminder goes out (or the first run after it): 8:00 in the author's time zone. */
export const SEND_AT_MINUTES = 8 * 60;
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
 * the authors get are in the screening criteria).
 *
 * Each author gets it at 8:00 in their own time zone (ScreeningNoticeService.recipientZones: their
 * device's zone, else their country / affiliation, else the conference's), counting the days left
 * on their own calendar. The jobs run every hour, so it goes with the first run after 8:00. Safe to
 * run any number of times: an author who got a reminder for the paper in the last 20 hours (even one
 * only logged, in test mode) is not sent another; the bell rings once per reminder.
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
        .select({ id: emailLog.submissionId, to: emailLog.toEmail })
        .from(emailLog)
        .where(
          and(
            eq(emailLog.conferenceId, conf.id),
            inArray(emailLog.templateKey, REMINDER_TEMPLATES),
            gt(
              emailLog.createdAt,
              new Date(now.getTime() - ONCE_PER_HOURS * 3_600_000),
            ),
          ),
        );
      /** "paper|email" already reminded; papers whose bell already rang. */
      const already = new Set(
        earlier.map((e) => `${e.id}|${e.to.trim().toLowerCase()}`),
      );
      const belled = new Set(earlier.map((e) => e.id));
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
        const timeline = reminders[stage];
        const confToday = dayOf(now, offsetMin);
        const days = [
          ...(timeline.reminder1Enabled ? [timeline.reminder1Days] : []),
          ...(timeline.reminder2Enabled ? [timeline.reminder2Days] : []),
        ];
        for (const item of waiting) {
          // Anyone's calendar is within a day of the conference's: skip papers nowhere near a reminder.
          const dueDay = deadlineDay(item.deadline);
          if (!dueDay) continue;
          const left = daysBetween(confToday, dueDay);
          if (!days.some((d) => Math.abs(left - d) <= 1)) continue;

          for (const person of await this.notices.recipientZones(
            tx,
            item.paper,
          )) {
            const clock = person.zone
              ? localClock(now, person.zone)
              : offsetClock(now, offsetMin);
            if (clock.minutes < SEND_AT_MINUTES) continue;
            const [due] = planScreeningReminders({
              now,
              today: clock.day,
              timeline,
              items: [item],
            });
            if (!due) continue;
            remindersDue += 1;
            const key = `${item.submissionId}|${person.email.trim().toLowerCase()}`;
            if (already.has(key)) continue;
            const sent = await this.notices.send(
              tx,
              item.paper,
              item.version,
              {
                stage: stage === 'initialCheck' ? 'correction' : 'revision',
                kind: due.kind,
                coAuthors: false,
                only: [person.email],
                bell: !belled.has(item.submissionId),
              },
              null,
            );
            queued += sent.queued;
            already.add(key);
            belled.add(item.submissionId);
          }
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
