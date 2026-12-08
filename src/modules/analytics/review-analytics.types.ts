/** The Review tab of the chair's Analytics page. Only the CURRENT review round is counted (live assignments and reviews). */

export interface ReviewAssignmentInput {
  submissionId: string;
  reviewerId: string;
  status: 'assigned' | 'accepted' | 'declined' | 'submitted';
  assignedAt: Date;
  dueAt: Date | null;
  respondedAt: Date | null;
  declineReason: string | null;
}

export interface ReviewInput {
  submissionId: string;
  reviewerId: string;
  score: number | null;
  confidence: string | null;
  recommendation: string | null;
  commentWords: number;
  submittedAt: Date;
  /** When the matching assignment was made (turnaround starts here). */
  assignedAt: Date;
}

export interface ReviewPaperInput {
  id: string;
  paperNo: number;
  title: string;
  /** The paper's outcome (submissions.outcome): accept, registered, revise, reject, waitlist or a not-yet-decided value. */
  outcome: string;
}

export interface ExtensionInput {
  submissionId: string;
  status: 'pending' | 'approved' | 'declined';
  /** Days between the request and the date asked for. */
  daysAsked: number;
}

export interface ReviewSummary {
  assignments: number;
  submitted: number;
  pending: number;
  overdue: number;
  declined: number;
  /** submitted / (assignments that were not declined), as a percentage with one decimal. */
  completionRate: number;
  /** Days from assignment to a submitted review; null with no submitted review. */
  avgTurnaroundDays: number | null;
  /** Reviewers who said yes: (accepted + submitted) / (accepted + submitted + declined), percent. Null with no answer yet. */
  acceptanceRate: number | null;
  papers: number;
  papersWithoutReviewer: number;
  /** Papers whose every active assignment has a submitted review (and that have at least one). */
  fullyReviewedPapers: number;
}

export interface ReviewerRow {
  reviewerId: string;
  name: string;
  assigned: number;
  completed: number;
  pending: number;
  overdue: number;
  declined: number;
  avgTurnaroundDays: number | null;
  avgCommentWords: number | null;
}

export interface DisagreementRow {
  paperNo: number;
  title: string;
  reviews: number;
  accept: number;
  revise: number;
  reject: number;
  minScore: number | null;
  maxScore: number | null;
}

export interface ReviewAnalytics {
  summary: ReviewSummary;
  statusBreakdown: Array<{ status: string; label: string; count: number }>;
  reviewsPerPaper: Array<{ bucket: string; papers: number }>;
  /** Running total of submitted reviews per UTC day; null with fewer than two days. */
  progressOverTime: Array<{ date: string; reviews: number }> | null;
  deadline: string | null;
  reviewers: ReviewerRow[];
  workload: Array<{ bucket: string; reviewers: number }>;
  recommendations: Array<{
    recommendation: string;
    label: string;
    count: number;
  }>;
  confidence: Array<{ confidence: string; label: string; count: number }>;
  scores: Array<{ score: number; count: number }>;
  avgScore: number | null;
  agreement: {
    comparable: number;
    unanimous: number;
    split: number;
    unanimousPct: number | null;
    mostSplit: DisagreementRow[];
  };
  comments: {
    avgWords: number | null;
    shortReviews: number;
    shortThreshold: number;
  };
  declineReasons: Array<{ reason: string; count: number }>;
  extensions: {
    total: number;
    pending: number;
    approved: number;
    declined: number;
    approvedPct: number | null;
    avgDaysAsked: number | null;
    /** Reviewers who asked at least once. */
    reviewersAsking: number;
  };
  /** What the reviewers said against what the chair decided, for papers that have both. */
  decisionMatch: {
    decided: number;
    matched: number;
    matchedPct: number | null;
    /** Papers with reviews but no final decision yet. */
    awaitingDecision: number;
    rows: Array<{
      consensus: string;
      label: string;
      accepted: number;
      revision: number;
      rejected: number;
      other: number;
      total: number;
    }>;
  };
}
