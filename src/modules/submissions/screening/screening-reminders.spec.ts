import {
  deadlineDay,
  planScreeningReminders,
  SCREENING_REMINDER_DEFAULTS,
  screeningRemindersOf,
} from './screening-reminders.js';

describe('screening reminders', () => {
  it('fills the saved reminders over the defaults, per stage, and ignores nonsense', () => {
    const r = screeningRemindersOf({
      initialCheck: { reminder1Days: 5, reminder2Enabled: false },
      plagiarism: { reminder1Days: 'x', reminder1Enabled: 'yes' },
    });
    expect(r.initialCheck).toEqual({
      ...SCREENING_REMINDER_DEFAULTS,
      reminder1Days: 5,
      reminder2Enabled: false,
    });
    expect(r.plagiarism).toEqual(SCREENING_REMINDER_DEFAULTS);
    expect(screeningRemindersOf(null).initialCheck).toEqual(
      SCREENING_REMINDER_DEFAULTS,
    );
  });

  it('reads the day of a saved deadline, as a date or a label', () => {
    expect(deadlineDay('2026-12-05')).toBe('2026-12-05');
    expect(deadlineDay('2026-12-05T23:59:59Z')).toBe('2026-12-05');
    expect(deadlineDay('Dec 5, 2026')).toMatch(/^2026-12-0[45]$/);
    expect(deadlineDay('')).toBe('');
    expect(deadlineDay('soon')).toBe('');
    expect(deadlineDay(undefined)).toBe('');
  });

  it('plans reminder 1 on its day and reminder 2 on the last day', () => {
    const now = new Date('2026-12-02T09:00:00Z');
    const plan = (deadline: string, over = {}) =>
      planScreeningReminders({
        now,
        offsetMin: 0,
        timeline: { ...SCREENING_REMINDER_DEFAULTS, ...over },
        items: [{ submissionId: 's1', deadline }],
      });
    expect(plan('2026-12-05')).toMatchObject([
      { daysLeft: 3, kind: 'reminder' },
    ]);
    expect(plan('2026-12-02')).toMatchObject([{ daysLeft: 0, kind: 'last' }]);
    expect(plan('2026-12-04')).toEqual([]);
    expect(plan('2026-12-05', { reminder1Enabled: false })).toEqual([]);
    expect(plan('2026-12-02', { reminder2Enabled: false })).toEqual([]);
    expect(plan('')).toEqual([]);
  });
});
