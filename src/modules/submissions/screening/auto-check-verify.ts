import type { PdfFacts } from '../../ai/paper-text.js';
import type { AutoCheck } from './auto-check.js';

/**
 * The automatic check is run by the author's browser, so its result is only a claim. Before a
 * paper is passed or sent back from it, the API reads the stored PDF itself and compares what it
 * can count: the number of pages, whether the file holds real text, and whether that text is
 * English. The thresholds are looser than the browser's, so an honest result never disagrees; only
 * a result that clearly does not describe the file does. (The column layout is not re-checked.)
 */

const STOPWORDS = new Set(
  'the of and to in a is for that with on as are by this be we from an at which or it can our these their was were has have not been also using based used'.split(
    ' ',
  ),
);

/** Why the result cannot be trusted for this file, or null when it matches. */
export function mismatchWithFile(
  auto: AutoCheck,
  facts: PdfFacts,
): string | null {
  const problems: string[] = [];
  if (auto.pages !== undefined && auto.pages !== facts.pages) {
    problems.push(`the file has ${facts.pages} pages, not ${auto.pages}`);
  }
  const textual = facts.textPages / Math.max(facts.sampledPages, 1) >= 0.5;
  if (auto.editable === true && facts.chars < 200) {
    problems.push(
      'the file has almost no text, yet it was reported as editable',
    );
  }
  if (auto.editable === false && facts.chars > 1500 && textual) {
    problems.push(
      'the file has plenty of text, yet it was reported as not editable',
    );
  }
  if (typeof auto.english === 'boolean' && facts.chars >= 200) {
    const words = facts.sample.toLowerCase().match(/[a-z]+/g) ?? [];
    const letters = facts.sample.replace(/[\s\d\p{P}\p{S}]/gu, '');
    const nonLatin = letters.length
      ? (letters.match(/[^a-z]/gi) ?? []).length / letters.length
      : 0;
    const stopShare = words.length
      ? words.filter((w) => STOPWORDS.has(w)).length / words.length
      : 0;
    if (auto.english && (stopShare < 0.04 || nonLatin > 0.5)) {
      problems.push('the text does not look like English');
    }
    if (!auto.english && stopShare > 0.2 && nonLatin < 0.1) {
      problems.push('the text is clearly English');
    }
  }
  return problems.length === 0
    ? null
    : `The browser's result does not match the file (${problems.join('; ')})`;
}
