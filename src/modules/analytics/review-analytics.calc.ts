import type {
  DisagreementRow,
  ExtensionInput,
  ReviewAnalytics,
  ReviewAssignmentInput,
  ReviewInput,
  ReviewPaperInput,
} from './review-analytics.types.js';

const DAY = 86_400_000;
const SHORT_REVIEW_WORDS = 50;
const RECS = ['accept', 'revise', 'reject'] as const;
const round1 = (n: number) => Math.round(n * 10) / 10;
const pct = (n: number, total: number) =>
  total ? round1((n / total) * 100) : 0;
const avg = (xs: number[]) =>
  xs.length ? round1(xs.reduce((a, b) => a + b, 0) / xs.length) : null;
const days = (from: Date, to: Date) =>
  Math.max(0, (to.getTime() - from.getTime()) / DAY);
const day = (d: Date) => d.toISOString().slice(0, 10);

/**
 * The Review tab's numbers from the conference's live review assignments and submitted reviews. Pure: `now` is passed in
 * so "overdue" is testable. A paper counts once it was really submitted (the caller leaves out drafts and withdrawn papers).
 */
export function buildReviewAnalytics(
  papers: ReviewPaperInput[],
  assignments: ReviewAssignmentInput[],
  reviews: ReviewInput[],
  names: Map<string, string>,
  now: Date,
  extensions: ExtensionInput[] = [],
  extensionAskers = 0,
): ReviewAnalytics {
  const paperIds = new Set(papers.map((p) => p.id));
  const active = assignments.filter((a) => paperIds.has(a.submissionId));
  const done = reviews.filter((r) => paperIds.has(r.submissionId));
  const isPending = (a: ReviewAssignmentInput) =>
    a.status === 'assigned' || a.status === 'accepted';
  const isOverdue = (a: ReviewAssignmentInput) =>
    isPending(a) && a.dueAt !== null && a.dueAt < now;

  const count = (s: ReviewAssignmentInput['status']) =>
    active.filter((a) => a.status === s).length;
  const submitted = count('submitted');
  const declined = count('declined');
  const accepted = count('accepted');
  const invited = count('assigned');
  const turnaround = done.map((r) => days(r.assignedAt, r.submittedAt));

  const withReviewer = new Set(active.map((a) => a.submissionId));
  const bySubmission = new Map<string, ReviewAssignmentInput[]>();
  for (const a of active) {
    if (a.status === 'declined') continue;
    const list = bySubmission.get(a.submissionId) ?? [];
    list.push(a);
    bySubmission.set(a.submissionId, list);
  }
  let fully = 0;
  for (const list of bySubmission.values())
    if (list.length && list.every((a) => a.status === 'submitted')) fully += 1;

  const answered = accepted + submitted + declined;
  const summary = {
    assignments: active.length,
    submitted,
    pending: invited + accepted,
    overdue: active.filter(isOverdue).length,
    declined,
    completionRate: pct(submitted, active.length - declined),
    avgTurnaroundDays: avg(turnaround),
    acceptanceRate: answered ? pct(accepted + submitted, answered) : null,
    papers: papers.length,
    papersWithoutReviewer: papers.filter((p) => !withReviewer.has(p.id)).length,
    fullyReviewedPapers: fully,
  };

  const statusBreakdown = [
    { status: 'assigned', label: 'Invited', count: invited },
    { status: 'accepted', label: 'Accepted', count: accepted },
    { status: 'declined', label: 'Declined', count: declined },
    { status: 'submitted', label: 'Submitted', count: submitted },
  ];

  const perPaper = new Map<string, number>();
  for (const r of done)
    perPaper.set(r.submissionId, (perPaper.get(r.submissionId) ?? 0) + 1);
  const buckets = [0, 0, 0, 0];
  for (const p of papers) buckets[Math.min(3, perPaper.get(p.id) ?? 0)] += 1;
  const reviewsPerPaper = ['0', '1', '2', '3+'].map((bucket, i) => ({
    bucket,
    papers: buckets[i],
  }));

  const perDay = new Map<string, number>();
  for (const r of done)
    perDay.set(day(r.submittedAt), (perDay.get(day(r.submittedAt)) ?? 0) + 1);
  const dayKeys = [...perDay.keys()].sort();
  let running = 0;
  const progressOverTime =
    dayKeys.length >= 2
      ? dayKeys.map((date) => ({
          date,
          reviews: (running += perDay.get(date) ?? 0),
        }))
      : null;
  const dues = active.map((a) => a.dueAt).filter((d): d is Date => d !== null);
  const deadline = dues.length
    ? day(new Date(Math.max(...dues.map((d) => d.getTime()))))
    : null;

  const reviewerIds = [...new Set(active.map((a) => a.reviewerId))];
  const reviewers = reviewerIds
    .map((id) => {
      const own = active.filter((a) => a.reviewerId === id);
      const ownReviews = done.filter((r) => r.reviewerId === id);
      const assigned = own.filter((a) => a.status !== 'declined').length;
      return {
        reviewerId: id,
        name: names.get(id) || 'Reviewer',
        assigned,
        completed: own.filter((a) => a.status === 'submitted').length,
        pending: own.filter(isPending).length,
        overdue: own.filter(isOverdue).length,
        declined: own.filter((a) => a.status === 'declined').length,
        avgTurnaroundDays: avg(
          ownReviews.map((r) => days(r.assignedAt, r.submittedAt)),
        ),
        avgCommentWords: avg(ownReviews.map((r) => r.commentWords)),
      };
    })
    .sort(
      (a, b) =>
        b.assigned - a.assigned ||
        b.overdue - a.overdue ||
        a.name.localeCompare(b.name),
    );

  const load = [0, 0, 0, 0, 0];
  for (const r of reviewers)
    if (r.assigned > 0) load[Math.min(4, r.assigned - 1)] += 1;
  const workload = ['1', '2', '3', '4', '5+'].map((bucket, i) => ({
    bucket,
    reviewers: load[i],
  }));

  const tally = (key: (r: ReviewInput) => string | null, order: string[]) =>
    order.map((k) => ({ k, count: done.filter((r) => key(r) === k).length }));
  const recommendations = tally(
    (r) => r.recommendation,
    ['accept', 'revise', 'reject'],
  ).map((x) => ({
    recommendation: x.k,
    label: x.k === 'accept' ? 'Accept' : x.k === 'revise' ? 'Revise' : 'Reject',
    count: x.count,
  }));
  const confidence = tally((r) => r.confidence, ['high', 'medium', 'low']).map(
    (x) => ({
      confidence: x.k,
      label: x.k[0].toUpperCase() + x.k.slice(1),
      count: x.count,
    }),
  );
  const scored = done.filter(
    (r): r is ReviewInput & { score: number } => r.score !== null,
  );
  const scores = [1, 2, 3, 4, 5].map((score) => ({
    score,
    count: scored.filter((r) => r.score === score).length,
  }));

  const byPaper = new Map<string, ReviewInput[]>();
  for (const r of done)
    byPaper.set(r.submissionId, [...(byPaper.get(r.submissionId) ?? []), r]);
  const rows: Array<DisagreementRow & { spread: number }> = [];
  let unanimous = 0;
  let comparable = 0;
  for (const p of papers) {
    const list = (byPaper.get(p.id) ?? []).filter((r) => r.recommendation);
    if (list.length < 2) continue;
    comparable += 1;
    const n = (k: string) => list.filter((r) => r.recommendation === k).length;
    const kinds = new Set(list.map((r) => r.recommendation));
    if (kinds.size === 1) {
      unanimous += 1;
      continue;
    }
    const sc = list.map((r) => r.score).filter((s): s is number => s !== null);
    const min = sc.length ? Math.min(...sc) : null;
    const max = sc.length ? Math.max(...sc) : null;
    rows.push({
      paperNo: p.paperNo,
      title: p.title,
      reviews: list.length,
      accept: n('accept'),
      revise: n('revise'),
      reject: n('reject'),
      minScore: min,
      maxScore: max,
      spread: min !== null && max !== null ? max - min : 0,
    });
  }
  rows.sort(
    (a, b) =>
      b.spread - a.spread || b.reviews - a.reviews || a.paperNo - b.paperNo,
  );
  const mostSplit = rows.slice(0, 10).map((r) => {
    const { spread: _spread, ...row } = r;
    return row;
  });

  const declineTally = new Map<string, number>();
  for (const a of active) {
    if (a.status !== 'declined') continue;
    const reason = a.declineReason?.trim() || 'No reason given';
    declineTally.set(reason, (declineTally.get(reason) ?? 0) + 1);
  }

  const ext = extensions.filter((e) => paperIds.has(e.submissionId));
  const extCount = (s: ExtensionInput['status']) =>
    ext.filter((e) => e.status === s).length;
  const decidedExt = extCount('approved') + extCount('declined');
  const extensionsOut = {
    total: ext.length,
    pending: extCount('pending'),
    approved: extCount('approved'),
    declined: extCount('declined'),
    approvedPct: decidedExt ? pct(extCount('approved'), decidedExt) : null,
    avgDaysAsked: avg(ext.map((e) => e.daysAsked)),
    reviewersAsking: extensionAskers,
  };

  // What the reviewers said (the majority recommendation of a paper; no majority = "mixed") against the chair's decision.
  const finalOf = (outcome: string) =>
    outcome === 'accept' || outcome === 'registered'
      ? 'accept'
      : outcome === 'revise' || outcome === 'reject'
        ? outcome
        : outcome === 'waitlist'
          ? 'other'
          : null;
  const matrix = new Map<
    string,
    { accepted: number; revision: number; rejected: number; other: number }
  >();
  let decided = 0;
  let matched = 0;
  let awaiting = 0;
  for (const p of papers) {
    const list = (byPaper.get(p.id) ?? []).filter((r) => r.recommendation);
    if (!list.length) continue;
    const n = (k: string) => list.filter((r) => r.recommendation === k).length;
    const top = Math.max(n('accept'), n('revise'), n('reject'));
    const leaders = RECS.filter((k) => n(k) === top);
    const consensus = leaders.length === 1 ? leaders[0] : 'mixed';
    const final = finalOf(p.outcome);
    if (!final) {
      awaiting += 1;
      continue;
    }
    decided += 1;
    if (final === consensus) matched += 1;
    const row = matrix.get(consensus) ?? {
      accepted: 0,
      revision: 0,
      rejected: 0,
      other: 0,
    };
    if (final === 'accept') row.accepted += 1;
    else if (final === 'revise') row.revision += 1;
    else if (final === 'reject') row.rejected += 1;
    else row.other += 1;
    matrix.set(consensus, row);
  }
  const LABELS: Record<string, string> = {
    accept: 'Reviewers said Accept',
    revise: 'Reviewers said Revise',
    reject: 'Reviewers said Reject',
    mixed: 'Reviewers split',
  };
  const decisionMatch = {
    decided,
    matched,
    matchedPct: decided ? pct(matched, decided) : null,
    awaitingDecision: awaiting,
    rows: ['accept', 'revise', 'reject', 'mixed'].map((consensus) => {
      const r = matrix.get(consensus) ?? {
        accepted: 0,
        revision: 0,
        rejected: 0,
        other: 0,
      };
      return {
        consensus,
        label: LABELS[consensus],
        ...r,
        total: r.accepted + r.revision + r.rejected + r.other,
      };
    }),
  };

  return {
    summary,
    statusBreakdown,
    reviewsPerPaper,
    progressOverTime,
    deadline,
    reviewers,
    workload,
    recommendations,
    confidence,
    scores,
    avgScore: avg(scored.map((r) => r.score)),
    agreement: {
      comparable,
      unanimous,
      split: comparable - unanimous,
      unanimousPct: comparable ? pct(unanimous, comparable) : null,
      mostSplit,
    },
    comments: {
      avgWords: avg(done.map((r) => r.commentWords)),
      shortReviews: done.filter((r) => r.commentWords < SHORT_REVIEW_WORDS)
        .length,
      shortThreshold: SHORT_REVIEW_WORDS,
    },
    extensions: extensionsOut,
    decisionMatch,
    declineReasons: [...declineTally.entries()]
      .map(([reason, n]) => ({ reason, count: n }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 8),
  };
}
