import { inDayRange } from '../../core/http/date-range.js';
import type { ChairIndexRow } from '../submissions/submissions.repository.js';
import { paperId } from '../submissions/submission.mapper.js';
import {
  checkDecisionOf,
  isDecision,
  screeningStageOf,
  typeOf,
  type DecisionTypeLite,
  type Reviewing,
  type ScreeningFlags,
} from './chair-paper-index.js';
import type {
  AssignmentBundle,
  PendingBundle,
  ReviewRow,
} from './reviews.repository.js';

/*
 * The Peer Review list, worked out on the server: a port of the frontend's features/chair/peer-review.ts (`prRowOf`, `PR_FILTERS`)
 * and of the page's own filters, sort and counts, over the slim rows of `chairIndex` plus the conference's review assignments.
 * Keep the two in step.
 */

export type PeerStage =
  | 'upload'
  | 'plagiarism'
  | 'needs'
  | 'awaiting'
  | 'review'
  | 'overdue'
  | 'ready'
  | 'decided';
export type ReviewerState =
  'done' | 'active' | 'waiting' | 'invite' | 'overdue';

export const PEER_BUCKETS = [
  'all',
  'needs',
  'waiting',
  'ready',
  'decided',
  'declined',
  'overdue',
  'extensions',
  'unsent',
  'assignable',
] as const;

export interface PeerEntry {
  row: ChairIndexRow;
  label: string;
  track: string;
  decided: boolean;
  stage: PeerStage;
  canAssign: boolean;
  reviewers: number;
  reviewsIn: number;
  overdue: number;
  extensions: number;
  nextDue: string;
  avg: number | null;
  split: boolean;
  declined: number;
  unsent: boolean;
  typeId: string | null;
  typeLabel: string;
  typeOutcome: string;
  ic: string | null;
  pl: string | null;
  /** Who is on the paper: `u:<user id>` for a reviewer with an account, `m:<member id>` for one still to accept the invitation. */
  keys: string[];
  /** Each reviewer on the paper, with their review when it is in. */
  lines: ReviewerLine[];
  shared: number;
  overdueReviews: Array<{ assignmentId: string; name: string }>;
  search: string;
}

/** Days to a date as the page counts them: to the END of that day, rounded up (the frontend's `daysFrom`). */
export const daysFrom = (iso: string, now: number): number =>
  Math.ceil((Date.parse(`${iso}T23:59:59.999Z`) - now) / 86400000);

const day = (d: Date | null | undefined): string =>
  d ? d.toISOString().slice(0, 10) : '';

export interface ReviewerLine {
  key: string;
  assignmentId: string;
  name: string;
  email: string | null;
  /** As in the profile, null when the person never filled it in (or has no account yet). */
  firstName: string | null;
  lastName: string | null;
  state: ReviewerState;
  due: string;
  extension: boolean;
  score: number | null;
  rec: string;
  shared: boolean;
  done: boolean;
  /** The submitted review, when there is one. */
  review: ReviewRow | null;
}

/** The reviewers on one paper as the Peer Review pages count them (declined and removed ones left out, invited ones last). */
export function reviewerLinesOf(
  assignments: AssignmentBundle[],
  pending: PendingBundle[],
  deadline: string,
  now: number,
): ReviewerLine[] {
  const reviewers: ReviewerLine[] = [];
  for (const b of assignments) {
    const a = b.assignment;
    if (a.status === 'declined' || a.status === 'removed') continue;
    const done = b.review?.status === 'submitted' ? b.review : null;
    const due = day(a.dueAt) || deadline;
    const late = due ? -daysFrom(due, now) : 0;
    const state: ReviewerState = done
      ? 'done'
      : a.status === 'assigned'
        ? 'waiting'
        : late > 0
          ? 'overdue'
          : 'active';
    const answers = (done?.answers ?? {}) as Record<string, unknown>;
    reviewers.push({
      key: `u:${a.reviewerId}`,
      assignmentId: a.id,
      name: b.reviewer.name,
      email: b.reviewer.email,
      firstName: b.reviewer.firstName ?? null,
      lastName: b.reviewer.lastName ?? null,
      state,
      due,
      extension: b.extension?.status === 'pending',
      score: done?.score ?? null,
      rec: String(answers['f-decision'] ?? ''),
      shared: done?.sharedWithAuthor === true,
      done: done !== null,
      review: done,
    });
  }
  for (const w of pending) {
    reviewers.push({
      key: `m:${w.pending.memberId}`,
      assignmentId: `pending-${w.pending.memberId}`,
      name: w.name,
      email: w.email,
      firstName: null,
      lastName: null,
      state: 'invite',
      due: day(w.pending.dueAt) || deadline,
      extension: false,
      score: null,
      rec: '',
      shared: false,
      done: false,
      review: null,
    });
  }
  return reviewers;
}

export function peerEntryOf(
  row: ChairIndexRow,
  acronym: string,
  stat: Reviewing,
  assignments: AssignmentBundle[],
  pending: PendingBundle[],
  target: number,
  deadline: string,
  flags: ScreeningFlags,
  types: DecisionTypeLite[],
  now: number,
): PeerEntry {
  const reviewers = reviewerLinesOf(assignments, pending, deadline, now);
  const reviews = reviewers.filter((x) => x.done);
  const scores = reviews.flatMap((x) =>
    x.score != null && x.score > 0 ? [x.score] : [],
  );
  const recs = reviews.map((x) => x.rec);
  const split =
    (recs.includes('Accept') && recs.includes('Reject')) ||
    (scores.length > 1 && Math.max(...scores) - Math.min(...scores) >= 2);
  const decided = isDecision(row.outcome);
  const past =
    (stat.reviewersAssigned > 0 && !row.roundPending) ||
    isDecision(row.outcome);
  const cleared =
    past ||
    row.outcome === 'plagiarism_clear' ||
    screeningStageOf(row, flags) === 'clear';
  const overdue = reviewers.filter((x) => x.state === 'overdue').length;
  const stage: PeerStage = decided
    ? 'decided'
    : row.outcome === 'upload_pending'
      ? 'upload'
      : !cleared
        ? 'plagiarism'
        : reviewers.length < Math.max(1, target)
          ? 'needs'
          : reviews.length >= reviewers.length
            ? 'ready'
            : overdue
              ? 'overdue'
              : reviews.length === 0 &&
                  reviewers.every(
                    (x) => x.state === 'waiting' || x.state === 'invite',
                  )
                ? 'awaiting'
                : 'review';
  const nextDue =
    reviewers
      .filter((x) => x.state === 'active' || x.state === 'overdue')
      .map((x) => x.due)
      .filter(Boolean)
      .sort()[0] ?? '';
  const type = decided ? typeOf(row, types) : undefined;
  const rec = row.screening[String(row.versions)];
  const initial = !flags.initialCheck
    ? null
    : past
      ? 'passed'
      : checkDecisionOf(rec);
  const plag = !flags.plagiarism
    ? null
    : past ||
        row.outcome === 'plagiarism_clear' ||
        screeningStageOf(row, flags) === 'clear'
      ? 'clear'
      : initial && initial !== 'passed'
        ? 'waiting'
        : rec?.kind || 'pending';
  const track = row.track ?? '';
  return {
    row,
    label: paperId(acronym, row.paperNo),
    track,
    decided,
    stage,
    canAssign: !decided && cleared && row.outcome !== 'upload_pending',
    reviewers: reviewers.length,
    reviewsIn: reviews.length,
    overdue,
    extensions: reviewers.filter((x) => x.extension).length,
    nextDue,
    avg: scores.length
      ? Math.round((scores.reduce((a, b) => a + b, 0) / scores.length) * 10) /
        10
      : null,
    split,
    declined: assignments.filter((b) => b.assignment.status === 'declined')
      .length,
    unsent: decided && row.notifiedOutcome !== row.outcome,
    typeId: type?.id ?? null,
    typeLabel: type?.label ?? row.outcome,
    typeOutcome: type?.outcome ?? row.outcome,
    ic: initial,
    pl: plag,
    keys: reviewers.map((x) => x.key),
    lines: reviewers,
    shared: reviewers.filter((x) => x.shared).length,
    overdueReviews: reviewers
      .filter((x) => x.state === 'overdue')
      .map((x) => ({ assignmentId: x.assignmentId, name: x.name })),
    search: `${row.title} ${track}`.toLowerCase(),
  };
}

// The buckets (one per job the chair has to do) --------------------------------------------------------------------

const inScreening = (e: PeerEntry) =>
  !e.decided && (e.stage === 'plagiarism' || e.stage === 'upload');
const short = (e: PeerEntry, target: number) =>
  e.canAssign && e.reviewers < target;
const declinedShort = (e: PeerEntry, target: number) =>
  short(e, target) && e.declined > 0;
export const needsReviewers = (e: PeerEntry, t: number) =>
  !e.decided && !inScreening(e) && short(e, t);
export const isReady = (e: PeerEntry) =>
  !e.decided && !inScreening(e) && e.stage === 'ready';
export const inReview = (e: PeerEntry, t: number) =>
  !e.decided && !inScreening(e) && !short(e, t) && !isReady(e);

export function inBucket(e: PeerEntry, key: string, target: number): boolean {
  switch (key) {
    case 'needs':
      return needsReviewers(e, target);
    case 'waiting':
      return inReview(e, target);
    case 'ready':
      return isReady(e);
    case 'decided':
      return e.decided;
    case 'declined':
      return needsReviewers(e, target) && declinedShort(e, target);
    case 'overdue':
      return inReview(e, target) && !e.decided && e.overdue > 0;
    case 'extensions':
      return inReview(e, target) && !e.decided && e.extensions > 0;
    case 'unsent':
      return e.unsent;
    case 'assignable':
      // Only papers that are through screening (initial check and plagiarism check cleared): the same rule as canAssign.
      // A paper that already has all the reviewers it needs (3 of 3) takes no more, so it is not offered.
      return (
        !e.decided && e.stage !== 'upload' && e.canAssign && short(e, target)
      );
    default:
      return true;
  }
}

export interface PeerFilters {
  filter?: string;
  track?: string;
  id?: string;
  title?: string;
  /** One box for the paper id, title and track. */
  q?: string;
  reviewers?: string;
  due?: string;
  score?: string;
  /** Days (YYYY-MM-DD): only papers with a review that was sent inside the range. */
  sentFrom?: string;
  sentTo?: string;
  decision?: string;
  ic?: string;
  pl?: string;
  keep?: string[];
  /** Only these papers, whatever the filters say. */
  only?: string[];
}

const on = (v: string | undefined): v is string => Boolean(v) && v !== 'all';

/** Whether this reviewer's review was sent on a day inside from..to (UTC days). */
const sentIn = (x: ReviewerLine, from?: string, to?: string): boolean =>
  inDayRange(x.review?.submittedAt?.toISOString(), from, to);

/** The page's column filters, without the bucket and the screening ones (those are counted against each other). */
function columnsPass(
  e: PeerEntry,
  f: PeerFilters,
  target: number,
  now: number,
) {
  const idq = (f.id ?? '').trim().toLowerCase();
  const tq = (f.title ?? '').trim().toLowerCase();
  if (tq && !e.search.includes(tq)) return false;
  const any = (f.q ?? '').trim().toLowerCase();
  if (any && !`${e.label} ${e.search}`.toLowerCase().includes(any))
    return false;
  if (idq && !e.label.toLowerCase().includes(idq)) return false;
  if (on(f.reviewers)) {
    const ok =
      f.reviewers === 'none'
        ? e.reviewers === 0
        : f.reviewers === 'short'
          ? short(e, target)
          : f.reviewers === 'overdue'
            ? !e.decided && e.overdue > 0
            : f.reviewers === 'allin'
              ? e.reviewers > 0 && e.reviewsIn >= e.reviewers
              : true;
    if (!ok) return false;
  }
  if (on(f.due)) {
    const d = e.nextDue ? daysFrom(e.nextDue, now) : null;
    const ok =
      f.due === 'overdue'
        ? d !== null && d < 0
        : f.due === 'week'
          ? d !== null && d >= 0 && d <= 7
          : f.due === 'none'
            ? e.nextDue === ''
            : true;
    if (!ok) return false;
  }
  if (on(f.score)) {
    const ok =
      f.score === 'scored'
        ? e.avg != null
        : f.score === 'none'
          ? e.avg == null
          : f.score === 'split'
            ? e.split
            : true;
    if (!ok) return false;
  }
  if (f.sentFrom || f.sentTo) {
    if (!e.lines.some((x) => sentIn(x, f.sentFrom, f.sentTo))) return false;
  }
  if (on(f.decision)) {
    if (f.decision === 'undecided' ? e.decided : e.typeId !== f.decision)
      return false;
  }
  return true;
}

const screenOk = (e: PeerEntry, f: PeerFilters, skip?: 'ic' | 'pl') =>
  (skip === 'ic' || !on(f.ic) || e.ic === f.ic) &&
  (skip === 'pl' || !on(f.pl) || e.pl === f.pl);

export function peerPasses(
  e: PeerEntry,
  f: PeerFilters,
  target: number,
  now: number,
): boolean {
  if (f.only) return f.only.includes(e.row.id);
  return (
    (inBucket(e, f.filter ?? 'all', target) ||
      (f.keep ?? []).includes(e.row.id)) &&
    screenOk(e, f) &&
    columnsPass(e, f, target, now)
  );
}

export function peerOrdered(
  list: PeerEntry[],
  sort: 'id' | 'avg' | 'due' | undefined,
  dir: 'asc' | 'desc',
): PeerEntry[] {
  // Newest paper (highest number) first unless a column sorts.
  const out = [...list].sort((a, b) => b.row.paperNo - a.row.paperNo);
  if (!sort) return out;
  const sign = dir === 'desc' ? -1 : 1;
  const val = (e: PeerEntry): string | number | null =>
    sort === 'id' ? e.label : sort === 'avg' ? e.avg : e.nextDue || null;
  return out.sort((a, b) => {
    const av = val(a);
    const bv = val(b);
    if (av == null || bv == null) return av == null ? (bv == null ? 0 : 1) : -1;
    return (
      sign *
      (typeof av === 'string'
        ? av.localeCompare(String(bv), undefined, { numeric: true })
        : av - Number(bv))
    );
  });
}

export interface PeerFacets {
  target: number;
  deadline: string;
  buckets: Record<string, number>;
  tracks: string[];
  icCounts: Record<string, number>;
  icTotal: number;
  plCounts: Record<string, number>;
  plTotal: number;
  /** Papers that need the chair's decision, with their average (the score cut-offs are worked out in the browser). */
  ready: Array<{ id: string; avg: number | null }>;
  acceptedNow: number;
  decidedNow: number;
  unsent: Array<{
    id: string;
    paperId: string;
    title: string;
    typeLabel: string;
    shared: number;
  }>;
  overdueReviews: Array<{
    id: string;
    paperId: string;
    assignmentId: string;
    name: string;
  }>;
  askingForTime: number;
  /** Papers each reviewer has in this conference (`u:<user id>` / `m:<member id>`). */
  loads: Record<string, number>;
  /** With a sent-between range: the reviews sent in it, who sent them and on how many papers (the papers the list shows, without the range itself). */
  sent?: { reviews: number; reviewers: number; papers: number };
}

/** The reviews sent inside the range, the reviewers who sent them and the papers they are on. */
export function peerSentOf(
  entries: PeerEntry[],
  from?: string,
  to?: string,
): { reviews: number; reviewers: number; papers: number } {
  const keys = new Set<string>();
  let reviews = 0;
  let papers = 0;
  for (const e of entries) {
    const hit = e.lines.filter((x) => sentIn(x, from, to));
    reviews += hit.length;
    if (hit.length) papers += 1;
    for (const x of hit) keys.add(x.key);
  }
  return { reviews, reviewers: keys.size, papers };
}

export function peerFacetsOf(
  all: PeerEntry[],
  f: PeerFilters,
  target: number,
  deadline: string,
): PeerFacets {
  const tracks = [...new Set(all.map((e) => e.track).filter(Boolean))].sort();
  const inTrack =
    !on(f.track) || !tracks.includes(f.track)
      ? all
      : all.filter((e) => e.track === f.track);
  const buckets: Record<string, number> = {};
  for (const k of PEER_BUCKETS)
    buckets[k] = inTrack.filter((e) => inBucket(e, k, target)).length;
  const count = (pool: PeerEntry[], get: (e: PeerEntry) => string | null) => {
    const out: Record<string, number> = {};
    for (const e of pool) {
      const v = get(e);
      if (v) out[v] = (out[v] ?? 0) + 1;
    }
    return out;
  };
  const icPool = inTrack.filter((e) => screenOk(e, f, 'ic'));
  const plPool = inTrack.filter((e) => screenOk(e, f, 'pl'));
  const loads: Record<string, number> = {};
  for (const e of all) for (const k of e.keys) loads[k] = (loads[k] ?? 0) + 1;
  return {
    target,
    deadline,
    buckets,
    tracks,
    icCounts: count(icPool, (e) => e.ic),
    icTotal: icPool.length,
    plCounts: count(plPool, (e) => e.pl),
    plTotal: plPool.length,
    ready: inTrack
      .filter((e) => e.stage === 'ready' && !e.decided)
      .map((e) => ({ id: e.row.id, avg: e.avg })),
    acceptedNow: inTrack.filter((e) => e.decided && e.typeOutcome === 'accept')
      .length,
    decidedNow: inTrack.filter((e) => e.decided).length,
    unsent: inTrack
      .filter((e) => e.unsent)
      .map((e) => ({
        id: e.row.id,
        paperId: e.label,
        title: e.row.title,
        typeLabel: e.typeLabel,
        shared: e.shared,
      })),
    overdueReviews: inTrack
      .filter((e) => !e.decided)
      .flatMap((e) =>
        e.overdueReviews.map((o) => ({
          id: e.row.id,
          paperId: e.label,
          ...o,
        })),
      ),
    askingForTime: inTrack.filter((e) => !e.decided && e.extensions > 0).length,
    loads,
  };
}
