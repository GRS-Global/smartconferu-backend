/**
 * Spots spellings of the same institution: "GTU", "G.T.U", "GTU Ahmedabad", "gtu gujarat" and
 * "Gujarat Technological University, Gujarat" all point at one place. No AI: plain rules, so the
 * waiting list can group them and say which ones are already on the list.
 *
 * Each name gets "handles":
 * - strong: the acronym of its main part ("gtu" from "Gujarat Technological University"),
 *   an acronym in brackets ("(GTU)"), a one-word name ("GTU", "G.T.U"), and the main part
 *   without spaces ("gujarattechnologicaluniversity");
 * - weak: the short first word of a longer name ("GTU Ahmedabad").
 * Two names match when they share a strong handle, or one's weak handle is the other's strong one.
 */

/** Words left out of acronyms ("Indian Institute of Technology" → IIT). */
const SMALL = new Set([
  'of',
  'the',
  'and',
  'for',
  'in',
  'at',
  'de',
  'la',
  'le',
]);

/** Words too common to identify anything on their own. */
const COMMON = new Set([
  'university',
  'college',
  'institute',
  'school',
  'academy',
  'univ',
  'uni',
  'dept',
  'department',
  'faculty',
  'centre',
  'center',
  'national',
  'state',
  'government',
  'govt',
]);

const fold = (s: string) =>
  s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase();

const words = (s: string) =>
  fold(s)
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

export interface Handles {
  strong: Set<string>;
  weak: Set<string>;
}

export function handlesOf(name: string): Handles {
  const strong = new Set<string>();
  const weak = new Set<string>();
  const raw = name.trim();
  if (!raw) return { strong, weak };

  // "G.T.U." / "G T U" → "GTU"
  const undotted = raw.replace(/\b([A-Za-z])[.\s]+(?=[A-Za-z]\b)/g, '$1');

  // An acronym in brackets: "Gujarat Technological University (GTU)"
  for (const m of undotted.matchAll(/\(([^)]+)\)/g)) {
    const inner = words(m[1]).join('');
    if (inner.length >= 2 && inner.length <= 10) strong.add(inner);
  }

  // The main part: before a comma, dash or bracket ("…University, Gujarat" → "…University")
  const main = undotted.split(/[,(–—|]| - /)[0] ?? undotted;
  const mainWords = words(main);
  if (mainWords.length === 0) return { strong, weak };

  const compact = mainWords.join('');
  if (compact.length >= 4 && !COMMON.has(compact)) strong.add(compact);

  const significant = mainWords.filter((w) => !SMALL.has(w));
  if (significant.length >= 3) {
    strong.add(significant.map((w) => w[0]).join(''));
    // "Indian Institute of Technology Bombay" ↔ "IIT Bombay": initials, then the place in full
    const last = significant[significant.length - 1];
    if (!COMMON.has(last) && last.length > 1) {
      strong.add(
        significant
          .slice(0, -1)
          .map((w) => w[0])
          .join('') + last,
      );
    }
  }

  // A one-word name ("GTU", "gtu") is strong; the first word of a longer one ("GTU Ahmedabad")
  // is weak: it finds "Gujarat Technological University", but "IIT Bombay" and "IIT Delhi" stay apart.
  const first = mainWords[0];
  if (first.length >= 2 && first.length <= 8 && !COMMON.has(first)) {
    if (mainWords.length === 1) strong.add(first);
    else weak.add(first);
  }
  return { strong, weak };
}

export function sameInstitution(a: Handles, b: Handles): boolean {
  for (const h of a.strong) if (b.strong.has(h) || b.weak.has(h)) return true;
  for (const h of a.weak) if (b.strong.has(h)) return true;
  return false;
}

/** Handles of a listed institution: its name and every short form. */
export function handlesOfEntry(name: string, aliases: string[]): Handles {
  const out: Handles = { strong: new Set(), weak: new Set() };
  for (const n of [name, ...aliases]) {
    const h = handlesOf(n);
    h.strong.forEach((x) => out.strong.add(x));
    h.weak.forEach((x) => out.weak.add(x));
  }
  return out;
}

/**
 * Groups names that look like the same institution. Returns, for each index, the index of the
 * first name in its group (so names with the same value belong together).
 */
export function clusterNames(names: string[]): number[] {
  const handles = names.map(handlesOf);
  const parent = names.map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  for (let i = 0; i < names.length; i++) {
    for (let j = i + 1; j < names.length; j++) {
      if (sameInstitution(handles[i], handles[j])) {
        const a = find(i);
        const b = find(j);
        if (a !== b) parent[Math.max(a, b)] = Math.min(a, b);
      }
    }
  }
  return names.map((_, i) => find(i));
}
