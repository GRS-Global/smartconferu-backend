import { inDayRange } from '../../core/http/date-range.js';
import type { ChairIndexRow } from '../submissions/submissions.repository.js';
import {
  isDecision,
  PLAIN_DECISION,
  typeOf,
  type DecisionTypeLite,
} from './chair-paper-index.js';
import { reviewerLinesOf, type ReviewerState } from './chair-peer-review.js';
import type { AssignmentBundle, PendingBundle } from './reviews.repository.js';

/*
 * Peer Review › Manage › Reviews: one row per reviewer of every submitted paper (review status, when it was sent, the review form's
 * answers), worked out on the server so the list can be searched, filtered, sorted and paged (the frontend's peer-review-manage-page).
 */

export interface ReviewRowOut {
  key: string;
  paperId: string;
  paperDbId: string;
  title: string;
  /** The chair's decision on the paper, as the Decision column of Peer Review names it; null while there is none. */
  decision: string | null;
  reviewer: string;
  reviewerEmail: string | null;
  reviewerFirstName: string | null;
  reviewerLastName: string | null;
  state: ReviewerState;
  review: {
    submittedAt: string | null;
    score: number | null;
    confidence: string | null;
    /** Where older reviews kept their text (before the form's "Review of the submission"). */
    commentsToAuthor: string | null;
    answers: Record<string, unknown>;
  } | null;
}

export interface ReviewRowsFilters {
  search?: string;
  status?: string;
  reviewer?: string;
  /** Days (YYYY-MM-DD): only reviews sent inside the range. */
  from?: string;
  to?: string;
}

/** Reviews sent inside the range (a row without a sent review never counts), and who sent them. */
export function sentSummary(
  rows: ReviewRowOut[],
  from?: string,
  to?: string,
): { reviews: number; reviewers: number; papers: number } {
  const hit = rows.filter((r) => inDayRange(r.review?.submittedAt, from, to));
  return {
    reviews: hit.length,
    reviewers: new Set(hit.map((r) => r.reviewer)).size,
    papers: new Set(hit.map((r) => r.paperDbId)).size,
  };
}

export function reviewRowsOf(
  papers: Array<{ row: ChairIndexRow; label: string }>,
  assignments: AssignmentBundle[],
  pending: PendingBundle[],
  types: DecisionTypeLite[],
  deadline: string,
  now: number,
): ReviewRowOut[] {
  const byPaper = new Map<string, AssignmentBundle[]>();
  for (const b of assignments) {
    const list = byPaper.get(b.assignment.submissionId) ?? [];
    list.push(b);
    byPaper.set(b.assignment.submissionId, list);
  }
  const waiting = new Map<string, PendingBundle[]>();
  for (const b of pending) {
    const list = waiting.get(b.pending.submissionId) ?? [];
    list.push(b);
    waiting.set(b.pending.submissionId, list);
  }
  return [...papers]
    .sort((a, b) => b.row.paperNo - a.row.paperNo) // newest paper first
    .flatMap(({ row, label }) => {
      const decision = isDecision(row.outcome)
        ? (typeOf(row, types)?.label ??
          PLAIN_DECISION[row.outcome] ??
          row.outcome)
        : null;
      return reviewerLinesOf(
        byPaper.get(row.id) ?? [],
        waiting.get(row.id) ?? [],
        deadline,
        now,
      ).map((x) => ({
        key: `${label}-${x.assignmentId}`,
        paperId: label,
        paperDbId: row.id,
        title: row.title,
        decision,
        reviewer: x.name,
        reviewerEmail: x.email,
        reviewerFirstName: x.firstName,
        reviewerLastName: x.lastName,
        state: x.state,
        review: x.review
          ? {
              submittedAt: x.review.submittedAt?.toISOString() ?? null,
              score: x.review.score,
              confidence: x.review.confidence,
              commentsToAuthor: x.review.commentsToAuthor,
              answers: (x.review.answers ?? {}) as Record<string, unknown>,
            }
          : null,
      }));
    });
}

export function reviewRowsPass(r: ReviewRowOut, f: ReviewRowsFilters): boolean {
  if ((f.from || f.to) && !inDayRange(r.review?.submittedAt, f.from, f.to))
    return false;
  if (f.status && f.status !== 'all' && r.state !== f.status) return false;
  if (f.reviewer && f.reviewer !== 'all' && r.reviewer !== f.reviewer)
    return false;
  const q = (f.search ?? '').trim().toLowerCase();
  return (
    !q ||
    r.title.toLowerCase().includes(q) ||
    r.paperId.toLowerCase().includes(q) ||
    r.reviewer.toLowerCase().includes(q)
  );
}

export const reviewRowsOrdered = (
  rows: ReviewRowOut[],
  dir: 'asc' | 'desc' | undefined,
): ReviewRowOut[] =>
  dir
    ? [...rows].sort(
        (a, b) =>
          (dir === 'desc' ? -1 : 1) *
          a.paperId.localeCompare(b.paperId, undefined, { numeric: true }),
      )
    : rows;
