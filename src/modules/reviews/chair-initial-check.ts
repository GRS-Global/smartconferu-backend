import {
  pageRange,
  type ScreeningCriteria,
} from '../submissions/screening/screening-rules.js';
import type { ChairIndexRow } from '../submissions/submissions.repository.js';
import {
  checkDecisionOf,
  screeningStageOf,
  type ScreeningFlags,
} from './chair-paper-index.js';
import { paperId } from '../submissions/submission.mapper.js';

/*
 * The Initial Check list, worked out on the server: a port of the frontend's Initial Check page logic (features/chair/screening.ts
 * `checkOf` / `lengthState`, the page's `view`, filters and counts) over the slim rows of `chairIndex`. Keep the two in step.
 */

const EMAILED = ['revision', 'reject'];
const DAY = 86400000;

/** One paper's newest version as the Initial Check list shows it. */
export interface InitialEntry {
  row: ChairIndexRow;
  label: string;
  count: number;
  decision: string;
  editable: boolean;
  english: boolean;
  scope: boolean | null;
  column: string;
  length: 'blank' | 'ok' | 'short' | 'long';
  /** The email for a Revision / Reject was sent. */
  sent: boolean;
  overdue: boolean;
  /** When this version was uploaded (the paper's submit time while it has no file). */
  uploadedMs: number;
  /** Where the paper is (screening stage "clear" goes last in the list). */
  clear: boolean;
  search: { id: string; title: string };
}

/** Whether the paper is on the list at all: submitted, not withdrawn, not waiting for its upload. */
export const onInitialList = (row: ChairIndexRow): boolean =>
  row.status !== 'withdrawn' && row.outcome !== 'upload_pending';

export const startOfToday = (): number => new Date().setHours(0, 0, 0, 0);

export function initialEntryOf(
  row: ChairIndexRow,
  acronym: string,
  criteria: ScreeningCriteria,
  flags: ScreeningFlags,
): InitialEntry {
  const count = Math.max(row.versions, 1);
  const rec = row.screening[String(count)];
  const file = row.paperFiles[count - 1];
  const auto = file?.auto?.status === 'done' ? file.auto : null;
  // The blank check, then what the PDF showed, then what the chair saved (the page's `checkOf`).
  const check = {
    editable: true,
    english: true,
    column: criteria.column === 'double' ? 'double' : 'single',
    pages: '' as string | number,
    scope: undefined as boolean | undefined,
    ...(auto && Number.isFinite(auto.pages)
      ? { pages: String(auto.pages) }
      : {}),
    ...(auto && typeof auto.editable === 'boolean'
      ? { editable: auto.editable }
      : {}),
    ...(auto && typeof auto.english === 'boolean'
      ? { english: auto.english }
      : {}),
    ...(auto?.column ? { column: auto.column } : {}),
    ...(rec?.editable !== undefined ? { editable: rec.editable } : {}),
    ...(rec?.english !== undefined ? { english: rec.english } : {}),
    ...(rec?.column !== undefined ? { column: rec.column } : {}),
    ...(rec?.pages !== undefined ? { pages: rec.pages } : {}),
    ...(rec?.scope !== undefined ? { scope: rec.scope } : {}),
  };
  const decision = checkDecisionOf(rec);
  const raw = String(check.pages ?? '').trim();
  const { min, max } = pageRange(criteria, check.column as 'single' | 'double');
  const length = !raw
    ? 'blank'
    : Number(raw) < min
      ? 'short'
      : Number(raw) > max
        ? 'long'
        : 'ok';
  const deadline = decision === 'revision' ? rec?.deadline : undefined;
  const deadlineMs = deadline ? Date.parse(deadline) : NaN;
  const label = paperId(acronym, row.paperNo);
  return {
    row,
    label,
    count,
    decision,
    editable: !!check.editable,
    english: !!check.english,
    scope: check.scope ?? null,
    column: check.column,
    length,
    sent:
      EMAILED.includes(decision) &&
      !!(rec?.emailedAt || rec?.correctionEmailedAt),
    overdue: !Number.isNaN(deadlineMs) && deadlineMs < startOfToday(),
    uploadedMs: (file?.uploadedAt ?? row.submittedAt).getTime(),
    clear: screeningStageOf(row, flags) === 'clear',
    search: {
      id: `${label} v${count}`.toLowerCase(),
      title: `${row.title} ${row.track ?? ''}`.toLowerCase(),
    },
  };
}

export interface InitialFilters {
  icId?: string;
  icTitle?: string;
  icSubmitted?: string;
  icEditable?: string;
  icEnglish?: string;
  icScope?: string;
  icColumn?: string;
  icLength?: string;
  icDecision?: string;
  icEmail?: string;
}

const yesNo = (f: string, v: boolean) => f === 'all' || (f === 'yes' ? v : !v);
const scopeMatch = (f: string, v: boolean | null) =>
  f === 'all' ||
  (f === 'unset' ? v === null : f === 'yes' ? v === true : v === false);
export const bucket = (ms: number): string => {
  const day = new Date(ms);
  const dayStart = Date.UTC(
    day.getUTCFullYear(),
    day.getUTCMonth(),
    day.getUTCDate(),
  );
  const today = new Date();
  const ago = Math.round(
    (Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()) -
      dayStart) /
      DAY,
  );
  return ago <= 7 ? 'week' : ago <= 30 ? 'month' : 'older';
};
const on = (v: string | undefined): v is string => Boolean(v) && v !== 'all';

export function initialPasses(
  e: InitialEntry,
  f: InitialFilters,
  scopeOn: boolean,
): boolean {
  const idq = (f.icId ?? '').trim().toLowerCase();
  const tq = (f.icTitle ?? '').trim().toLowerCase();
  if (idq && !e.search.id.includes(idq)) return false;
  if (tq && !e.search.title.includes(tq)) return false;
  if (on(f.icSubmitted) && bucket(e.uploadedMs) !== f.icSubmitted) return false;
  if (on(f.icEditable) && !yesNo(f.icEditable, e.editable)) return false;
  if (on(f.icEnglish) && !yesNo(f.icEnglish, e.english)) return false;
  if (scopeOn && on(f.icScope) && !scopeMatch(f.icScope, e.scope)) return false;
  if (on(f.icColumn) && e.column !== f.icColumn) return false;
  if (
    on(f.icLength) &&
    !(f.icLength === 'out'
      ? e.length === 'short' || e.length === 'long'
      : e.length === f.icLength)
  )
    return false;
  if (on(f.icDecision) && e.decision !== f.icDecision) return false;
  if (
    on(f.icEmail) &&
    !(f.icEmail === 'sent'
      ? e.sent
      : f.icEmail === 'overdue'
        ? e.overdue
        : EMAILED.includes(e.decision) && !e.sent)
  )
    return false;
  return true;
}

/** Papers still to clear first, cleared ones last; newest paper first within each (or by number alone when the ID column sorts). */
export function initialOrdered(
  entries: InitialEntry[],
  idDir: 'asc' | 'desc' | undefined,
): InitialEntry[] {
  return [...entries].sort((a, b) => {
    if (idDir)
      return (idDir === 'desc' ? -1 : 1) * (a.row.paperNo - b.row.paperNo);
    return Number(a.clear) - Number(b.clear) || b.row.paperNo - a.row.paperNo;
  });
}

export interface InitialFacets {
  /** Papers on the list, per decision, and the two email counts (over every paper, whatever the filters). */
  decisions: Record<string, number>;
  all: number;
  toSend: number;
  overdue: number;
}

export function initialFacetsOf(all: InitialEntry[]): InitialFacets {
  const decisions: Record<string, number> = {
    pending: 0,
    passed: 0,
    hold: 0,
    revision: 0,
    reject: 0,
  };
  let toSend = 0;
  let overdue = 0;
  for (const e of all) {
    decisions[e.decision] = (decisions[e.decision] ?? 0) + 1;
    if (EMAILED.includes(e.decision) && !e.sent) toSend++;
    if (e.overdue) overdue++;
  }
  return { decisions, all: all.length, toSend, overdue };
}
