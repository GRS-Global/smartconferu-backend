import {
  daysBetween,
  dayOf,
} from '../../reviews/reminders/review-reminders.js';

/**
 * The automatic reminders to authors who were asked to send a corrected version (Initial Check) or a
 * revised one (Plagiarism Check). Like the review reminders: reminder 1 comes `reminder1Days` days
 * before the deadline the chair gave, reminder 2 `reminder2Days` days before it (0 = the last day).
 * "Today" is the author's own day (their time zone), and the email goes at 8:00 their time. Reminder 1 uses the "reminder" email, reminder 2 the "last
 * chance" one (the same two emails the chair can send by hand).
 */
export interface ScreeningReminderTimeline {
  reminder1Enabled: boolean;
  reminder1Days: number;
  reminder2Enabled: boolean;
  reminder2Days: number;
}

export type ScreeningStageKey = 'initialCheck' | 'plagiarism';
export const SCREENING_STAGES: readonly ScreeningStageKey[] = [
  'initialCheck',
  'plagiarism',
];

export const SCREENING_REMINDER_DEFAULTS: ScreeningReminderTimeline = {
  reminder1Enabled: true,
  reminder1Days: 3,
  reminder2Enabled: true,
  reminder2Days: 0,
};

/** The conference's saved reminders (`settings.screeningReminders`) over the defaults, for both stages. */
export function screeningRemindersOf(
  saved: unknown,
): Record<ScreeningStageKey, ScreeningReminderTimeline> {
  const root =
    typeof saved === 'object' && saved !== null
      ? (saved as Record<string, unknown>)
      : {};
  const one = (stage: ScreeningStageKey): ScreeningReminderTimeline => {
    const s =
      typeof root[stage] === 'object' && root[stage] !== null
        ? (root[stage] as Record<string, unknown>)
        : {};
    const days = (key: 'reminder1Days' | 'reminder2Days') => {
      const v = s[key];
      const n =
        typeof v === 'number' || (typeof v === 'string' && v.trim() !== '')
          ? Number(v)
          : NaN;
      return Number.isInteger(n) && n >= 0 && n <= 90
        ? n
        : SCREENING_REMINDER_DEFAULTS[key];
    };
    const flag = (key: 'reminder1Enabled' | 'reminder2Enabled') =>
      typeof s[key] === 'boolean' ? s[key] : SCREENING_REMINDER_DEFAULTS[key];
    return {
      reminder1Enabled: flag('reminder1Enabled'),
      reminder1Days: days('reminder1Days'),
      reminder2Enabled: flag('reminder2Enabled'),
      reminder2Days: days('reminder2Days'),
    };
  };
  return { initialCheck: one('initialCheck'), plagiarism: one('plagiarism') };
}

/**
 * The calendar day (yyyy-mm-dd) of a deadline the chair saved: "2026-12-05" or a label such as
 * "Dec 5, 2026". "" when there is none or it can't be read.
 */
const MONTHS = [
  'jan',
  'feb',
  'mar',
  'apr',
  'may',
  'jun',
  'jul',
  'aug',
  'sep',
  'oct',
  'nov',
  'dec',
];

export function deadlineDay(raw: unknown): string {
  if (typeof raw !== 'string' || raw.trim() === '') return '';
  if (/^\d{4}-\d{2}-\d{2}/.test(raw)) return raw.slice(0, 10);
  // "Dec 5, 2026": that calendar day, never read through the server's time zone (midnight in Asia is still yesterday in UTC).
  const label = /^([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})$/.exec(raw.trim());
  if (label) {
    const month = MONTHS.indexOf(label[1].slice(0, 3).toLowerCase());
    if (month >= 0) {
      return new Date(Date.UTC(Number(label[3]), month, Number(label[2])))
        .toISOString()
        .slice(0, 10);
    }
  }
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString().slice(0, 10);
}

export interface WaitingAuthor {
  submissionId: string;
  deadline: unknown;
}

export interface PlannedScreeningReminder {
  submissionId: string;
  dueDay: string;
  daysLeft: number;
  kind: 'reminder' | 'last';
}

/**
 * The reminders due today for papers still waiting for the author's new version. `today`: the
 * author's own calendar day (else the day `offsetMin` ahead of UTC, the conference's).
 */
export function planScreeningReminders({
  now,
  offsetMin = 0,
  today: day,
  timeline,
  items,
}: {
  now: Date;
  offsetMin?: number;
  today?: string;
  timeline: ScreeningReminderTimeline;
  items: readonly WaitingAuthor[];
}): PlannedScreeningReminder[] {
  const today = day ?? dayOf(now, offsetMin);
  const plan: PlannedScreeningReminder[] = [];
  for (const item of items) {
    const dueDay = deadlineDay(item.deadline);
    if (!dueDay) continue;
    const daysLeft = daysBetween(today, dueDay);
    const r1 = timeline.reminder1Enabled && daysLeft === timeline.reminder1Days;
    const r2 = timeline.reminder2Enabled && daysLeft === timeline.reminder2Days;
    if (r1 || r2) {
      plan.push({
        submissionId: item.submissionId,
        dueDay,
        daysLeft,
        kind: r2 ? 'last' : 'reminder',
      });
    }
  }
  return plan;
}
