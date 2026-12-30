import { escapeHtml } from '../../core/email/email-render.js';

/*
 * A review is plain text with light marks, written by the app's review editor: "• " and "1. " start a
 * point, **two stars** make bold, and an equation is its LaTeX code between \( and \). The app has the
 * same rules in src/features/reviewer/review-text.ts: change both together.
 */
const BOLD =
  /(?<![\p{L}\p{N}_*])\*\*(?=[^\s*])([^\n]*?[^\s*])\*\*(?![\p{L}\p{N}_*])/gu;
const EQUATION = /(?<!\\)\\\((?:[^\\\n]|\\[^()\n])+?\\\)/g;
const TOKEN = /⟦EQ(\d+)⟧/g;

const codeOf = (equation: string) => equation.slice(2, -2).trim();

/** A review with each equation replaced by a token ("⟦EQ1⟧"; the same equation keeps the same one). */
export function hideEquations(text: string) {
  const equations: string[] = [];
  const hidden = text.replace(EQUATION, (m) => {
    if (!equations.includes(m)) {
      equations.push(m);
    }
    return `⟦EQ${equations.indexOf(m) + 1}⟧`;
  });
  const put = (value: string, show: (equation: string) => string) =>
    equations.length === 0
      ? value
      : value.replace(TOKEN, (token, n: string) => {
          const equation = equations[Number(n) - 1];
          return equation ? show(equation) : token;
        });
  return {
    text: hidden,
    count: equations.length,
    /** Does this text have every equation of the review, and no other? */
    complete: (value: string) =>
      equations.length === 0 ||
      (new Set(value.match(TOKEN) ?? []).size === equations.length &&
        [...value.matchAll(TOKEN)].every((m) => equations[Number(m[1]) - 1])),
    restore: (value: string) => put(value, (e) => e),
    /** For a place that shows plain text: the code without its marks. */
    restorePlain: (value: string) => put(value, codeOf),
    /** The same for HTML that was made from the hidden text: the code is escaped here. */
    restoreHtml: (html: string) => put(html, (e) => escapeHtml(codeOf(e))),
  };
}

/** A review's text in an email: bold is bold, and an equation is its LaTeX code (an email can't draw it). */
export function reviewHtml(text: string): string {
  const { text: hidden, restoreHtml } = hideEquations(text);
  return restoreHtml(
    escapeHtml(hidden).replace(BOLD, '<b>$1</b>').replace(/\n/g, '<br>'),
  );
}
