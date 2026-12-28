import type {
  ChairIndexRow,
  ChairIndexVersion,
} from '../submissions/submissions.repository.js';
import { paperId } from '../submissions/submission.mapper.js';

/*
 * The chair's paged paper lists, worked out on the server. A port of the frontend's stage logic (features/chair/stage.ts and
 * submission-columns.tsx), run over the slim rows of `SubmissionsRepository.chairIndex` so a list can filter, sort, count and page
 * without sending every paper to the browser. Keep the two in step.
 */

export type StageKey =
  'initial' | 'plagiarism' | 'review' | 'decision' | 'registration';
export type QuickKey = 'all' | StageKey | 'withdrawn';
export const QUICK_KEYS: readonly QuickKey[] = [
  'all',
  'initial',
  'plagiarism',
  'review',
  'decision',
  'registration',
  'withdrawn',
];

export interface DecisionTypeLite {
  id: string;
  label: string;
  outcome: string;
}
export interface ScreeningFlags {
  initialCheck: boolean;
  plagiarism: boolean;
}

type Outcome = string;
const STAGE_ONLY_OUTCOMES = [
  'upload_pending',
  'no_decision',
  'plagiarism_clear',
];
export const isDecision = (o: Outcome): boolean =>
  !STAGE_ONLY_OUTCOMES.includes(o);

export const checkDecisionOf = (rec: ChairIndexVersion | undefined): string =>
  rec?.decision ||
  (rec?.passed ? 'passed' : rec?.correction ? 'revision' : 'pending');

type ScreeningStage =
  | 'check'
  | 'correction'
  | 'hold'
  | 'ready'
  | 'ithenticate'
  | 'decide'
  | 'revision'
  | 'rejected'
  | 'clear';

export function screeningStageOf(
  row: ChairIndexRow,
  flags: ScreeningFlags,
): ScreeningStage {
  const n = row.versions;
  const r = row.screening[String(n)];
  const decision = flags.initialCheck ? checkDecisionOf(r) : 'passed';
  if (decision === 'revision') return 'correction';
  if (decision === 'reject' || r?.kind === 'reject') return 'rejected';
  if (decision === 'hold' || r?.kind === 'hold') return 'hold';
  if (r?.kind === 'clear') return 'clear';
  if (r?.kind === 'revision') return 'revision';
  if (decision === 'passed') {
    if (!flags.plagiarism) return 'clear';
    if (r?.report) return 'decide';
    if (r?.ithenticate) return 'ithenticate';
    return 'ready';
  }
  if (row.outcome === 'plagiarism_clear') return 'clear';
  if (
    n > 1 &&
    (row.outcome === 'accept' || row.outcome === 'registered') &&
    row.screening[String(n - 1)]?.kind === 'clear'
  )
    return 'clear';
  return 'check';
}

export interface Reviewing {
  reviewersAssigned: number;
  reviewsReceived: number;
  averageScore: number | null;
}

/** Where one paper stands now: its stage key. (The status text inside the stage is not needed for lists.) */
export function stageKeyOf(
  row: ChairIndexRow,
  review: Reviewing,
  flags: ScreeningFlags,
): QuickKey | 'registration' {
  if (row.status === 'withdrawn') return 'withdrawn';
  if (row.outcome === 'accept' || row.outcome === 'registered')
    return 'registration';
  if (row.outcome === 'reject' || row.outcome === 'revise') return 'decision';
  const inPeerReview =
    (review.reviewersAssigned > 0 && !row.roundPending) ||
    isDecision(row.outcome);
  if (!inPeerReview) {
    const stage = screeningStageOf(row, flags);
    const passedCheck =
      !flags.initialCheck ||
      checkDecisionOf(row.screening[String(row.versions)]) === 'passed';
    if (stage === 'check' || stage === 'correction') return 'initial';
    if (stage === 'hold') return passedCheck ? 'plagiarism' : 'initial';
    if (
      stage === 'ready' ||
      stage === 'ithenticate' ||
      stage === 'decide' ||
      stage === 'revision'
    )
      return 'plagiarism';
    if (stage === 'rejected') return 'decision';
  }
  return 'review';
}

const OUTCOME_LABELS: Record<string, string> = {
  upload_pending: 'Paper Upload Pending',
  no_decision: 'No Decision',
  plagiarism_clear: 'Plagiarism clear',
  revise: 'Revision',
  waitlist: 'Waitlist',
  accept: 'Accept',
  registered: 'Registered',
  reject: 'Reject',
};
export const PLAIN_DECISION: Record<string, string> = {
  accept: 'Accept',
  registered: 'Registered',
  reject: 'Reject',
  revise: 'Revision',
  waitlist: 'Waitlist',
};

export function typeOf(row: ChairIndexRow, types: DecisionTypeLite[]) {
  return (
    types.find((t) => t.id === row.decisionTypeId) ??
    types.find((t) => t.outcome === row.outcome)
  );
}

const paymentLabel = (
  authors: number,
  paid: number,
  waived: number,
): string => {
  const settled = paid + waived;
  if (settled === 0) return 'Not paid';
  if (settled >= authors) return authors === 1 ? 'Paid' : 'All paid';
  return `${settled} of ${authors} paid`;
};

/** A paper with everything a list needs worked out once. */
export interface Entry {
  row: ChairIndexRow;
  label: string;
  stage: QuickKey;
  withdrawn: boolean;
  track: string;
  type: string;
  status: string;
  decision: string;
  payment: string;
  attendance: string;
  presenter: string;
  progress: string;
  band: string;
  assigned: number;
  received: number;
  average: number | null;
  submittedMs: number;
  updatedMs: number;
  search: string;
}

const ageBucket = (ms: number, now: number): string => {
  const d = Math.floor((now - ms) / 86400000);
  return d <= 7 ? 'week' : d <= 30 ? 'month' : 'older';
};

export function entryOf(
  row: ChairIndexRow,
  acronym: string,
  review: Reviewing,
  flags: ScreeningFlags,
  types: DecisionTypeLite[],
): Entry {
  const withdrawn = row.status === 'withdrawn';
  const type = typeOf(row, types);
  const accepted =
    !withdrawn && (row.outcome === 'accept' || row.outcome === 'registered');
  const presenterName = row.presenterEmail
    ? (row.authors.find(
        (a) => a.email?.toLowerCase() === row.presenterEmail!.toLowerCase(),
      )?.name ?? null)
    : null;
  const presenterText = presenterName || row.presenterEmail || '';
  const label = paperId(acronym, row.paperNo);
  return {
    row,
    label,
    stage: stageKeyOf(row, review, flags),
    withdrawn,
    track: row.track ?? '',
    type: row.presentationType ?? '',
    status: withdrawn
      ? 'Withdrawn'
      : (type?.label ?? OUTCOME_LABELS[row.outcome] ?? row.outcome),
    decision: isDecision(row.outcome)
      ? (type?.label ?? PLAIN_DECISION[row.outcome] ?? row.outcome)
      : 'Pending',
    payment: accepted
      ? paymentLabel(row.authors.length, row.paid, row.waived)
      : '',
    attendance: accepted
      ? row.attendance === 'physical'
        ? 'Physical'
        : row.attendance === 'virtual'
          ? 'Virtual'
          : 'Not known'
      : '',
    presenter: accepted ? presenterText || 'Not chosen' : '',
    progress: !review.reviewersAssigned
      ? 'none'
      : review.reviewsReceived === 0
        ? 'waiting'
        : review.reviewsReceived >= review.reviewersAssigned
          ? 'complete'
          : 'partial',
    band:
      review.averageScore == null
        ? 'none'
        : review.averageScore >= 4
          ? 'high'
          : review.averageScore >= 3
            ? 'mid'
            : 'low',
    assigned: review.reviewersAssigned,
    received: review.reviewsReceived,
    average: review.averageScore,
    submittedMs: row.submittedAt.getTime(),
    updatedMs: row.updatedAt.getTime(),
    search: [
      row.title,
      ...row.keywords,
      ...row.authors.flatMap((a) => [a.name, a.email ?? '']),
    ]
      .join('\n')
      .toLowerCase(),
  };
}

export interface PaperFilters {
  id?: string;
  title?: string;
  track?: string;
  type?: string;
  status?: string;
  decision?: string;
  submittedAt?: string;
  updatedAt?: string;
  reviewProgress?: string;
  avgScore?: string;
  payment?: string;
  attendance?: string;
  presenter?: string;
  from?: string;
  to?: string;
}
export type SortKey =
  'id' | 'submittedAt' | 'updatedAt' | 'reviewProgress' | 'avgScore';
export const SORT_KEYS: readonly SortKey[] = [
  'id',
  'submittedAt',
  'updatedAt',
  'reviewProgress',
  'avgScore',
];

const on = (v: string | undefined): v is string => Boolean(v) && v !== 'all';

/** Whether a paper passes the column filters and the submitted-between range. */
export function passes(e: Entry, f: PaperFilters, now: number): boolean {
  if (on(f.id) && !e.label.toLowerCase().includes(f.id.trim().toLowerCase()))
    return false;
  if (
    on(f.title) &&
    f.title.trim() &&
    !e.search.includes(f.title.trim().toLowerCase())
  )
    return false;
  if (on(f.submittedAt) && ageBucket(e.submittedMs, now) !== f.submittedAt)
    return false;
  if (on(f.updatedAt) && ageBucket(e.updatedMs, now) !== f.updatedAt)
    return false;
  if (on(f.reviewProgress) && e.progress !== f.reviewProgress) return false;
  if (on(f.avgScore) && e.band !== f.avgScore) return false;
  if (on(f.track) && e.track !== f.track) return false;
  if (on(f.type) && e.type !== f.type) return false;
  if (on(f.status) && e.status !== f.status) return false;
  if (on(f.decision) && e.decision !== f.decision) return false;
  if (on(f.payment) && e.payment !== f.payment) return false;
  if (on(f.attendance) && e.attendance !== f.attendance) return false;
  if (on(f.presenter) && e.presenter !== f.presenter) return false;
  if (f.from || f.to) {
    const day = new Date(e.submittedMs).toISOString().slice(0, 10);
    if (f.from && day < f.from) return false;
    if (f.to && day > f.to) return false;
  }
  return true;
}

const sortValue: Record<SortKey, (e: Entry) => number | null> = {
  id: (e) => e.row.paperNo,
  submittedAt: (e) => e.submittedMs,
  updatedAt: (e) => e.updatedMs,
  reviewProgress: (e) => (e.assigned ? e.received / e.assigned : null),
  avgScore: (e) => e.average,
};

/** Sorted as the list shows it: by the chosen column (a paper without a value last), withdrawn papers at the end, otherwise the newest paper (highest number) first. */
export function ordered(
  entries: Entry[],
  sort: SortKey | undefined,
  dir: 'asc' | 'desc',
): Entry[] {
  const get = sort ? sortValue[sort] : null;
  const sign = dir === 'desc' ? -1 : 1;
  const list = [...entries].sort((a, b) => {
    if (get) {
      const av = get(a);
      const bv = get(b);
      if (av == null || bv == null) {
        if (av == null && bv != null) return 1;
        if (bv == null && av != null) return -1;
      } else if (av !== bv) return sign * (av - bv);
    }
    return b.row.paperNo - a.row.paperNo;
  });
  return [
    ...list.filter((e) => !e.withdrawn),
    ...list.filter((e) => e.withdrawn),
  ];
}

export interface Facets {
  /** Papers per stage card (withdrawn included under "withdrawn"; "all" = every paper). */
  stages: Record<QuickKey, number>;
  /** For the dropdowns under the column titles: value → how many papers of the chosen stage hold it. */
  options: Record<
    | 'track'
    | 'type'
    | 'status'
    | 'decision'
    | 'payment'
    | 'attendance'
    | 'presenter',
    Array<{ value: string; count: number }>
  >;
  /** The Registration stage's chips: accepted papers with a payment / attendance value. */
  registration: {
    payment: Record<string, number>;
    attendance: Record<string, number>;
  };
}

export function facetsOf(
  all: Entry[],
  stage: QuickKey,
  types: DecisionTypeLite[],
): Facets {
  const stages = Object.fromEntries(QUICK_KEYS.map((k) => [k, 0])) as Record<
    QuickKey,
    number
  >;
  for (const e of all) {
    stages.all++;
    stages[e.stage]++;
  }
  const inStage = all.filter((e) => stage === 'all' || e.stage === stage);
  const count = (get: (e: Entry) => string, seed: string[] = []) => {
    const m = new Map<string, number>(seed.map((s) => [s, 0]));
    for (const e of inStage) {
      const v = get(e);
      if (v) m.set(v, (m.get(v) ?? 0) + 1);
    }
    return [...m.entries()]
      .sort((x, y) => x[0].localeCompare(y[0]))
      .map(([value, n]) => ({ value, count: n }));
  };
  const regBase = all.filter((e) => e.stage === 'registration' && e.payment);
  const tally = (get: (e: Entry) => string) => {
    const m: Record<string, number> = {};
    for (const e of regBase) m[get(e)] = (m[get(e)] ?? 0) + 1;
    return m;
  };
  return {
    stages,
    options: {
      track: count((e) => e.track),
      type: count((e) => e.type),
      status: count(
        (e) => e.status,
        types.map((t) => t.label),
      ),
      decision: count((e) => e.decision),
      payment: count((e) => e.payment),
      attendance: count((e) => e.attendance),
      presenter: count((e) => e.presenter),
    },
    registration: {
      payment: tally((e) => e.payment),
      attendance: tally((e) => e.attendance),
    },
  };
}

export const matchesStage = (e: Entry, stage: QuickKey): boolean =>
  stage === 'all' || e.stage === stage;
export type { ChairIndexRow };
