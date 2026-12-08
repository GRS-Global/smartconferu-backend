/**
 * The Rounds view of the Analytics page: the chair's own submission periods (a name and an inclusive start / end day, kept in
 * `conferences.settings.analyticsRounds`) and what came in during each. A paper belongs to the round whose days contain the
 * UTC day it was submitted. Rounds never overlap (the save refuses that), so a paper is counted once.
 */

export interface RoundDef {
  name: string;
  /** YYYY-MM-DD */
  start: string;
  /** YYYY-MM-DD, not before start */
  end: string;
}

export interface RoundRow extends RoundDef {
  /** end - start, in days (as the prototype shows it). */
  days: number;
  total: number;
  accepted: number;
  rejected: number;
  domestic: number;
  international: number;
  /** accepted / total, percent with one decimal. */
  acceptanceRate: number;
}

export interface RoundsData {
  rows: RoundRow[];
  /** Papers submitted on a day that is in none of the rounds. */
  outside: number;
}

export interface RoundPaper {
  submittedAt: Date | null;
  accepted: boolean;
  rejected: boolean;
  /** true / false when the lead author gave a country and the conference has one; null when unknown. */
  domestic: boolean | null;
}

const DAY = 86_400_000;
const utcDay = (d: Date) => d.toISOString().slice(0, 10);
const ms = (day: string) => Date.parse(`${day}T00:00:00Z`);

/** Why a list of rounds cannot be saved, or null when it is fine. */
export function roundsProblem(rounds: RoundDef[]): string | null {
  const sorted = [...rounds].sort((a, b) => a.start.localeCompare(b.start));
  for (const [i, r] of sorted.entries()) {
    if (Number.isNaN(ms(r.start)) || Number.isNaN(ms(r.end))) {
      return `Round "${r.name}" has a date that is not valid.`;
    }
    if (r.end < r.start) {
      return `Round "${r.name}" ends before it starts.`;
    }
    const next = sorted[i + 1];
    if (next && next.start <= r.end) {
      return `Rounds "${r.name}" and "${next.name}" overlap: each day can be in one round only.`;
    }
  }
  const names = new Set<string>();
  for (const r of rounds) {
    const key = r.name.trim().toLowerCase();
    if (names.has(key)) return `Two rounds are called "${r.name}".`;
    names.add(key);
  }
  return null;
}

export function buildRounds(
  papers: RoundPaper[],
  defs: RoundDef[],
): RoundsData | null {
  if (!defs.length) return null;
  const rows: RoundRow[] = [...defs]
    .sort((a, b) => a.start.localeCompare(b.start))
    .map((d) => ({
      ...d,
      days: Math.round((ms(d.end) - ms(d.start)) / DAY),
      total: 0,
      accepted: 0,
      rejected: 0,
      domestic: 0,
      international: 0,
      acceptanceRate: 0,
    }));
  let outside = 0;
  for (const p of papers) {
    if (!p.submittedAt) continue;
    const day = utcDay(p.submittedAt);
    const row = rows.find((r) => day >= r.start && day <= r.end);
    if (!row) {
      outside += 1;
      continue;
    }
    row.total += 1;
    if (p.accepted) row.accepted += 1;
    if (p.rejected) row.rejected += 1;
    if (p.domestic === true) row.domestic += 1;
    if (p.domestic === false) row.international += 1;
  }
  for (const r of rows) {
    r.acceptanceRate = r.total
      ? Math.round((r.accepted / r.total) * 1000) / 10
      : 0;
  }
  return { rows, outside };
}
