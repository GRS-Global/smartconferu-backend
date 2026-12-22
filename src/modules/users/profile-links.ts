/**
 * The web addresses in the private profile JSON (`details`): the member's own web page and the profile links
 * (ResearchGate, Scholar, LinkedIn …). They end up as links on the public profile page, so only http(s) may be
 * stored: a `javascript:` or `data:` address would run a script when someone clicks it.
 */

/** The profile_details keys that hold a full web address. (orcidId / scopusId are plain IDs, not addresses.) */
export const LINK_DETAIL_KEYS = [
  'webPage',
  'researchGateUrl',
  'dblpUrl',
  'googleScholarUrl',
  'openAlexUrl',
  'linkedinUrl',
  'youtubeUrl',
  'facebookUrl',
  'twitterUrl',
  'githubUrl',
] as const;

const HAS_SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const WEB_SCHEME = /^https?:\/\//i;

/**
 * A stored address made safe: "" stays "", an http(s) address is kept, a bare "example.org/me" gets https://,
 * anything with another scheme (javascript:, data:, ftp: …) is not an address (null).
 */
export function safeWebAddress(value: string): string | null {
  const v = value.trim();
  if (v === '') return '';
  if (WEB_SCHEME.test(v)) return /\s/.test(v) ? null : v;
  // "localhost:3000/x" or "example.org:8080" look like a scheme but are a host and port.
  if (HAS_SCHEME.test(v) && !/^[^/\s]+\.[^/\s]+:\d+/.test(v)) return null;
  const withScheme = `https://${v}`;
  return /\s/.test(withScheme) ? null : withScheme;
}

export interface LinkProblem {
  field: string;
  errors: string[];
}

/** `details` with every address key made safe, and the keys that were not an address. */
export function guardProfileLinks(details: Record<string, unknown>): {
  details: Record<string, unknown>;
  problems: LinkProblem[];
} {
  const out = { ...details };
  const problems: LinkProblem[] = [];
  for (const key of LINK_DETAIL_KEYS) {
    const value = out[key];
    if (value === undefined || value === null) continue;
    const safe = typeof value === 'string' ? safeWebAddress(value) : null;
    if (safe === null) {
      problems.push({
        field: `details.${key}`,
        errors: ['Enter a web address that starts with http:// or https://.'],
      });
    } else {
      out[key] = safe;
    }
  }
  return { details: out, problems };
}

/** For what is shown to anyone: an old value that is not an http(s) address is left out. */
export function onlyWebAddresses(
  details: Record<string, unknown>,
): Record<string, unknown> {
  const out = { ...details };
  for (const key of LINK_DETAIL_KEYS) {
    const value = out[key];
    if (typeof value === 'string' && value !== '' && !WEB_SCHEME.test(value)) {
      const safe = safeWebAddress(value);
      if (safe === null) delete out[key];
      else out[key] = safe;
    }
  }
  return out;
}
