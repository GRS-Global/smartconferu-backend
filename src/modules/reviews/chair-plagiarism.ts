import type { ScreeningCriteria } from '../submissions/screening/screening-rules.js';
import type { ChairIndexRow } from '../submissions/submissions.repository.js';
import { paperId } from '../submissions/submission.mapper.js';
import { bucket, startOfToday } from './chair-initial-check.js';
import {
  checkDecisionOf,
  isDecision,
  screeningStageOf,
  type Reviewing,
  type ScreeningFlags,
} from './chair-paper-index.js';

/*
 * The Plagiarism Check list, worked out on the server: a port of the frontend's Plagiarism Check page logic (features/chair/stage.ts,
 * screening.ts and the page's `view`, `anyIn`, filters and counts) over the slim rows of `chairIndex`. Keep the two in step.
 */

const EMAILED = ['revision', 'reject'];
export const PLAG_DECISION_KEYS = [
  'pending',
  'clear',
  'hold',
  'revision',
  'reject',
] as const;

/** One paper's newest version as the Plagiarism Check list shows it. */
export interface PlagEntry {
  row: ChairIndexRow;
  count: number;
  /** In the plagiarism step (or past it); false = the initial check has not cleared it. */
  inStep: boolean;
  decision: string;
  initial: string;
  hasReport: boolean;
  waiting: boolean;
  figures: string;
  sent: boolean;
  overdue: boolean;
  uploadedMs: number;
  clear: boolean;
  search: { id: string; title: string };
}

const figureState = (
  sim: number | undefined,
  ai: number | undefined,
  c: ScreeningCriteria,
): string => {
  if (sim == null && ai == null) return 'none';
  const simOver = sim != null && sim > c.similarityLimit;
  const aiOver = ai != null && ai > c.aiLimit;
  return simOver && aiOver
    ? 'issue'
    : simOver
      ? 'similarity'
      : aiOver
        ? 'ai'
        : 'clear';
};

export function plagEntryOf(
  row: ChairIndexRow,
  acronym: string,
  review: Reviewing,
  criteria: ScreeningCriteria,
  flags: ScreeningFlags,
): PlagEntry {
  const count = Math.max(row.versions, 1);
  const peer =
    (review.reviewersAssigned > 0 && !row.roundPending) ||
    isDecision(row.outcome);
  const passedCheck = (n: number) =>
    !flags.initialCheck ||
    checkDecisionOf(row.screening[String(n)]) === 'passed';
  const inPlag = (n: number) => {
    const rec = row.screening[String(n)];
    return passedCheck(n) || !!rec?.report || !!rec?.kind;
  };
  const anyIn =
    peer ||
    Array.from({ length: count }, (_, i) => inPlag(i + 1)).some(Boolean);
  const rec = row.screening[String(count)];
  const kind = rec?.kind || 'pending';
  const decision = kind === 'pending' && peer ? 'clear' : kind;
  const icd = checkDecisionOf(rec);
  const deadlineMs = rec?.outcomeDeadline
    ? Date.parse(rec.outcomeDeadline)
    : NaN;
  const label = paperId(acronym, row.paperNo);
  return {
    row,
    count,
    inStep: anyIn,
    decision,
    initial: icd === 'pending' && peer ? 'passed' : icd,
    hasReport: (rec?.reportFiles ?? 0) > 0,
    waiting: !peer && !inPlag(count),
    figures: figureState(rec?.similarity, rec?.ai, criteria),
    sent: EMAILED.includes(decision) && !!rec?.outcomeEmailedAt,
    overdue: !Number.isNaN(deadlineMs) && deadlineMs < startOfToday(),
    uploadedMs: (
      row.paperFiles[count - 1]?.uploadedAt ?? row.submittedAt
    ).getTime(),
    clear: screeningStageOf(row, flags) === 'clear',
    search: {
      id: `${label} v${count}`.toLowerCase(),
      title: row.title.toLowerCase(),
    },
  };
}

export interface PlagFilters {
  plId?: string;
  plTitle?: string;
  plSubmitted?: string;
  plInitial?: string;
  plReport?: string;
  plFigures?: string;
  plDecision?: string;
  plEmail?: string;
}
const on = (v: string | undefined): v is string => Boolean(v) && v !== 'all';

const textMatch = (e: PlagEntry, f: PlagFilters): boolean => {
  const idq = (f.plId ?? '').trim().toLowerCase();
  const tq = (f.plTitle ?? '').trim().toLowerCase();
  return (
    (!idq || e.search.id.includes(idq)) &&
    (!tq || e.search.title.includes(tq)) &&
    (!on(f.plSubmitted) || bucket(e.uploadedMs) === f.plSubmitted)
  );
};

/** The papers the filters keep, in the step (`group` in) or not yet cleared by the initial check (`group` out). */
export function plagPasses(
  e: PlagEntry,
  f: PlagFilters,
  group: 'in' | 'out',
): boolean {
  if (!textMatch(e, f) || (on(f.plInitial) && e.initial !== f.plInitial))
    return false;
  if (group === 'out') {
    // They have no report, plagiarism decision or plagiarism email yet, so those filters leave them out.
    return !(
      on(f.plDecision) ||
      on(f.plReport) ||
      on(f.plFigures) ||
      on(f.plEmail)
    );
  }
  if (
    on(f.plReport) &&
    !(f.plReport === 'missing' ? !e.hasReport && !e.waiting : e.hasReport)
  )
    return false;
  if (
    on(f.plFigures) &&
    !(
      !e.waiting &&
      (f.plFigures === 'issue'
        ? ['issue', 'similarity', 'ai'].includes(e.figures)
        : e.figures === f.plFigures)
    )
  )
    return false;
  if (on(f.plDecision) && !(!e.waiting && e.decision === f.plDecision))
    return false;
  if (
    on(f.plEmail) &&
    !(f.plEmail === 'sent'
      ? e.sent
      : f.plEmail === 'overdue'
        ? e.overdue
        : EMAILED.includes(e.decision) && !e.sent)
  )
    return false;
  return true;
}

export function plagOrdered(
  entries: PlagEntry[],
  idDir: 'asc' | 'desc' | undefined,
): PlagEntry[] {
  return [...entries].sort((a, b) => {
    if (idDir)
      return (idDir === 'desc' ? -1 : 1) * (a.row.paperNo - b.row.paperNo);
    return Number(a.clear) - Number(b.clear) || a.row.paperNo - b.row.paperNo;
  });
}

export interface PlagFacets {
  /** Papers in the step per decision, and how many are overdue (the chips). */
  decisions: Record<string, number>;
  overdue: number;
  /** Papers in the step, and papers the initial check has not cleared. */
  all: number;
  notPassed: number;
  /** Every paper on the page (both groups) by its initial check decision, for the Initial Check filter. */
  initial: Record<string, number>;
  everyone: number;
}

export function plagFacetsOf(
  entries: PlagEntry[],
  initialCheckOn: boolean,
): PlagFacets {
  const inStep = entries.filter((e) => e.inStep);
  const decisions: Record<string, number> = Object.fromEntries(
    PLAG_DECISION_KEYS.map((k) => [k, 0]),
  );
  let overdue = 0;
  for (const e of inStep) {
    if (!e.waiting) decisions[e.decision] = (decisions[e.decision] ?? 0) + 1;
    if (e.overdue) overdue++;
  }
  const initial: Record<string, number> = {};
  for (const e of entries) initial[e.initial] = (initial[e.initial] ?? 0) + 1;
  return {
    decisions,
    overdue,
    all: inStep.length,
    notPassed: initialCheckOn ? entries.length - inStep.length : 0,
    initial,
    everyone: entries.length,
  };
}
