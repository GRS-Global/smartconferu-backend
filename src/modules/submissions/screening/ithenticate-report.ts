import { pdfToText } from '../../ai/paper-text.js';

/**
 * Reading an iThenticate report PDF. The kind of report and its percentage come from the TEXT INSIDE the
 * PDF, never from the file name (iThenticate often saves both reports under the paper's own name):
 *   Similarity report: "18% Overall Similarity"
 *   AI writing report: "12% detected as AI" (and "AI-paraphrased 3%")
 * Only the first pages are read: the figures are on page 1 or 2.
 */

export type ReportKind = 'similarity' | 'ai' | 'unknown';

export interface ReportReading {
  kind: ReportKind;
  /** The percentage as a number (null when it is shown as "*%" or could not be read). */
  percent: number | null;
  /** The percentage as the report prints it: "18%", "*%", "<1%", or "" when none was found. */
  display: string;
  /** AI reports: the AI-paraphrased share, when the report has one. */
  paraphrased: number | null;
  paraphrasedDisplay: string;
}

/** Pages read from the start of the report. */
const PAGES = 3;

/** "18" -> 18, "*" -> shown as "*%" (no number), "<1" -> 0 shown as "<1%". */
function figure(token: string | undefined): {
  percent: number | null;
  display: string;
} {
  const raw = (token ?? '').trim();
  if (raw === '') {
    return { percent: null, display: '' };
  }
  if (/^\*+$/.test(raw)) {
    return { percent: null, display: '*%' };
  }
  const n = Number.parseFloat(raw.replace(/^[<>≈~]/, ''));
  if (!Number.isFinite(n) || n < 0 || n > 100) {
    return { percent: null, display: '' };
  }
  return { percent: Math.round(n), display: `${raw}%` };
}

/** What the text of a report says it is, and its percentage. Pure: no file access. */
export function readReportText(text: string): ReportReading {
  const t = text.replace(/\s+/g, ' ').trim();
  const sim = /([^\s]+)\s*%\s*Overall\s*Similarity/i.exec(t);
  const ai = /([^\s]+)\s*%\s*detected\s*as\s*AI/i.exec(t);
  const para = /AI[-\s]*paraphrased\s*([^\s]+)\s*%/i.exec(t);
  const isAi =
    Boolean(ai) ||
    /ai\s+writing\s+overview|ai[-\s]*generated|ai[-\s]*paraphrased/i.test(t);
  const isSim =
    Boolean(sim) || /integrity\s+overview|match\s+groupings/i.test(t);

  let kind: ReportKind = 'unknown';
  if (isAi && !isSim) {
    kind = 'ai';
  } else if (isSim && !isAi) {
    kind = 'similarity';
  } else if (isAi && isSim) {
    kind = ai && !sim ? 'ai' : 'similarity';
  }

  const main =
    kind === 'ai'
      ? figure(ai?.[1])
      : kind === 'similarity'
        ? figure(sim?.[1])
        : figure(undefined);
  const paraphrased = kind === 'ai' ? figure(para?.[1]) : figure(undefined);
  return {
    kind,
    percent: main.percent,
    display: main.display,
    paraphrased: paraphrased.percent,
    paraphrasedDisplay: paraphrased.display,
  };
}

/** Reads a report PDF (the first pages only, so it stays fast). Throws when the PDF cannot be opened. */
export async function readReportPdf(bytes: Uint8Array): Promise<ReportReading> {
  return readReportText(await pdfToText(bytes, PAGES));
}

/** Under this many characters (spaces left out) in the first pages, a report counts as blank: a real one has hundreds. */
const BLANK_BELOW = 10;

/** What a report PDF holds: its reading, and whether it is blank (no text at all, e.g. an empty page or a scanned picture). Throws when the PDF cannot be opened. */
export async function inspectReportPdf(
  bytes: Uint8Array,
): Promise<{ reading: ReportReading; blank: boolean }> {
  const text = await pdfToText(bytes, PAGES);
  return {
    reading: readReportText(text),
    blank: text.replace(/\s+/g, '').length < BLANK_BELOW,
  };
}
