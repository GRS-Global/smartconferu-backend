/**
 * Test data for the chair's Plagiarism Check page, for the LOCAL development database only (npm run db:serve).
 *
 *   node scripts/seed-plagiarism-demo.ts                      gives the papers of "demo-analytics-2027" that have no screening yet a cleared Initial Check
 *   node scripts/seed-plagiarism-demo.ts --conference=<slug>  the same for another conference
 *   node scripts/seed-plagiarism-demo.ts --count=<n>          how many papers (default 11)
 *
 * It only touches papers that are submitted, have no decision, no reviewers and an empty screening record (so nothing the chair already did is
 * changed, and running it again finds nothing more to do). Each gets an Initial Check "passed" on version 1, and the papers are spread over the
 * Plagiarism Check decisions: not decided (some with iThenticate figures, some without), Clear (one of them already emailed), Hold, Revision and Reject.
 * No file is stored: the figures are written straight into the record. It refuses any database that is not on this machine.
 */
import postgres from 'postgres';

const arg = (name: string) =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=')[1];
const SLUG = arg('conference') ?? 'demo-analytics-2027';
const COUNT = Math.max(1, Number(arg('count') ?? 11));
const URL_ =
  process.env.DATABASE_URL ?? 'postgres://postgres@127.0.0.1:54329/postgres';
const host = new URL(URL_).hostname;
if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host)) {
  console.error(
    `Refusing to seed ${host}: this script only writes to a database on this machine.`,
  );
  process.exit(1);
}

const sql = postgres(URL_, { max: 1 });
const day = (offset: number) =>
  new Date(Date.now() + offset * 86_400_000).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
const BY = 'Conference Chair';

type Kind = 'pending' | 'clear' | 'hold' | 'revision' | 'reject';
interface Plan {
  kind: Kind;
  /** iThenticate figures (similarity %, AI %), or none. */
  figures?: [number, number];
  emailed?: boolean;
}
// What the papers get, in paper-number order.
const PLANS: Plan[] = [
  { kind: 'pending', figures: [6, 2] },
  { kind: 'pending', figures: [11, 0] },
  { kind: 'pending', figures: [23, 4] },
  { kind: 'pending', figures: [4, 1] },
  { kind: 'pending' },
  { kind: 'pending' },
  { kind: 'clear', figures: [5, 1], emailed: true },
  { kind: 'clear', figures: [8, 3] },
  { kind: 'hold', figures: [17, 9] },
  { kind: 'revision', figures: [31, 6] },
  { kind: 'reject', figures: [58, 41] },
];

try {
  const [conference] = await sql<{ id: string }[]>`
    select id from conferences where slug = ${SLUG}`;
  if (!conference) {
    console.error(`No conference "${SLUG}" in this database.`);
    process.exit(1);
  }
  const [chair] = await sql<{ user_id: string }[]>`
    select user_id from conference_members
    where conference_id = ${conference.id} and role = 'chair' and status = 'active' and user_id is not null
    limit 1`;
  const papers = await sql<{ id: string; paper_no: number }[]>`
    select s.id, s.paper_no from submissions s
    where s.conference_id = ${conference.id}
      and s.status = 'submitted' and s.outcome = 'no_decision'
      and s.screening::text = '{}'
      and not exists (select 1 from review_assignments r where r.submission_id = s.id)
      and not exists (select 1 from pending_review_assignments p where p.submission_id = s.id)
    order by s.paper_no
    limit ${COUNT}`;
  if (papers.length === 0) {
    console.log(
      `Nothing to do: no paper of "${SLUG}" is waiting without screening, reviewers or a decision.`,
    );
  }
  let n = 0;
  for (const paper of papers) {
    const plan = PLANS[n % PLANS.length];
    n += 1;
    const check = {
      decision: 'passed',
      passed: true,
      at: day(-3),
      by: BY,
      pages: '8',
      column: 'double',
      english: true,
      editable: true,
      comment: '',
      edited: {},
      emailedAt: null,
      chairSet: true,
      ...(chair ? { decidedBy: chair.user_id } : {}),
    };
    const record: Record<string, unknown> = { check };
    if (plan.figures) {
      record.report = {
        similarity: plan.figures[0],
        ai: plan.figures[1],
        similarityLabel: '',
        aiLabel: '',
        aiParaphrased: null,
        at: day(-2),
        by: BY,
      };
    }
    if (plan.kind !== 'pending') {
      const problem =
        plan.kind === 'reject'
          ? 'The paper contains too much overlapping or AI-generated text to be accepted.'
          : 'Some passages overlap with existing sources and need to be rewritten or properly cited.';
      record.outcome = {
        kind: plan.kind,
        reasons:
          plan.kind === 'revision' || plan.kind === 'reject' ? [problem] : [],
        note: '',
        at: day(-1),
        by: BY,
        emailedAt: plan.emailed ? day(0) : null,
        ...(plan.kind === 'revision' ? { deadline: day(10) } : {}),
        ...(plan.kind === 'revision' || plan.kind === 'reject'
          ? { shareReport: false }
          : {}),
      };
    }
    await sql`update submissions set screening = ${sql.json({ 1: record } as never)} where id = ${paper.id}`;
    // The chair's screening actions need a paper file to point at (the app refuses "no file to screen yet"), so give the paper a small placeholder (named .demo, not .pdf, so the AI backlog job skips it instead of failing on a file that is not in storage)
    // file record when it has none. Nothing is written to file storage: opening or downloading it will show "not found".
    await sql`
      insert into submission_files (submission_id, kind, version, storage_path, file_name, size_bytes, uploaded_by)
      select s.id, 'paper', 1, 'seed-demo/' || s.id || '/paper-v1.demo', 'paper-v1.demo', 0, s.submitter_id
      from submissions s
      where s.id = ${paper.id} and s.submitter_id is not null
        and not exists (select 1 from submission_files f where f.submission_id = s.id and f.kind <> 'supplementary')`;
    console.log(
      `paper #${paper.paper_no}: initial check passed, plagiarism ${plan.kind}${plan.figures ? ` (${plan.figures[0]}% / ${plan.figures[1]}%)` : ''}${plan.emailed ? ', author told' : ''}`,
    );
  }
  console.log(
    `Done: ${papers.length} paper${papers.length === 1 ? '' : 's'} of "${SLUG}".`,
  );
} finally {
  await sql.end();
}
