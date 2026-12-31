import { describe, expect, it } from 'vitest';
import {
  reviewRowsPass,
  sentSummary,
  type ReviewRowOut,
} from './chair-review-rows.js';

const row = (
  paper: string,
  reviewer: string,
  sent: string | null,
): ReviewRowOut => ({
  key: `${paper}-${reviewer}`,
  paperId: `P-${paper}`,
  paperDbId: paper,
  title: 'Title',
  decision: null,
  reviewer,
  reviewerEmail: null,
  reviewerFirstName: null,
  reviewerLastName: null,
  state: sent ? 'done' : 'active',
  review: sent
    ? {
        submittedAt: `${sent}T10:00:00.000Z`,
        score: 4,
        confidence: null,
        commentsToAuthor: null,
        answers: {},
      }
    : null,
});

describe('review rows by the day the review was sent', () => {
  const rows = [
    row('1', 'Ann', '2026-12-01'),
    row('1', 'Bob', '2026-12-10'),
    row('2', 'Ann', '2026-12-10'),
    row('3', 'Cy', null),
  ];

  it('keeps only reviews sent inside the range, both ends included', () => {
    const f = { from: '2026-12-10', to: '2026-12-10' };
    expect(rows.filter((r) => reviewRowsPass(r, f)).map((r) => r.key)).toEqual([
      '1-Bob',
      '2-Ann',
    ]);
  });

  it('works with only one end', () => {
    expect(
      rows.filter((r) => reviewRowsPass(r, { from: '2026-12-05' })).length,
    ).toBe(2);
    expect(
      rows.filter((r) => reviewRowsPass(r, { to: '2026-12-05' })).length,
    ).toBe(1);
  });

  it('never matches a review that was not sent, and ignores dates when none are given', () => {
    expect(reviewRowsPass(rows[3], { from: '2026-01-01' })).toBe(false);
    expect(reviewRowsPass(rows[3], {})).toBe(true);
  });

  it('counts the reviews, reviewers and papers of the range', () => {
    expect(sentSummary(rows, '2026-12-01', '2026-12-31')).toEqual({
      reviews: 3,
      reviewers: 2,
      papers: 2,
    });
    expect(sentSummary(rows, '2027-01-01')).toEqual({
      reviews: 0,
      reviewers: 0,
      papers: 0,
    });
  });
});
