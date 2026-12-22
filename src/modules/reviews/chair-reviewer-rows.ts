import type { PeerEntry, ReviewerState } from './chair-peer-review.js';

/*
 * The Reviewers page, worked out on the server: one row per committee member with the papers they have (and where each stands), their
 * workload and on-time rate, filtered, sorted and paged (a port of the frontend's reviewers-page `rowsOf` and filters). Keep the two in step.
 */

export interface MemberLite {
  memberId: string;
  userId: string | null;
  name: string;
  email: string;
  affiliation: string;
  tracks: string[];
  status: 'invited' | 'active' | 'declined';
  invitedAt: string;
}

export interface ReviewerPaper {
  paperId: string;
  paperDbId: string;
  /** The review assignment ("pending-…" while the reviewer has not accepted the committee invitation); a reminder is sent to it. */
  assignmentId: string;
  title: string;
  state: ReviewerState;
  due: string;
  submittedAt: string | null;
  decided: boolean;
}

export type ReviewerStatus = 'not_started' | 'in_progress' | 'completed';

export interface ReviewerRowOut extends MemberLite {
  papers: ReviewerPaper[];
  assigned: number;
  done: number;
  reviewStatus: ReviewerStatus;
  sent: number;
  onTime: number;
  rate: number | null;
  helpful: number;
  overdueNow: number;
}

/** The on-time rate is shown only from this many reviews. */
const TRACK_RECORD_MIN = 3;
const ORDER: Record<ReviewerState, number> = {
  overdue: 0,
  waiting: 1,
  invite: 1,
  active: 2,
  done: 3,
};

export function reviewerRowsOf(
  members: MemberLite[],
  entries: PeerEntry[],
): ReviewerRowOut[] {
  return members.map((m) => {
    const key = m.userId ? `u:${m.userId}` : `m:${m.memberId}`;
    const papers = entries
      .flatMap((e) => {
        const line = e.lines.find(
          (l) => l.key === key || l.key === `m:${m.memberId}`,
        );
        return line
          ? [
              {
                paperId: e.label,
                paperDbId: e.row.id,
                assignmentId: line.assignmentId,
                title: e.row.title,
                state: line.state,
                due: line.due,
                submittedAt: line.review?.submittedAt?.toISOString() ?? null,
                decided: e.decided,
              },
            ]
          : [];
      })
      .sort(
        (a, b) =>
          ORDER[a.state] - ORDER[b.state] ||
          a.paperId.localeCompare(b.paperId, undefined, { numeric: true }),
      );
    const sentOnes = papers.filter((p) => p.state === 'done');
    const done = sentOnes.length;
    const onTime = sentOnes.filter(
      (p) => !p.due || (p.submittedAt?.slice(0, 10) ?? '0000') <= p.due,
    ).length;
    return {
      ...m,
      papers,
      assigned: papers.length,
      done,
      reviewStatus:
        papers.length === 0 || done === 0
          ? 'not_started'
          : done >= papers.length
            ? 'completed'
            : 'in_progress',
      sent: sentOnes.length,
      onTime,
      rate:
        sentOnes.length >= TRACK_RECORD_MIN ? onTime / sentOnes.length : null,
      helpful: 0,
      overdueNow: papers.filter((p) => p.state === 'overdue' && !p.decided)
        .length,
    };
  });
}

export interface ReviewerFilters {
  search?: string;
  track?: string;
  load?: string;
  ontime?: string;
  helpful?: string;
  status?: string;
}

const on = (v: string | undefined): v is string => Boolean(v) && v !== 'all';

export function reviewerPasses(r: ReviewerRowOut, f: ReviewerFilters): boolean {
  const q = (f.search ?? '').trim().toLowerCase();
  if (
    q &&
    !r.name.toLowerCase().includes(q) &&
    !r.email.toLowerCase().includes(q)
  )
    return false;
  if (on(f.track) && r.tracks.length && !r.tracks.includes(f.track))
    return false;
  if (on(f.load)) {
    const ok =
      f.load === 'none'
        ? r.assigned === 0
        : f.load === 'some'
          ? r.assigned > 0
          : r.assigned > 0 && r.done >= r.assigned;
    if (!ok) return false;
  }
  if (on(f.ontime)) {
    const rate = r.rate;
    const ok =
      f.ontime === 'high'
        ? rate != null && rate >= 0.9
        : f.ontime === 'mid'
          ? rate != null && rate >= 0.7 && rate < 0.9
          : f.ontime === 'low'
            ? rate != null && rate < 0.7
            : f.ontime === 'new'
              ? rate == null
              : f.ontime === 'overdue'
                ? r.overdueNow > 0
                : true;
    if (!ok) return false;
  }
  if (on(f.helpful) && (f.helpful === 'yes' ? r.helpful <= 0 : r.helpful !== 0))
    return false;
  if (on(f.status)) {
    const ok =
      f.status === 'invited' || f.status === 'declined'
        ? r.status === f.status
        : r.reviewStatus === f.status;
    if (!ok) return false;
  }
  return true;
}

export type ReviewerSort = 'name' | 'assigned' | 'ontime' | 'helpful';

export function reviewerOrdered(
  rows: ReviewerRowOut[],
  sort: ReviewerSort | undefined,
  dir: 'asc' | 'desc',
): ReviewerRowOut[] {
  if (!sort) return rows;
  const sign = dir === 'desc' ? -1 : 1;
  const val = (r: ReviewerRowOut): number | string | null =>
    sort === 'name'
      ? r.name.toLowerCase()
      : sort === 'assigned'
        ? r.assigned
        : sort === 'ontime'
          ? r.rate
          : r.helpful;
  // A reviewer without a value (a new reviewer has no on-time rate) always sorts last.
  return [...rows].sort((a, b) => {
    const av = val(a);
    const bv = val(b);
    if (av == null || bv == null) return av == null ? (bv == null ? 0 : 1) : -1;
    return (
      sign *
      (typeof av === 'string' ? av.localeCompare(String(bv)) : av - Number(bv))
    );
  });
}
