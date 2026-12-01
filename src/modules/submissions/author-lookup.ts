/**
 * What the submit form may learn about a co-author from their account when the address typed for them
 * is a Smartconferu account: only the name and the places they work (institution, department, city and
 * country), nothing else of the profile. A person with several current affiliations is offered all of
 * them, the primary one first, and the person submitting chooses which goes on this paper.
 */
export interface LookupAffiliation {
  institution: string;
  department: string;
  city: string;
  country: string;
  primary: boolean;
}

const MAX_AFFILIATIONS = 6;

const text = (value: unknown): string =>
  typeof value === 'string' ? value.trim() : '';

/** "Pune, India" → { city: "Pune", country: "India" }; a single word is taken as the city. */
export function splitLocation(
  location: string,
  fallbackCountry: string,
): { city: string; country: string } {
  const parts = location
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length >= 2) {
    return { city: parts[0], country: parts[parts.length - 1] };
  }
  return { city: parts[0] ?? '', country: fallbackCountry };
}

/**
 * The current affiliations of a profile, primary first. `profile` is the account's own columns,
 * `data` the private profile details (`affiliations`, `affiliationDepartment`, `city` …).
 */
export function lookupAffiliations(
  profile: { affiliation: string | null; country: string | null },
  data: Record<string, unknown>,
): LookupAffiliation[] {
  const country = text(profile.country);
  const listed = Array.isArray(data.affiliations)
    ? (data.affiliations as unknown[])
        .filter(
          (a): a is Record<string, unknown> =>
            typeof a === 'object' && a !== null,
        )
        // An affiliation that has an end year is a past one.
        .filter((a) => text(a.endYear) === '' && text(a.institution) !== '')
        .sort((a, b) => Number(Boolean(b.primary)) - Number(Boolean(a.primary)))
    : [];

  const out: LookupAffiliation[] = listed.map((a, i) => {
    const { city, country: place } = splitLocation(text(a.location), country);
    return {
      institution: text(a.institution),
      department: text(a.department),
      city,
      country: place,
      primary: i === 0,
    };
  });

  const own = text(profile.affiliation);
  if (out.length === 0 && own) {
    const { city, country: place } = splitLocation(
      text(data.affiliationLocation),
      country,
    );
    out.push({
      institution: own,
      department: text(data.affiliationDepartment),
      city: city || text(data.city),
      country: place,
      primary: true,
    });
  } else if (out.length > 0 && own) {
    // The account's own affiliation is the primary one, as everywhere else in the profile.
    const first = out[0];
    if (first.institution.toLowerCase() !== own.toLowerCase()) {
      first.institution = own;
    }
    if (!first.city) first.city = text(data.city);
  }

  const seen = new Set<string>();
  return out
    .filter((a) => {
      const key = a.institution.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, MAX_AFFILIATIONS);
}
