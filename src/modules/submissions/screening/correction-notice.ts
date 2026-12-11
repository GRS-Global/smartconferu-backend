import { escapeHtml } from '../../../core/email/email-render.js';
import type { AutoCheck } from './auto-check.js';
import {
  type Column,
  pageRange,
  type ScreeningConfig,
} from './screening-rules.js';

/**
 * The Initial Check's correction email: which of its checks failed, and the data the email's text uses.
 * The checks are the ones the Initial Check table shows: PDF editable, English, Scope (when the conference
 * checks it), Paper layout and Page count. The values are the table's too: the defaults, then what the
 * automatic check found in that version's PDF, then what the chair set.
 */

export type CorrectionCheck =
  'editable' | 'english' | 'scope' | 'layout' | 'pages';
export const CORRECTION_CHECKS: readonly CorrectionCheck[] = [
  'editable',
  'english',
  'scope',
  'layout',
  'pages',
];

export interface CorrectionFacts {
  /** The checks that failed, in the table's order. */
  failed: CorrectionCheck[];
  editable: boolean;
  english: boolean;
  /** false: the chair marked it outside the conference's scope (null: not judged / not checked). */
  scope: boolean | null;
  column: Column;
  /** null: not counted. */
  pages: number | null;
  /** The conference's layout ("either" = both are fine) and the page range for the paper's layout. */
  required: Column | 'either';
  min: number;
  max: number;
}

const layoutName = (c: Column | 'either') =>
  c === 'double'
    ? 'double column'
    : c === 'either'
      ? 'single or double column'
      : 'single column';

/** The check values as the table shows them, and what failed. `saved` is the record's `check`; `auto` the version file's automatic check. */
export function correctionFacts(
  saved: Record<string, unknown> | undefined,
  auto: AutoCheck | null | undefined,
  config: ScreeningConfig,
): CorrectionFacts {
  const { criteria, settings } = config;
  const done = auto?.status === 'done' ? auto : undefined;
  const pick = <T>(key: string, fromAuto: T | undefined, blank: T): T =>
    saved &&
    saved[key] !== undefined &&
    saved[key] !== null &&
    saved[key] !== ''
      ? (saved[key] as T)
      : fromAuto !== undefined && fromAuto !== null
        ? fromAuto
        : blank;
  const editable = pick<boolean>('editable', done?.editable, true) !== false;
  const english =
    pick<boolean>('english', done?.english ?? undefined, true) !== false;
  const column: Column =
    pick<string>(
      'column',
      done?.column ?? undefined,
      criteria.column === 'double' ? 'double' : 'single',
    ) === 'double'
      ? 'double'
      : 'single';
  const rawPages = pick<unknown>('pages', done?.pages, null);
  const n = rawPages === null ? NaN : Number(rawPages);
  const pages = Number.isFinite(n) && n > 0 ? Math.round(n) : null;
  const scope =
    settings.scopeCheck && typeof saved?.scope === 'boolean'
      ? saved.scope
      : null;
  const { min, max } = pageRange(criteria, column);
  const failed: CorrectionCheck[] = [];
  if (!editable) failed.push('editable');
  if (!english) failed.push('english');
  if (scope === false) failed.push('scope');
  if (criteria.column !== 'either' && column !== criteria.column) {
    failed.push('layout');
  }
  if (pages !== null && (pages < min || pages > max)) failed.push('pages');
  return {
    failed,
    editable,
    english,
    scope,
    column,
    pages,
    required: criteria.column,
    min,
    max,
  };
}

/**
 * Which version of the first correction email fits (TEMPLATE_VERSIONS.screeningCorrection): the one for the
 * single check that failed, '' ("Several problems") when more than one did, "other" when none did.
 */
export function correctionVersion(f: CorrectionFacts): string {
  return f.failed.length === 1
    ? f.failed[0]
    : f.failed.length > 1
      ? ''
      : 'other';
}

/** One line of the checklist: what was found against what is required. */
function problemLine(check: CorrectionCheck, f: CorrectionFacts): string {
  switch (check) {
    case 'editable':
      return 'PDF editable: No — the PDF is scanned or image-only';
    case 'english':
      return 'Language: not English';
    case 'scope':
      return 'Scope: outside the conference’s topics';
    case 'layout':
      return `Paper layout: ${layoutName(f.column)} — the conference requires ${layoutName(f.required)}`;
    case 'pages':
      return `Page count: ${f.pages} pages — ${layoutName(f.column)} papers need ${f.min}–${f.max} pages`;
  }
}

/** The data the correction emails' text uses (merge fields). `problem_list` is HTML ('' when nothing failed). */
export function correctionValues(f: CorrectionFacts): Record<string, string> {
  return {
    problem_list: f.failed.length
      ? `<ul>${f.failed.map((c) => `<li>${escapeHtml(problemLine(c, f))}</li>`).join('')}</ul>`
      : '',
    page_count: f.pages === null ? '—' : String(f.pages),
    page_min: String(f.min),
    page_max: String(f.max),
    paper_layout: layoutName(f.column),
    required_layout: layoutName(f.required),
  };
}

/** What the Send dialog says about the suggested version. */
export function correctionNote(f: CorrectionFacts): string {
  if (f.failed.length === 0) {
    return 'None of the checks failed: the email carries your note.';
  }
  return `Failed: ${f.failed
    .map((c) => problemLine(c, f).split(' — ')[0])
    .join('; ')}.`;
}
