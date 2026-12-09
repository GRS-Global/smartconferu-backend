import { buildAnalytics } from './analytics.calc.js';
import type { PaperInput } from './analytics.types.js';
import { makeRegionLookup } from './regions.js';

const types = [
  { id: 'd-acc', label: 'Accepted', outcome: 'accept', position: 0 },
  { id: 'd-rej', label: 'Rejected', outcome: 'reject', position: 1 },
  { id: 'd-maybe', label: 'Needs Major Work', outcome: 'revise', position: 2 },
  { id: 'd-none', label: 'No Decision', outcome: 'no_decision', position: 3 },
  { id: 'd-reg', label: 'Registered', outcome: 'registered', position: 4 },
];
const author = (
  name: string,
  country: string,
  affiliation = '',
  corresponding = false,
) => ({
  name,
  email: `${name.toLowerCase()}@x.org`,
  affiliation,
  country,
  corresponding,
});
const paper = (id: string, over: Partial<PaperInput> = {}): PaperInput => ({
  id,
  outcome: 'no_decision',
  decisionTypeId: null,
  keywords: [],
  submittedAt: new Date('2026-12-01T10:00:00Z'),
  authors: [author('Asha', 'India', 'IIT Bombay')],
  ...over,
});

describe('buildAnalytics', () => {
  it('gives empty, null-safe figures for a conference with no papers', () => {
    const d = buildAnalytics([], types, 'India');
    expect(d.summary.totalPapers).toBe(0);
    expect(d.summary.countries).toBeNull();
    expect(d.authors).toBeNull();
    expect(d.institutions).toBeNull();
    expect(d.countries).toBeNull();
    expect(d.region).toBeNull();
    expect(d.submissionsPerDay).toBeNull();
    expect(d.topKeywords).toEqual([]);
  });

  it('counts decisions and the acceptance rate (the breakdown lists the decision types the chair set up)', () => {
    const d = buildAnalytics(
      [
        paper('1', { outcome: 'accept', decisionTypeId: 'd-acc' }),
        paper('2', { outcome: 'registered', decisionTypeId: 'd-acc' }),
        paper('3', { outcome: 'revise', decisionTypeId: 'd-maybe' }),
        paper('4', { outcome: 'reject' }),
        paper('5'),
      ],
      types,
      'India',
    );
    expect(d.summary).toMatchObject({
      totalPapers: 5,
      accepted: 2,
      rejected: 1,
      underReview: 2,
      acceptanceRate: 66.7,
    });
    expect(d.summary).not.toHaveProperty('conditionallyAccepted');
    // Only the decisions the chair can choose, in their order (no Flag Clear / Conditional / Registered), then the open papers.
    expect(d.decisionBreakdown.map((r) => [r.label, r.count])).toEqual([
      ['Accepted', 2],
      ['Rejected', 1],
      ['Needs Major Work', 1],
      ['No Decision Yet', 1],
    ]);
    expect(
      d.decisionBreakdown.find((r) => r.label === 'No Decision Yet')?.count,
    ).toBe(1);
  });

  it('splits domestic and international by the lead author (corresponding, else first)', () => {
    const d = buildAnalytics(
      [
        paper('1', {
          authors: [author('A', 'India'), author('B', 'France', '', true)],
        }),
        paper('2', { authors: [author('C', 'India'), author('D', 'France')] }),
        paper('3', { authors: [author('E', '')] }),
      ],
      types,
      'India',
    );
    expect(d.summary.domesticPapers).toBe(1);
    expect(d.summary.internationalPapers).toBe(1);
    expect(d.summary.domesticPct).toBe(50);
    expect(d.countries?.unique).toBe(2);
  });

  it('leaves the country figures null when no author gave a country', () => {
    const d = buildAnalytics(
      [paper('1', { authors: [author('A', '')] })],
      types,
      'India',
    );
    expect(d.summary.countries).toBeNull();
    expect(d.summary.domesticPapers).toBeNull();
    expect(d.countries).toBeNull();
    expect(d.region).toBeNull();
  });

  it('counts repeat authors once per paper, by email', () => {
    const d = buildAnalytics(
      [
        paper('1', {
          authors: [author('Asha', 'India'), author('Ravi', 'India')],
        }),
        paper('2', {
          authors: [author('Asha', 'India'), author('Asha', 'India')],
        }),
        paper('3', { authors: [author('Mira', 'India')] }),
      ],
      types,
      'India',
    );
    expect(d.authors).toMatchObject({
      unique: 3,
      repeatAuthors: 1,
      singleAuthorPapers: 2,
      multiAuthorPapers: 1,
      maxSubmissionsByAuthor: 2,
    });
  });

  it('groups one institution written in different ways and counts its papers once', () => {
    const d = buildAnalytics(
      [
        paper('1', {
          outcome: 'accept',
          decisionTypeId: 'd-acc',
          authors: [
            author('A', 'India', 'IIT, Bombay'),
            author('B', 'India', 'iit  bombay'),
          ],
        }),
        paper('2', { authors: [author('C', 'India', 'IIT Delhi')] }),
      ],
      types,
      'India',
    );
    expect(d.institutions?.unique).toBe(2);
    expect(d.institutions?.table[0]).toMatchObject({
      rank: 1,
      submitted: 1,
      accepted: 1,
    });
    expect(d.summary.organizations).toBe(2);
  });

  it('groups countries into regions, with an Other group', () => {
    const d = buildAnalytics(
      [
        paper('1', { authors: [author('A', 'India')] }),
        paper('2', { authors: [author('B', 'Japan')] }),
        paper('3', { authors: [author('C', 'Atlantis')] }),
      ],
      types,
      'India',
      makeRegionLookup([
        { country: 'India', region: 'India' },
        { country: 'Japan', region: 'North Asia' },
      ]),
    );
    const names = d.region?.table.map((r) => r.region) ?? [];
    expect(names).toEqual(
      expect.arrayContaining(['India', 'North Asia', 'Other']),
    );
    expect(d.region?.leadingRegion.sharePct).toBeCloseTo(33.3, 1);
  });

  it('counts submissions per UTC day, with the peak day and a running total', () => {
    const at = (day: string) => new Date(`2026-12-${day}T08:00:00Z`);
    const d = buildAnalytics(
      [
        paper('1', { submittedAt: at('01') }),
        paper('2', { submittedAt: at('03') }),
        paper('3', { submittedAt: at('03') }),
      ],
      types,
      'India',
    );
    expect(d.submissionWindowDays).toBe(3);
    expect(d.submissionsPerDay?.map((x) => x.count)).toEqual([1, 0, 2]);
    expect(d.peakDay).toEqual({ date: '03 Dec 2026', count: 2 });
    expect(d.submissionsOverTime?.map((x) => x.cumulative)).toEqual([1, 3]);
  });

  it('counts keywords without regard to case and keeps the first spelling', () => {
    const d = buildAnalytics(
      [
        paper('1', { keywords: ['AI', 'ai', 'Data'] }),
        paper('2', { keywords: ['ai '] }),
      ],
      types,
      'India',
    );
    expect(d.topKeywords[0]).toEqual({ keyword: 'AI', count: 2 });
    expect(d.keywordStats).toEqual({ listed: 2, unique: 2, mentions: 3 });
  });
});
