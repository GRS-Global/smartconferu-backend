import {
  QUICK_KEYS,
  type ChairIndexRow,
  type Entry,
  type QuickKey,
} from './chair-paper-index.js';
import {
  inReview,
  isReady,
  needsReviewers,
  type PeerEntry,
} from './chair-peer-review.js';

/**
 * The chair's Dashboard in short: every figure and list the page draws, worked out here so the browser never
 * reads the conference's papers. A port of what `features/chair/components/chair-overview-page.tsx` counted
 * over the whole paper list (same rules, same names).
 */
export interface DashboardPaperRef {
  id: string;
  paperId: string;
  title: string;
}

export interface ChairDashboard {
  /** Submitted papers, withdrawn included. */
  submitted: number;
  /** Papers per stage card (the keys of `QUICK_KEYS`). */
  stageCounts: Record<string, number>;
  accepted: number;
  /** Accepted papers with a fee paid or waived (or the decision "Registered"): the ones really registered. */
  registered: number;
  rejected: number;
  /** Papers with a decision of any kind (accept, reject, revise ...): the Peer Review "Decided" bucket. */
  decisions: number;
  /** Papers still in the conference (not withdrawn). */
  active: number;
  /** Reviewers on papers / reviews in. */
  expected: number;
  received: number;
  /** Undecided papers that can take a reviewer and have fewer than the target. */
  needs: number;
  /** Papers whose reviews are being written (the Peer Review "In progress" bucket) and the reviews still to come on them. */
  inProgress: number;
  waitingReviews: number;
  /** Papers that have all the reviewers they need (or are decided already), and the "reviewers per paper" target. */
  covered: number;
  target: number;
  ready: number;
  queue: {
    total: number;
    items: Array<DashboardPaperRef & { decide: boolean; reviewers: number }>;
  };
  /** Papers by their average score rounded to 1..5 (index 0 = 1). */
  scoreBuckets: number[];
  scored: number;
  overall: number | null;
  tally: Record<'Accept' | 'Re-review' | 'Reject', number>;
  reviewsIn: number;
  borderline: {
    total: number;
    items: Array<DashboardPaperRef & { avg: number | null; split: boolean }>;
  };
  /** Papers submitted per day (yyyy-mm-dd, UTC). */
  submittedDays: Array<{ day: string; count: number }>;
  recent: Array<
    DashboardPaperRef & {
      authors: string[];
      statusKey: string;
      reviewers: number;
      reviewsIn: number;
    }
  >;
  topics: Array<{ topic: string; count: number }>;
  /** Papers and finished reviews per reviewer (`u:<user id>` / `m:<member id>`). */
  workload: Record<string, { assigned: number; done: number }>;
  /** The reviewer committee in figures, so the page does not read every reviewer: how many are on it, the busiest six, the load spread. */
  reviewers: {
    total: number;
    top: Array<{ name: string; assigned: number; done: number }>;
    /** Reviewers with at least one paper, and the most / fewest papers one of them has. */
    withLoad: number;
    heaviest: number;
    lightest: number;
    /** Papers they have between them (their sum), for an average. */
    loadTotal: number;
  };
  everyPaperHasReviewers: boolean;
  everyPaperDecided: boolean;
  everyDecisionSent: boolean;
}

const statusKeyOf = (row: ChairIndexRow): string =>
  row.status === 'withdrawn'
    ? 'withdrawn'
    : row.outcome === 'accept' || row.outcome === 'registered'
      ? 'accepted'
      : row.outcome === 'reject'
        ? 'rejected'
        : row.outcome === 'plagiarism_clear' ||
            (row.outcome !== 'upload_pending' && row.outcome !== 'no_decision')
          ? 'under_review'
          : 'submitted';

export function dashboardOf(
  all: Entry[],
  peers: PeerEntry[],
  target: number,
): Omit<ChairDashboard, 'reviewers'> {
  const stageCounts = Object.fromEntries(
    QUICK_KEYS.filter((k) => k !== 'all' && k !== 'withdrawn').map((k) => [
      k,
      0,
    ]),
  ) as Record<string, number>;
  for (const e of all) if (e.stage !== 'withdrawn') stageCounts[e.stage]++;

  const accepted = peers.filter(
    (e) => e.row.outcome === 'accept' || e.row.outcome === 'registered',
  ).length;
  const registered = all.filter(
    (e) =>
      e.stage === 'registration' &&
      (e.row.outcome === 'registered' || e.row.paid + e.row.waived > 0),
  ).length;
  const rejected = peers.filter((e) => e.row.outcome === 'reject').length;
  const decided = accepted + rejected;
  const expected = peers.reduce((a, e) => a + e.reviewers, 0);
  const received = peers.reduce((a, e) => a + e.reviewsIn, 0);
  const isShort = (e: PeerEntry) => e.canAssign && e.reviewers < target;
  const ref = (e: PeerEntry): DashboardPaperRef => ({
    id: e.row.id,
    paperId: e.label,
    title: e.row.title,
  });

  // "Papers waiting on you": exactly the papers of the Needs reviewers and Needs decision buckets of the Peer Review page.
  const queue = peers
    .filter((e) => needsReviewers(e, target) || isReady(e))
    .map((e) => ({
      ...ref(e),
      decide: isReady(e),
      reviewers: e.reviewers,
    }));
  const scored = peers.filter((e) => e.avg != null);
  const scoreBuckets = [1, 2, 3, 4, 5].map(
    (n) => scored.filter((e) => Math.round(e.avg as number) === n).length,
  );
  const tally = { Accept: 0, 'Re-review': 0, Reject: 0 };
  let reviewsIn = 0;
  const workload: ChairDashboard['workload'] = {};
  for (const e of peers)
    for (const line of e.lines) {
      const w = (workload[line.key] ??= { assigned: 0, done: 0 });
      w.assigned += 1;
      if (line.state === 'done') w.done += 1;
      if (line.review) {
        reviewsIn += 1;
        // The form has no Accept / Re-review / Reject question: the verdict is read from the review's overall score
        // (the same bands as the score column of the Submissions list: 4 and up, 3 and up, below 3).
        const s = line.review.score;
        if (s != null && s > 0)
          tally[s >= 4 ? 'Accept' : s >= 3 ? 'Re-review' : 'Reject'] += 1;
      }
    }
  const borderline = peers.filter(
    (e) =>
      !e.decided &&
      (e.split || (e.avg != null && e.avg >= 2.5 && e.avg <= 3.5)),
  );
  const perDay = new Map<string, number>();
  for (const e of all) {
    const day = e.row.submittedAt.toISOString().slice(0, 10);
    perDay.set(day, (perDay.get(day) ?? 0) + 1);
  }
  const byId = new Map(peers.map((e) => [e.row.id, e]));
  const recent = [...all]
    .sort((a, b) => b.updatedMs - a.updatedMs)
    .slice(0, 5)
    .map((e) => ({
      id: e.row.id,
      paperId: e.label,
      title: e.row.title,
      authors: e.row.authors.map((a) => a.name),
      statusKey: statusKeyOf(e.row),
      reviewers: byId.get(e.row.id)?.reviewers ?? 0,
      reviewsIn: byId.get(e.row.id)?.reviewsIn ?? 0,
    }));
  const topicTally = new Map<string, number>();
  for (const e of all)
    for (const k of e.row.keywords)
      topicTally.set(k, (topicTally.get(k) ?? 0) + 1);

  return {
    submitted: all.length,
    stageCounts,
    accepted,
    registered,
    rejected,
    decisions: peers.filter((e) => e.decided).length,
    active: peers.length,
    expected,
    received,
    // The same buckets as the Peer Review page, so a Dashboard number is the number on the page its link opens.
    needs: peers.filter((e) => needsReviewers(e, target)).length,
    inProgress: peers.filter((e) => inReview(e, target)).length,
    waitingReviews: peers
      .filter((e) => inReview(e, target))
      .reduce((a, e) => a + Math.max(0, e.reviewers - e.reviewsIn), 0),
    covered: peers.filter((e) => e.decided || !isShort(e)).length,
    target,
    ready: peers.filter((e) => isReady(e)).length,
    queue: { total: queue.length, items: queue.slice(0, 6) },
    scoreBuckets,
    scored: scored.length,
    overall: scored.length
      ? Math.round(
          (scored.reduce((a, e) => a + (e.avg as number), 0) / scored.length) *
            10,
        ) / 10
      : null,
    tally,
    reviewsIn,
    borderline: {
      total: borderline.length,
      items: borderline.slice(0, 5).map((e) => ({
        ...ref(e),
        avg: e.avg,
        split: e.split,
      })),
    },
    submittedDays: [...perDay]
      .sort((a, b) => (a[0] < b[0] ? -1 : 1))
      .map(([day, count]) => ({ day, count })),
    recent,
    topics: [...topicTally]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([topic, count]) => ({ topic, count })),
    workload,
    // Every paper has the reviewers it needs (the target), not just one.
    everyPaperHasReviewers:
      peers.length > 0 && peers.every((e) => e.decided || !isShort(e)),
    everyPaperDecided: peers.length > 0 && peers.every((e) => e.decided),
    everyDecisionSent:
      peers.length > 0 && peers.every((e) => !e.decided || !e.unsent),
  };
}

export type { QuickKey };
