import type {
  AnalyticsData,
  AuthorStats,
  CountryRow,
  DecisionRow,
  DecisionTypeInput,
  PaperAuthorInput,
  PaperInput,
  RegionRow,
  Summary,
} from './analytics.types.js';
import { normalizeInstitution, type RegionLookup } from './regions.js';
import { buildRounds, type RoundDef } from './rounds.calc.js';

/*
 * The numbers of the chair's Analytics page, worked out from the conference's own papers (a port of the
 * frontend's `buildAnalytics`). Nothing is made up: what the data does not hold stays null.
 * Countries, institutions, regions and authors come from what the authors typed, so a paper whose authors
 * gave no country is left out of the country, region and domestic / international figures.
 * Days are UTC days.
 */

type Decision =
  | 'Accepted'
  | 'Conditional Accept'
  | 'Rejected'
  | 'Hold'
  | 'Revision'
  | 'Flag Clear'
  | 'No Decision Yet';

const round1 = (n: number) => Math.round(n * 10) / 10;
const round2 = (n: number) => Math.round(n * 100) / 100;
const rate = (part: number, whole: number) =>
  whole ? round1((part / whole) * 100) : 0;
const authorKey = (a: PaperAuthorInput) =>
  a.email.trim().toLowerCase() || a.name.trim().toLowerCase();
const DAY = 86400000;
const dayOf = (d: Date | null): Date | null =>
  d && !Number.isNaN(d.getTime())
    ? new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()))
    : null;
const shortDay = (d: Date) =>
  d.toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    timeZone: 'UTC',
  });
const longDay = (d: Date) =>
  d.toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
const bump = (map: Map<string, number>, key: string) =>
  map.set(key, (map.get(key) ?? 0) + 1);
const mostCommon = (counts: Map<string, number>): string =>
  [...counts.entries()].sort(
    (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
  )[0]?.[0] ?? '';

function decisionOf(p: PaperInput, types: DecisionTypeInput[]): Decision {
  const label = types.find((t) => t.id === p.decisionTypeId)?.label ?? '';
  switch (p.outcome) {
    case 'accept':
    case 'registered':
      return /conditional/i.test(label) ? 'Conditional Accept' : 'Accepted';
    case 'reject':
      return 'Rejected';
    case 'revise':
      return 'Revision';
    case 'waitlist':
      return 'Hold';
    case 'plagiarism_clear':
      return 'Flag Clear';
    default:
      return 'No Decision Yet';
  }
}

export function buildAnalytics(
  papers: PaperInput[],
  decisionTypes: DecisionTypeInput[],
  hostCountry: string,
  regionOf: RegionLookup = () => 'Other',
  roundDefs: RoundDef[] = [],
): AnalyticsData {
  const verdict = new Map(
    papers.map((p) => [p.id, decisionOf(p, decisionTypes)]),
  );
  const isAccepted = (p: PaperInput) => verdict.get(p.id) === 'Accepted';
  const count = (d: Decision) =>
    papers.filter((p) => verdict.get(p.id) === d).length;
  const total = papers.length;
  const accepted = count('Accepted');
  const rejected = count('Rejected');
  const conditional = count('Conditional Accept');

  const authorKeys = new Set(papers.flatMap((p) => p.authors.map(authorKey)));
  const countriesOf = (p: PaperInput) => [
    ...new Set(p.authors.map((a) => a.country.trim()).filter(Boolean)),
  ];
  const hasCountry = papers.some((p) => countriesOf(p).length > 0);
  const host = hostCountry.trim();

  // Domestic = the paper's lead author (the corresponding author, else the first) is from the conference's country.
  const lead = (p: PaperInput) =>
    (p.authors.find((a) => a.corresponding) ?? p.authors[0])?.country.trim() ??
    '';
  const known = papers.filter((p) => lead(p));
  const domestic =
    hasCountry && host ? known.filter((p) => lead(p) === host) : null;
  const international =
    hasCountry && host ? known.filter((p) => lead(p) !== host) : null;
  const split = (list: PaperInput[] | null) => ({
    accepted: list ? list.filter(isAccepted).length : 0,
    rejected: list
      ? list.filter((p) => verdict.get(p.id) === 'Rejected').length
      : 0,
  });
  const dom = split(domestic);
  const intl = split(international);

  const affiliationKeys = new Set(
    papers
      .flatMap((p) => p.authors.map((a) => normalizeInstitution(a.affiliation)))
      .filter(Boolean),
  );

  const summary: Summary = {
    totalPapers: total,
    uniqueAuthors: authorKeys.size,
    countries: hasCountry ? new Set(papers.flatMap(countriesOf)).size : null,
    organizations: affiliationKeys.size || null,
    accepted,
    rejected,
    conditionallyAccepted: conditional,
    awaitingDecision: 0,
    underReview: total - accepted - rejected - conditional,
    acceptanceRate: rate(accepted, accepted + rejected),
    domesticPapers: domestic ? domestic.length : null,
    internationalPapers: international ? international.length : null,
    domesticPct:
      domestic && known.length
        ? rate(domestic.length, known.length)
        : domestic
          ? 0
          : null,
    internationalPct:
      international && known.length
        ? rate(international.length, known.length)
        : international
          ? 0
          : null,
    domesticAccepted: dom.accepted,
    internationalAccepted: intl.accepted,
    domesticRejected: dom.rejected,
    internationalRejected: intl.rejected,
    domesticAcceptRate: rate(dom.accepted, dom.accepted + dom.rejected),
    internationalAcceptRate: rate(intl.accepted, intl.accepted + intl.rejected),
    domesticCountry: host,
  };

  // Submissions over time and per day (from the day each paper was submitted).
  const days = papers
    .map((p) => dayOf(p.submittedAt))
    .filter((d): d is Date => d !== null)
    .sort((a, b) => a.getTime() - b.getTime());
  let submissionsOverTime: AnalyticsData['submissionsOverTime'] = null;
  let submissionsPerDay: AnalyticsData['submissionsPerDay'] = null;
  let peakDay: AnalyticsData['peakDay'] = null;
  let submissionWindowDays = 0;
  if (days.length && days[0].getTime() !== days[days.length - 1].getTime()) {
    const first = days[0];
    const last = days[days.length - 1];
    submissionWindowDays =
      Math.round((last.getTime() - first.getTime()) / DAY) + 1;
    const perDay = Array.from({ length: submissionWindowDays }, (_, i) => ({
      d: new Date(first.getTime() + i * DAY),
      count: 0,
    }));
    for (const d of days)
      perDay[Math.round((d.getTime() - first.getTime()) / DAY)].count += 1;
    submissionsPerDay = perDay.map((x) => ({
      date: shortDay(x.d),
      count: x.count,
    }));
    const peak = perDay.reduce(
      (best, x) => (x.count > best.count ? x : best),
      perDay[0],
    );
    peakDay = { date: longDay(peak.d), count: peak.count };
    // Cumulative total on each day something was submitted (thinned to about 30 points on a long window).
    let running = 0;
    const points = perDay
      .filter((x) => x.count > 0)
      .map((x) => ({ date: shortDay(x.d), cumulative: (running += x.count) }));
    const step = Math.ceil(points.length / 30);
    submissionsOverTime = points.filter(
      (_, i) => i % step === 0 || i === points.length - 1,
    );
  }

  const decisionBreakdown: DecisionRow[] = [
    { label: 'Accepted', count: accepted, tone: 'success' },
    { label: 'Conditional Accept', count: conditional, tone: 'warning' },
    { label: 'Rejected', count: rejected, tone: 'danger' },
    { label: 'Hold', count: count('Hold'), tone: 'neutral' },
    { label: 'Revision', count: count('Revision'), tone: 'neutral' },
    { label: 'Flag Clear', count: count('Flag Clear'), tone: 'neutral' },
    {
      label: 'No Decision Yet',
      count: count('No Decision Yet'),
      tone: 'neutral',
    },
  ];

  // Keywords: counted without regard to case, shown as first written.
  const tally = new Map<string, { keyword: string; count: number }>();
  for (const p of papers) {
    // A paper counts once for a keyword, however it is written ("AI" and "ai" are one).
    const own = new Map<string, string>();
    for (const x of p.keywords) {
      const k = x.trim();
      if (k && !own.has(k.toLowerCase())) own.set(k.toLowerCase(), k);
    }
    for (const [key, k] of own) {
      const cur = tally.get(key);
      if (cur) cur.count += 1;
      else tally.set(key, { keyword: k, count: 1 });
    }
  }
  const allKeywords = [...tally.values()].sort(
    (a, b) => b.count - a.count || a.keyword.localeCompare(b.keyword),
  );
  const topKeywords = allKeywords.slice(0, 25);
  const keywordStats = allKeywords.length
    ? {
        listed: topKeywords.length,
        unique: allKeywords.length,
        mentions: allKeywords.reduce((s, k) => s + k.count, 0),
      }
    : null;

  // Authors.
  let authors: AuthorStats | null = null;
  if (total && authorKeys.size) {
    const perAuthor = new Map<string, number>();
    for (const p of papers)
      for (const k of new Set(p.authors.map(authorKey))) bump(perAuthor, k);
    const authorCounts = papers.map(
      (p) => new Set(p.authors.map(authorKey)).size,
    );
    const subs = [...perAuthor.values()];
    const single = authorCounts.filter((n) => n === 1).length;
    const repeat = subs.filter((n) => n >= 2).length;
    const bucket = (n: number, cap: number) =>
      n >= cap ? `${cap}+` : String(n);
    authors = {
      unique: perAuthor.size,
      repeatAuthors: repeat,
      repeatAuthorsPct: rate(repeat, perAuthor.size),
      avgAuthorsPerPaper: round2(
        authorCounts.reduce((a, b) => a + b, 0) / total,
      ),
      maxAuthorsOnPaper: Math.max(...authorCounts),
      singleAuthorPapers: single,
      singleAuthorPapersPct: rate(single, total),
      multiAuthorPapers: total - single,
      avgSubmissionsPerAuthor: round2(
        subs.reduce((a, b) => a + b, 0) / subs.length,
      ),
      maxSubmissionsByAuthor: Math.max(...subs),
      singlePaperAuthors: subs.length - repeat,
      multiPaperAuthors: repeat,
      submissionsPerAuthorHistogram: [
        '1',
        '2',
        '3',
        '4',
        '5',
        '6',
        '7',
        '8+',
      ].map((b) => ({
        bucket: b,
        authors: subs.filter((n) => bucket(n, 8) === b).length,
      })),
      authorsPerSubmissionHistogram: [
        '1',
        '2',
        '3',
        '4',
        '5',
        '6',
        '7',
        '8',
        '9+',
      ].map((b) => ({
        bucket: b,
        papers: authorCounts.filter((n) => bucket(n, 9) === b).length,
      })),
    };
  }

  // Institutions.
  let institutions: AnalyticsData['institutions'] = null;
  if (affiliationKeys.size) {
    const group = new Map<
      string,
      {
        names: Map<string, number>;
        countries: Map<string, number>;
        papers: Set<string>;
        accepted: Set<string>;
      }
    >();
    for (const p of papers)
      for (const a of p.authors) {
        const key = normalizeInstitution(a.affiliation);
        if (!key) continue;
        const g = group.get(key) ?? {
          names: new Map(),
          countries: new Map(),
          papers: new Set(),
          accepted: new Set(),
        };
        bump(g.names, a.affiliation.trim());
        if (a.country.trim()) bump(g.countries, a.country.trim());
        g.papers.add(p.id);
        if (isAccepted(p)) g.accepted.add(p.id);
        group.set(key, g);
      }
    const table = [...group.values()]
      .map((g) => ({
        name: mostCommon(g.names),
        country: mostCommon(g.countries),
        submitted: g.papers.size,
        accepted: g.accepted.size,
      }))
      .sort(
        (a, b) =>
          b.submitted - a.submitted ||
          b.accepted - a.accepted ||
          a.name.localeCompare(b.name),
      )
      .map((r, i) => ({ rank: i + 1, ...r }));
    const domCount = host ? table.filter((r) => r.country === host).length : 0;
    institutions = {
      unique: table.length,
      domestic: domCount,
      international: table.length - domCount,
      table,
    };
  }

  // Countries and regions.
  let countries: AnalyticsData['countries'] = null;
  let region: AnalyticsData['region'] = null;
  if (hasCountry && total) {
    const byCountry = new Map<
      string,
      {
        papers: Set<string>;
        accepted: Set<string>;
        affiliations: Set<string>;
        authors: Set<string>;
        acceptedAuthors: Set<string>;
      }
    >();
    for (const p of papers)
      for (const a of p.authors) {
        const c = a.country.trim();
        if (!c) continue;
        const g = byCountry.get(c) ?? {
          papers: new Set(),
          accepted: new Set(),
          affiliations: new Set(),
          authors: new Set(),
          acceptedAuthors: new Set(),
        };
        g.papers.add(p.id);
        g.authors.add(authorKey(a));
        const aff = normalizeInstitution(a.affiliation);
        if (aff) g.affiliations.add(aff);
        if (isAccepted(p)) {
          g.accepted.add(p.id);
          g.acceptedAuthors.add(authorKey(a));
        }
        byCountry.set(c, g);
      }
    const table: CountryRow[] = [...byCountry.entries()]
      .map(([country, g]) => ({
        country,
        region: regionOf(country),
        papersSubmitted: g.papers.size,
        papersAccepted: g.accepted.size,
        affiliations: g.affiliations.size,
        acceptanceRate: rate(g.accepted.size, g.papers.size),
        authorsSubmitted: g.authors.size,
        authorsAccepted: g.acceptedAuthors.size,
      }))
      .sort(
        (a, b) =>
          b.papersSubmitted - a.papersSubmitted ||
          a.country.localeCompare(b.country),
      );
    const top = table[0];
    countries = {
      unique: table.length,
      leadingCountry: {
        country: top.country,
        papers: top.papersSubmitted,
        sharePct: rate(top.papersSubmitted, total),
      },
      table,
    };

    const byRegion = new Map<
      string,
      {
        papers: Set<string>;
        accepted: Set<string>;
        countries: Set<string>;
        authors: Set<string>;
        acceptedAuthors: Set<string>;
      }
    >();
    for (const p of papers)
      for (const a of p.authors) {
        const c = a.country.trim();
        if (!c) continue;
        const r = regionOf(c);
        const g = byRegion.get(r) ?? {
          papers: new Set(),
          accepted: new Set(),
          countries: new Set(),
          authors: new Set(),
          acceptedAuthors: new Set(),
        };
        g.papers.add(p.id);
        g.countries.add(c);
        g.authors.add(authorKey(a));
        if (isAccepted(p)) {
          g.accepted.add(p.id);
          g.acceptedAuthors.add(authorKey(a));
        }
        byRegion.set(r, g);
      }
    const regionTable: RegionRow[] = [...byRegion.entries()]
      .map(([r, g]) => ({
        region: r,
        papersSubmitted: g.papers.size,
        papersAccepted: g.accepted.size,
        countries: g.countries.size,
        acceptanceRate: rate(g.accepted.size, g.papers.size),
        sharePct: rate(g.papers.size, total),
        authorsSubmitted: g.authors.size,
        authorsAccepted: g.acceptedAuthors.size,
      }))
      .sort(
        (a, b) =>
          b.papersSubmitted - a.papersSubmitted ||
          a.region.localeCompare(b.region),
      );
    const lead0 = regionTable[0];
    region = {
      regionsWithPapers: regionTable.length,
      leadingRegion: {
        region: lead0.region,
        papers: lead0.papersSubmitted,
        sharePct: lead0.sharePct,
      },
      table: regionTable,
    };
  }

  const rounds = buildRounds(
    papers.map((p) => ({
      submittedAt: p.submittedAt,
      accepted: isAccepted(p),
      rejected: verdict.get(p.id) === 'Rejected',
      domestic: hasCountry && host && lead(p) ? lead(p) === host : null,
    })),
    roundDefs,
  );

  return {
    summary,
    rounds,
    submissionsOverTime,
    peakDay,
    submissionWindowDays,
    submissionsPerDay,
    decisionBreakdown,
    topKeywords,
    keywordStats,
    authors,
    institutions,
    countries,
    region,
  };
}
