/** Which region a country belongs to. */
export type RegionLookup = (country: string) => string;

/**
 * The regions come from the database (tables `regions` and `region_countries`, the owner's list, migration 0045): the rows are
 * country + region name. A country that is in no region is "Other". The match ignores case and spaces at the ends.
 */
export function makeRegionLookup(
  rows: ReadonlyArray<{ country: string; region: string }>,
): RegionLookup {
  const byCountry = new Map(
    rows.map((r) => [r.country.trim().toLowerCase(), r.region]),
  );
  return (country) => byCountry.get(country.trim().toLowerCase()) ?? 'Other';
}

/** Lower-case, no punctuation, single spaces: "IIT, Bombay" and "iit  bombay" compare equal (same rule as the frontend institution search). */
export const normalizeInstitution = (s: string | null | undefined): string =>
  String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
