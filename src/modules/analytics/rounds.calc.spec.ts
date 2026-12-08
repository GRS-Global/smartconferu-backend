import { buildRounds, roundsProblem } from './rounds.calc.js';

const at = (d: string) => new Date(`${d}T23:30:00Z`);
const paper = (
  d: string | null,
  o: Partial<{
    accepted: boolean;
    rejected: boolean;
    domestic: boolean | null;
  }> = {},
) => ({
  submittedAt: d ? at(d) : null,
  accepted: false,
  rejected: false,
  domestic: null as boolean | null,
  ...o,
});

describe('buildRounds', () => {
  const defs = [
    { name: 'Regular', start: '2026-09-12', end: '2026-10-08' },
    { name: 'Early Bird', start: '2026-08-01', end: '2026-09-11' },
  ];
  it('is null when there are no rounds', () => {
    expect(buildRounds([paper('2026-08-02')], [])).toBeNull();
  });
  it('puts each paper in the round of its UTC day (both end days included), sorted by start', () => {
    const out = buildRounds(
      [
        paper('2026-08-01', { accepted: true, domestic: true }),
        paper('2026-09-11', { rejected: true, domestic: false }),
        paper('2026-09-12', { accepted: true, domestic: false }),
        paper('2026-10-09'),
        paper(null),
      ],
      defs,
    )!;
    expect(out.rows.map((r) => r.name)).toEqual(['Early Bird', 'Regular']);
    expect(out.rows[0]).toMatchObject({
      days: 41,
      total: 2,
      accepted: 1,
      rejected: 1,
      domestic: 1,
      international: 1,
      acceptanceRate: 50,
    });
    expect(out.rows[1]).toMatchObject({
      days: 26,
      total: 1,
      accepted: 1,
      international: 1,
      acceptanceRate: 100,
    });
    expect(out.outside).toBe(1);
  });
});

describe('roundsProblem', () => {
  const r = (name: string, start: string, end: string) => ({
    name,
    start,
    end,
  });
  it('accepts rounds that follow each other', () => {
    expect(
      roundsProblem([
        r('A', '2026-08-01', '2026-08-10'),
        r('B', '2026-08-11', '2026-08-20'),
      ]),
    ).toBeNull();
  });
  it('refuses overlap, a reversed round, a bad date and a repeated name', () => {
    expect(
      roundsProblem([
        r('A', '2026-08-01', '2026-08-10'),
        r('B', '2026-08-10', '2026-08-20'),
      ]),
    ).toMatch(/overlap/);
    expect(roundsProblem([r('A', '2026-08-10', '2026-08-01')])).toMatch(
      /ends before/,
    );
    expect(roundsProblem([r('A', '2026-13-45', '2026-08-01')])).toMatch(
      /not valid/,
    );
    expect(
      roundsProblem([
        r('A', '2026-08-01', '2026-08-02'),
        r('a', '2026-09-01', '2026-09-02'),
      ]),
    ).toMatch(/Two rounds/);
  });
});
