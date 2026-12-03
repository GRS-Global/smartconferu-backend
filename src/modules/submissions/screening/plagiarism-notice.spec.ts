import {
  longDeadline,
  plagiarismIssues,
  plagiarismWording,
} from './plagiarism-notice.js';

const limits = { similarityLimit: 20, aiLimit: 20 };

describe('Plagiarism Check revision wording', () => {
  it('finds which figure is over its limit (a figure that is not known never counts)', () => {
    expect(plagiarismIssues({ ...limits, similarity: 21, ai: 5 })).toEqual([
      'similarity',
    ]);
    expect(plagiarismIssues({ ...limits, similarity: 20, ai: 21 })).toEqual([
      'ai',
    ]);
    expect(plagiarismIssues({ ...limits, similarity: 60, ai: 69 })).toEqual([
      'similarity',
      'ai',
    ]);
    expect(plagiarismIssues({ ...limits, similarity: null, ai: null })).toEqual(
      [],
    );
  });

  it('one email for similarity, one for AI, one carrying both', () => {
    expect(plagiarismWording({ ...limits, similarity: 40, ai: 5 }).kind).toBe(
      'Similarity',
    );
    expect(plagiarismWording({ ...limits, similarity: 5, ai: 69 }).kind).toBe(
      'AI',
    );
    const both = plagiarismWording({ ...limits, similarity: 40, ai: 69 });
    expect(both.kind).toBe('Similarity & AI');
    expect(both.findingsHtml).toContain('approximately 40%');
    expect(both.findingsHtml).toContain('69% AI-paraphrased content');
  });

  it('claims no number when nothing is over its limit', () => {
    const none = plagiarismWording({ ...limits, similarity: 10, ai: 5 });
    expect(none.kind).toBe('Plagiarism');
    expect(none.findingsHtml).not.toMatch(/\d+%/);
  });

  it('writes the deadline to the end of the day in the conference zone', () => {
    expect(longDeadline('2027-02-10', 'London | GMT +00:00')).toBe(
      '10 February 2027, 11:59:59 PM London time',
    );
    expect(longDeadline('2027-02-10', null)).toBe(
      '10 February 2027, 11:59:59 PM',
    );
    expect(longDeadline('', 'London')).toBe('');
  });
});

import { deadlineDay } from './screening-reminders.js';

describe('deadlineDay', () => {
  it('reads a label as that calendar day, whatever the server time zone', () => {
    expect(deadlineDay('Dec 13, 2026')).toBe('2026-12-13');
    expect(deadlineDay('March 1, 2027')).toBe('2027-03-01');
    expect(deadlineDay('2027-02-10')).toBe('2027-02-10');
    expect(deadlineDay('')).toBe('');
  });
});
