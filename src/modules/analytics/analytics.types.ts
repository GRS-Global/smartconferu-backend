import type { RoundsData } from './rounds.calc.js';
/** What the chair's Analytics page shows. Same shape the frontend page reads (frontend `features/analytics/data.ts`). */
export type Tone = 'success' | 'warning' | 'danger' | 'neutral';

export interface Summary {
  totalPapers: number;
  uniqueAuthors: number;
  countries: number | null;
  organizations: number | null;
  accepted: number;
  rejected: number;
  awaitingDecision: number;
  underReview: number;
  acceptanceRate: number;
  domesticPapers: number | null;
  internationalPapers: number | null;
  domesticPct: number | null;
  internationalPct: number | null;
  domesticAccepted: number;
  internationalAccepted: number;
  domesticRejected: number;
  internationalRejected: number;
  domesticAcceptRate: number;
  internationalAcceptRate: number;
  domesticCountry: string;
}
export interface DecisionRow {
  label: string;
  /** The decision's outcome (accept, reject, revise, waitlist; no_decision = still open), for its icon. */
  outcome: string;
  count: number;
  tone: Tone;
}
export interface KeywordRow {
  keyword: string;
  count: number;
}
export interface AuthorStats {
  unique: number;
  repeatAuthors: number;
  repeatAuthorsPct: number;
  avgAuthorsPerPaper: number;
  maxAuthorsOnPaper: number;
  singleAuthorPapers: number;
  singleAuthorPapersPct: number;
  multiAuthorPapers: number;
  avgSubmissionsPerAuthor: number;
  maxSubmissionsByAuthor: number;
  singlePaperAuthors: number;
  multiPaperAuthors: number;
  submissionsPerAuthorHistogram: Array<{ bucket: string; authors: number }>;
  authorsPerSubmissionHistogram: Array<{ bucket: string; papers: number }>;
}
export interface InstitutionRow {
  rank: number;
  name: string;
  country: string;
  submitted: number;
  accepted: number;
}
export interface CountryRow {
  country: string;
  region: string;
  papersSubmitted: number;
  papersAccepted: number;
  affiliations: number;
  acceptanceRate: number;
  authorsSubmitted: number;
  authorsAccepted: number;
}
export interface RegionRow {
  region: string;
  papersSubmitted: number;
  papersAccepted: number;
  countries: number;
  acceptanceRate: number;
  sharePct: number;
  authorsSubmitted: number;
  authorsAccepted: number;
}

export interface AnalyticsData {
  summary: Summary;
  /** The chair's submission rounds with what came in during each; null when the chair has set no rounds. */
  rounds: RoundsData | null;
  submissionsOverTime: Array<{ date: string; cumulative: number }> | null;
  peakDay: { date: string; count: number } | null;
  submissionWindowDays: number;
  submissionsPerDay: Array<{ date: string; count: number }> | null;
  decisionBreakdown: DecisionRow[];
  topKeywords: KeywordRow[];
  keywordStats: { listed: number; unique: number; mentions: number } | null;
  authors: AuthorStats | null;
  institutions: {
    unique: number;
    domestic: number;
    international: number;
    table: InstitutionRow[];
  } | null;
  countries: {
    unique: number;
    leadingCountry: { country: string; papers: number; sharePct: number };
    table: CountryRow[];
  } | null;
  region: {
    regionsWithPapers: number;
    leadingRegion: { region: string; papers: number; sharePct: number };
    table: RegionRow[];
  } | null;
}

export type { RoundsData, RoundRow, RoundDef } from './rounds.calc.js';

/** One author of a paper, as the calculation needs them. */
export interface PaperAuthorInput {
  name: string;
  email: string;
  affiliation: string;
  country: string;
  corresponding: boolean;
}
/** One paper of the conference (withdrawn and draft ones are already left out). */
export interface PaperInput {
  id: string;
  outcome: string;
  decisionTypeId: string | null;
  keywords: string[];
  submittedAt: Date | null;
  authors: PaperAuthorInput[];
}
export interface DecisionTypeInput {
  id: string;
  label: string;
  outcome: string;
  position?: number;
}
