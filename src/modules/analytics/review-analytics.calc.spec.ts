import { buildReviewAnalytics } from './review-analytics.calc.js';

const d = (s: string) => new Date(`${s}T00:00:00Z`);
const papers = [
  { id: 'p1', paperNo: 1, title: 'One', outcome: 'accept' },
  { id: 'p2', paperNo: 2, title: 'Two', outcome: 'no_decision' },
  { id: 'p3', paperNo: 3, title: 'Three', outcome: 'no_decision' },
];
const asg = (
  submissionId: string,
  reviewerId: string,
  status: 'assigned' | 'accepted' | 'declined' | 'submitted',
  dueAt: string | null = '2026-12-01',
  declineReason: string | null = null,
) => ({
  submissionId,
  reviewerId,
  status,
  assignedAt: d('2026-11-01'),
  dueAt: dueAt ? d(dueAt) : null,
  respondedAt: null,
  declineReason,
});
const rev = (
  submissionId: string,
  reviewerId: string,
  recommendation: string,
  score: number,
  submittedAt: string,
  words = 80,
) => ({
  submissionId,
  reviewerId,
  score,
  confidence: 'high',
  recommendation,
  commentWords: words,
  submittedAt: d(submittedAt),
  assignedAt: d('2026-11-01'),
});

describe('buildReviewAnalytics', () => {
  const now = d('2026-12-05');
  const out = buildReviewAnalytics(
    papers,
    [
      asg('p1', 'a', 'submitted'),
      asg('p1', 'b', 'submitted'),
      asg('p2', 'a', 'accepted'),
      asg('p2', 'c', 'declined', '2026-12-01', 'Busy'),
      asg('gone', 'a', 'submitted'),
    ],
    [
      rev('p1', 'a', 'accept', 5, '2026-11-11'),
      rev('p1', 'b', 'reject', 2, '2026-11-21', 10),
    ],
    new Map([['a', 'Ann']]),
    now,
  );

  it('counts the summary, ignoring papers that are not in the list', () => {
    expect(out.summary).toMatchObject({
      assignments: 4,
      submitted: 2,
      pending: 1,
      overdue: 1,
      declined: 1,
      papers: 3,
      papersWithoutReviewer: 1,
      fullyReviewedPapers: 1,
    });
    expect(out.summary.completionRate).toBeCloseTo(66.7, 1);
    expect(out.summary.avgTurnaroundDays).toBe(15);
    expect(out.summary.acceptanceRate).toBe(75);
  });
  it('buckets reviews per paper and loads per reviewer', () => {
    expect(out.reviewsPerPaper.map((b) => b.papers)).toEqual([2, 0, 1, 0]);
    expect(out.reviewers[0]).toMatchObject({
      name: 'Ann',
      assigned: 2,
      completed: 1,
      pending: 1,
      overdue: 1,
    });
    expect(out.workload.map((w) => w.reviewers)).toEqual([1, 1, 0, 0, 0]);
  });
  it('shows a split paper and short reviews', () => {
    expect(out.agreement).toMatchObject({
      comparable: 1,
      unanimous: 0,
      split: 1,
    });
    expect(out.agreement.mostSplit[0]).toMatchObject({
      paperNo: 1,
      accept: 1,
      reject: 1,
      minScore: 2,
      maxScore: 5,
    });
    expect(out.comments.shortReviews).toBe(1);
    expect(out.declineReasons).toEqual([{ reason: 'Busy', count: 1 }]);
    expect(out.progressOverTime?.at(-1)?.reviews).toBe(2);
  });

  it('counts extension requests and compares reviewers with the final decision', () => {
    const two = [
      { id: 'a', paperNo: 1, title: 'A', outcome: 'accept' },
      { id: 'b', paperNo: 2, title: 'B', outcome: 'reject' },
      { id: 'c', paperNo: 3, title: 'C', outcome: 'no_decision' },
    ];
    const reviews = [
      rev('a', 'x', 'accept', 5, '2026-11-11'),
      rev('a', 'y', 'accept', 4, '2026-11-12'),
      rev('b', 'x', 'accept', 4, '2026-11-11'),
      rev('b', 'y', 'reject', 1, '2026-11-12'),
      rev('c', 'x', 'revise', 3, '2026-11-11'),
    ];
    const out = buildReviewAnalytics(
      two,
      [
        asg('a', 'x', 'submitted'),
        asg('a', 'y', 'submitted'),
        asg('b', 'x', 'submitted'),
        asg('b', 'y', 'submitted'),
        asg('c', 'x', 'submitted'),
      ],
      reviews,
      new Map(),
      now,
      [
        { submissionId: 'a', status: 'approved', daysAsked: 6 },
        { submissionId: 'b', status: 'declined', daysAsked: 2 },
        { submissionId: 'c', status: 'pending', daysAsked: 4 },
      ],
      2,
    );
    expect(out.extensions).toMatchObject({
      total: 3,
      pending: 1,
      approved: 1,
      declined: 1,
      approvedPct: 50,
      avgDaysAsked: 4,
      reviewersAsking: 2,
    });
    expect(out.decisionMatch).toMatchObject({
      decided: 2,
      matched: 1,
      matchedPct: 50,
      awaitingDecision: 1,
    });
    expect(
      out.decisionMatch.rows.find((r) => r.consensus === 'accept'),
    ).toMatchObject({ accepted: 1, total: 1 });
    expect(
      out.decisionMatch.rows.find((r) => r.consensus === 'mixed'),
    ).toMatchObject({ rejected: 1, total: 1 });
  });

  it('handles no data', () => {
    const e = buildReviewAnalytics([], [], [], new Map(), now);
    expect(e.summary.completionRate).toBe(0);
    expect(e.progressOverTime).toBeNull();
    expect(e.agreement.unanimousPct).toBeNull();
  });
});
