/**
 * The reviewer's own list (My Reviews, the reviewer Dashboard), worked out on the server. This is the port of
 * `frontend/src/features/reviewer/status.ts` (`reviewRows`) and of the filters, sorts and counts of
 * `components/review-parts.tsx`: keep the two in step.
 */

export const REVIEW_STATUS_KEYS = [
  'respond',
  'overdue',
  'draft',
  'todo',
  'sent',
  'closed',
] as const;
export type ReviewStatusKey = (typeof REVIEW_STATUS_KEYS)[number];

/** What needs the reviewer first; finished ones last. */
const STATUS_ORDER: Record<ReviewStatusKey, number> = {
  respond: 0,
  overdue: 1,
  draft: 2,
  todo: 3,
  sent: 4,
  closed: 5,
};

export const REVIEW_TABS = ['all', 'respond', 'todo', 'sent'] as const;
export type ReviewTab = (typeof REVIEW_TABS)[number];
export const REVIEW_SORTS = [
  'status',
  'statusdue',
  'id',
  'due',
  'score',
] as const;
export type ReviewSort = (typeof REVIEW_SORTS)[number];
export const DUE_FILTERS = ['overdue', 'week', 'none'] as const;
export const SCORE_FILTERS = ['scored', 'none'] as const;

/** One assignment of the reviewer, cut down to what the list needs. */
export interface ReviewIndexRow {
  assignmentId: string;
  assignmentStatus: string;
  dueAt: Date | null;
  reviewStatus: 'draft' | 'submitted' | null;
  score: number | null;
  paperNo: number;
  label: string;
  title: string;
  keywords: string[];
  track: string | null;
  presentationType: string | null;
  withdrawn: boolean;
}

/** What is true of the whole conference for every row. */
export interface ReviewContext {
  /** The conference is over (its last day has passed). */
  finished: boolean;
  /** The due date of a review the chair gave no date for (YYYY-MM-DD, '' when there is none). */
  fallbackDue: string;
  /** Today, YYYY-MM-DD (UTC). */
  today: string;
}

export interface ReviewEntry {
  row: ReviewIndexRow;
  key: ReviewStatusKey;
  /** YYYY-MM-DD, '' when there is none. */
  due: string;
  /** Accepted, not yet answered by a review, and past its due date. */
  late: boolean;
  sent: boolean;
  pending: boolean;
}

const dayOf = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : '');

export function entryOf(row: ReviewIndexRow, ctx: ReviewContext): ReviewEntry {
  const pending = row.assignmentStatus === 'assigned';
  const sent =
    row.assignmentStatus === 'submitted' || row.reviewStatus === 'submitted';
  const due = dayOf(row.dueAt) || ctx.fallbackDue;
  const late = !ctx.finished && !sent && !pending && !!due && due < ctx.today;
  const key: ReviewStatusKey = pending
    ? 'respond'
    : sent
      ? 'sent'
      : ctx.finished
        ? 'closed'
        : late
          ? 'overdue'
          : row.reviewStatus === 'draft'
            ? 'draft'
            : 'todo';
  return { row, key, due, late, sent, pending };
}

const TAB_KEYS: Record<ReviewTab, readonly ReviewStatusKey[] | null> = {
  all: null,
  respond: ['respond'],
  todo: ['todo', 'draft', 'overdue'],
  sent: ['sent'],
};

export interface ReviewFilters {
  tab?: ReviewTab;
  /** Only the papers the reviewer accepted (the Dashboard's list). */
  accepted?: boolean;
  /** The cards' search: id, title, track, type, keywords. */
  search?: string;
  /** The table's columns. */
  id?: string;
  title?: string;
  due?: (typeof DUE_FILTERS)[number];
  status?: ReviewStatusKey;
  score?: (typeof SCORE_FILTERS)[number];
  paperNo?: number;
}

/** Days until the due date counted the way the table does (end of that day). */
const daysTo = (due: string, now: number) =>
  (new Date(`${due}T23:59:59Z`).getTime() - now) / 86_400_000;

export function passes(
  e: ReviewEntry,
  f: ReviewFilters,
  now = Date.now(),
): boolean {
  if (f.paperNo !== undefined && e.row.paperNo !== f.paperNo) return false;
  if (f.accepted && e.pending) return false;
  const keys = TAB_KEYS[f.tab ?? 'all'];
  if (keys && !keys.includes(e.key)) return false;
  if (f.search) {
    const q = f.search.toLowerCase();
    const hay = [
      e.row.label,
      e.row.title,
      e.row.track,
      e.row.presentationType,
      ...e.row.keywords,
    ];
    if (!hay.some((v) => (v ?? '').toLowerCase().includes(q))) return false;
  }
  if (f.id && !e.row.label.toLowerCase().includes(f.id.toLowerCase()))
    return false;
  if (
    f.title &&
    !`${e.row.title} ${e.row.track ?? ''}`
      .toLowerCase()
      .includes(f.title.toLowerCase())
  )
    return false;
  if (f.status && e.key !== f.status) return false;
  if (f.due) {
    const open = !!e.due && !e.pending && !e.sent;
    if (f.due === 'overdue' && !e.late) return false;
    if (f.due === 'week') {
      const d = open ? daysTo(e.due, now) : null;
      if (d === null || d < 0 || d > 7) return false;
    }
    if (f.due === 'none' && open) return false;
  }
  if (f.score) {
    const scored = typeof e.row.score === 'number' && e.sent;
    if ((f.score === 'scored') !== scored) return false;
  }
  return true;
}

/** The table's sortable value: a missing one always sorts last. */
function sortValue(
  e: ReviewEntry,
  sort: 'id' | 'due' | 'score',
): string | number | null {
  if (sort === 'id') return e.row.paperNo;
  if (sort === 'due') return e.due && !e.pending ? e.due : null;
  return e.sent && typeof e.row.score === 'number' ? e.row.score : null;
}

/** First click of a column: id and due ascending, score biggest first. */
export const defaultDir = (sort: ReviewSort): 'asc' | 'desc' =>
  sort === 'score' ? 'desc' : 'asc';

export function ordered(
  entries: ReviewEntry[],
  sort: ReviewSort,
  dir?: 'asc' | 'desc',
): ReviewEntry[] {
  const byNo = (a: ReviewEntry, b: ReviewEntry) =>
    a.row.paperNo - b.row.paperNo;
  const withdrawnLast = (a: ReviewEntry, b: ReviewEntry) =>
    Number(a.row.withdrawn) - Number(b.row.withdrawn);
  if (sort === 'status' || sort === 'statusdue') {
    return [...entries].sort(
      (a, b) =>
        STATUS_ORDER[a.key] - STATUS_ORDER[b.key] ||
        (sort === 'statusdue' ? a.due.localeCompare(b.due) : 0) ||
        withdrawnLast(a, b) ||
        byNo(a, b),
    );
  }
  const sign = (dir ?? defaultDir(sort)) === 'desc' ? -1 : 1;
  return [...entries].sort((a, b) => {
    const va = sortValue(a, sort);
    const vb = sortValue(b, sort);
    if (va === null || vb === null) {
      return va === null ? (vb === null ? byNo(a, b) : 1) : -1;
    }
    const c =
      typeof va === 'string' && typeof vb === 'string'
        ? va.localeCompare(vb)
        : Number(va) - Number(vb);
    return c * sign || byNo(a, b);
  });
}

export interface ReviewFacets {
  /** Papers in the list (not declined or taken away). */
  total: number;
  /** Invitations the reviewer turned down. */
  declined: number;
  /** Papers by status. */
  counts: Record<ReviewStatusKey, number>;
  /** Papers the reviewer accepted (answered or not). */
  accepted: number;
  /** Reviews sent, and the average of their scores. */
  sent: number;
  averageScore: number | null;
  /** The conference is over. */
  finished: boolean;
  /** The due date of a review the chair gave no date for (YYYY-MM-DD, '' when there is none). */
  fallbackDue: string;
  /** Every accepted paper still to review that has a due date (the calendar file). */
  calendar: Array<{ paperId: string; title: string; due: string }>;
}

export function facetsOf(
  entries: ReviewEntry[],
  declined: number,
  ctx: ReviewContext,
): ReviewFacets {
  const counts = Object.fromEntries(
    REVIEW_STATUS_KEYS.map((k) => [k, 0]),
  ) as Record<ReviewStatusKey, number>;
  for (const e of entries) counts[e.key] += 1;
  const scores = entries
    .filter((e) => e.sent && typeof e.row.score === 'number')
    .map((e) => e.row.score as number);
  const accepted = entries.filter((e) => !e.pending);
  return {
    total: entries.length,
    declined,
    counts,
    accepted: accepted.length,
    sent: counts.sent,
    averageScore: scores.length
      ? Math.round((scores.reduce((a, b) => a + b, 0) / scores.length) * 10) /
        10
      : null,
    finished: ctx.finished,
    fallbackDue: ctx.fallbackDue,
    calendar: ordered(
      accepted.filter((e) => !e.sent && !!e.due),
      'statusdue',
    ).map((e) => ({ paperId: e.row.label, title: e.row.title, due: e.due })),
  };
}
