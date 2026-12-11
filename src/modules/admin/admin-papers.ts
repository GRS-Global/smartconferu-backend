/** The review stages of a conference's papers, in the order the console lists them. */
export const PAPER_STAGES = [
  'upload',
  'screening',
  'needs_reviewers',
  'awaiting_response',
  'in_review',
  'overdue',
  'ready',
  'decided',
] as const;
export type PaperStage = (typeof PAPER_STAGES)[number];

export const PAPER_SORTS = [
  'submitted',
  'paper',
  'stage',
  'reviewers',
  'reviews',
  'avg',
  'decision',
] as const;

/** One assignment, as much as the conference page's figures need. */
export interface IndexAssignment {
  status: string;
  dueAt: Date | null;
  /** The reviewer's review is handed in. */
  submitted: boolean;
}

/** One paper without its authors and reviewer names: what sorting and the review figures need. */
export interface IndexPaper {
  id: string;
  paperNo: number;
  status: string;
  decision: string | null;
  submittedAt: Date;
  stage: PaperStage | null;
  reviewersWanted: number;
  reviewsIn: number;
  averageScore: number | null;
  /** Assignments that are neither declined nor removed. */
  active: IndexAssignment[];
}

export type ReviewerState =
  'done' | 'active' | 'waiting' | 'overdue' | 'declined';

export function reviewerStateOf(
  a: IndexAssignment,
  today: string,
): ReviewerState {
  if (a.status === 'declined' || a.status === 'removed') {
    return 'declined';
  }
  if (a.submitted || a.status === 'submitted') {
    return 'done';
  }
  if (a.dueAt && a.dueAt.toISOString().slice(0, 10) < today) {
    return 'overdue';
  }
  return a.status === 'accepted' ? 'active' : 'waiting';
}

export interface ReviewHealth {
  papers: number;
  drafts: number;
  withdrawn: number;
  byStage: Record<PaperStage, number>;
  fullyAssigned: number;
  reviewable: number;
  target: number;
  overdueReviews: number;
  unanswered: number;
  reviewsIn: number;
  reviewsExpected: number;
  reviewDue: string | null;
}

/** The counts on a conference's page (reviewer coverage, late reviews, the stage bar), over every paper. */
export function reviewHealthOf(all: IndexPaper[], today: string): ReviewHealth {
  const papers = all.filter((p) => p.stage !== null);
  const byStage = Object.fromEntries(
    PAPER_STAGES.map((s) => [s, papers.filter((p) => p.stage === s).length]),
  ) as Record<PaperStage, number>;
  const open = papers.filter((p) => p.stage !== 'decided');
  const reviewable = open.filter(
    (p) => p.stage !== 'upload' && p.stage !== 'screening',
  );
  const assignments = papers.flatMap((p) => p.active);
  const dues = assignments
    .filter((a) => a.dueAt && reviewerStateOf(a, today) !== 'done')
    .map((a) => a.dueAt!.toISOString().slice(0, 10))
    .sort();
  return {
    papers: papers.length,
    drafts: all.filter((p) => p.status === 'draft').length,
    withdrawn: all.filter((p) => p.status === 'withdrawn').length,
    byStage,
    fullyAssigned: reviewable.filter(
      (p) => p.active.length >= p.reviewersWanted,
    ).length,
    reviewable: reviewable.length,
    target: papers[0]?.reviewersWanted ?? 0,
    overdueReviews: assignments.filter(
      (a) => reviewerStateOf(a, today) === 'overdue',
    ).length,
    unanswered: assignments.filter(
      (a) => reviewerStateOf(a, today) === 'waiting',
    ).length,
    reviewsIn: papers.reduce((n, p) => n + p.reviewsIn, 0),
    reviewsExpected:
      open.reduce(
        (n, p) => n + Math.max(p.active.length, p.reviewersWanted),
        0,
      ) +
      papers
        .filter((p) => p.stage === 'decided')
        .reduce((n, p) => n + p.reviewsIn, 0),
    reviewDue: dues[0] ?? null,
  };
}

export const defaultPaperDir = (sort: string): 'asc' | 'desc' =>
  sort === 'submitted' || sort === 'reviews' || sort === 'avg' ? 'desc' : 'asc';

/** The papers in the order the conference page's table asks for (ties: newest first). */
export function sortPapers(
  rows: IndexPaper[],
  sort: (typeof PAPER_SORTS)[number],
  dir: 'asc' | 'desc',
): IndexPaper[] {
  const value = (p: IndexPaper): string | number => {
    switch (sort) {
      case 'paper':
        return p.paperNo;
      case 'stage':
        return p.stage ? PAPER_STAGES.indexOf(p.stage) : -1;
      case 'reviewers':
        return p.active.length - p.reviewersWanted;
      case 'reviews':
        return p.reviewsIn;
      case 'avg':
        return p.averageScore ?? -1;
      case 'decision':
        return p.decision ?? '';
      case 'submitted':
        return p.submittedAt.getTime();
    }
  };
  const sign = dir === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    const x = value(a);
    const y = value(b);
    if (x !== y) {
      return (x < y ? -1 : 1) * sign;
    }
    return b.submittedAt.getTime() - a.submittedAt.getTime();
  });
}
