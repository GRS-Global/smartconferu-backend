/**
 * What the chair set in Conference Settings (Submissions and Review), read from `conferences.settings`:
 * the submission policy (portal switch, opening date, limits, updates), the review policy (visibility,
 * sharing, revised papers) and the reviewer limits. One place, so every rule reads them the same way
 * and a setting that was never saved has the same default everywhere.
 */

type Json = Record<string, unknown>;
const obj = (v: unknown): Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Json) : {};
const posInt = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
  return Number.isInteger(n) && n > 0 ? n : null;
};

export interface SubmissionPolicy {
  /** The portal's master switch: off = nobody can submit (default ON). */
  accepting: boolean;
  /** The day submissions open (YYYY-MM-DD, or with a time), or null = open straight away. */
  opensAt: string | null;
  /** Authors may replace their PDF or edit their title, abstract and authors after submitting. */
  allowUpdates: boolean;
  allowMultiple: boolean;
  /** Authors of accepted papers may still update them (camera-ready, metadata). */
  editAfterAccept: boolean;
  maxSubmissions: number | null;
  maxPerAuthor: number | null;
  /** Presentation types are asked on the form. */
  typesOn: boolean;
  tracksOn: boolean;
}

export function submissionPolicyOf(settings: unknown): SubmissionPolicy {
  const p = obj(obj(settings).submissionPolicy);
  return {
    accepting: p.accepting !== false,
    opensAt:
      typeof p.opensAt === 'string' && p.opensAt.trim() !== ''
        ? p.opensAt.trim()
        : null,
    allowUpdates: p.allowUpdates !== false,
    allowMultiple: p.allowMultiple !== false,
    editAfterAccept: p.editAfterAccept === true,
    maxSubmissions: posInt(p.maxSubmissions),
    maxPerAuthor: posInt(p.maxPerAuthor),
    typesOn: p.typesOn !== false,
    tracksOn: p.tracksOn !== false,
  };
}

/**
 * How the conference writes its paper ids on screen (Conference Settings > Submissions > Submission Identifier Format):
 * "prefixed" (ICTIS-5) or "numeric" (#5, the default). Only the label changes; the id itself and the links stay ICTIS-5.
 */
export type PaperIdFormat = 'numeric' | 'prefixed';
export function paperIdFormatOf(settings: unknown): PaperIdFormat {
  return obj(obj(settings).submissionPolicy).idFormat === 'prefixed'
    ? 'prefixed'
    : 'numeric';
}

export interface ReviewPolicy {
  /** Authors may register a paper with its title and abstract first and upload the full paper later. */
  abstractFirst: boolean;
  /** Authors may read the reviewer feedback the chair marked as shared. */
  shareResults: boolean;
  /** Review-form fields hidden from reviewers. */
  hiddenFields: string[];
  /** A revised version goes back to the earlier reviewers by itself. */
  sameReviewersForRevision: boolean;
}

export function reviewPolicyOf(settings: unknown): ReviewPolicy {
  const p = obj(obj(settings).reviewPolicy);
  return {
    abstractFirst: p.abstractFirst !== false,
    shareResults: p.shareResults !== false,
    hiddenFields: Array.isArray(p.hiddenFields)
      ? p.hiddenFields.filter((x): x is string => typeof x === 'string')
      : [],
    sameReviewersForRevision: p.sameReviewersForRevision === true,
  };
}

export interface ReviewLimits {
  reviewersPerPaper: number | null;
  maxPapersPerReviewer: number | null;
}

export function reviewLimitsOf(settings: unknown): ReviewLimits {
  const l = obj(obj(settings).reviewLimits);
  return {
    reviewersPerPaper: posInt(l.reviewersPerPaper),
    maxPapersPerReviewer: posInt(l.maxPapersPerReviewer),
  };
}

/** What Review settings shows when the chair never saved a number: two reviewers per paper. */
export const DEFAULT_REVIEWERS_PER_PAPER = 2;
/** "Number of reviewers per paper" as the conference has it: the most reviewers one paper can be given. */
export const reviewersPerPaperOf = (settings: unknown): number =>
  reviewLimitsOf(settings).reviewersPerPaper ?? DEFAULT_REVIEWERS_PER_PAPER;

/** The day a date string stands for, as a Date at the start of that day (UTC) unless it carries a time. */
export function opensAtDate(value: string): Date | null {
  const d = new Date(
    /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00Z` : value,
  );
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Why the portal does not take new submissions right now (the chair's switch, or its opening date), or null when it does. */
export function portalClosedReason(
  policy: Pick<SubmissionPolicy, 'accepting' | 'opensAt'>,
  now: Date,
): string | null {
  if (!policy.accepting) {
    return 'Submissions are closed: the organisers have paused new submissions for this conference.';
  }
  const opens = policy.opensAt ? opensAtDate(policy.opensAt) : null;
  if (opens && now.getTime() < opens.getTime()) {
    return `Submissions open on ${opens.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })}.`;
  }
  return null;
}

/** The part of the settings that bears on one paper (what its authors and reviewers may do). */
export function paperPolicyOf(
  settings: unknown,
  submissionDeadline: Date | null = null,
  now: Date = new Date(),
): {
  allowUpdates: boolean;
  editAfterAccept: boolean;
  deadlinePassed: boolean;
} {
  const s = submissionPolicyOf(settings);
  return {
    deadlinePassed:
      submissionDeadline !== null &&
      now.getTime() > submissionDeadline.getTime(),
    allowUpdates: s.allowUpdates,
    editAfterAccept: s.editAfterAccept,
  };
}

/**
 * Whether an Initial Check / Plagiarism Check email goes with the author's latest paper (PDF): the chair's switch in Email Templates,
 * kept in `conferences.settings.emailAttachPaper` as { <email key>: true } (default off). One switch per email, for all its reasons.
 */
export function emailAttachesPaper(settings: unknown, email: string): boolean {
  return obj(obj(settings).emailAttachPaper)[email] === true;
}
