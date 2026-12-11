/**
 * Test data for the chair's Analytics page, for the LOCAL development database only (npm run db:serve).
 *
 *   npm run db:seed:analytics            adds the demo conference (does nothing if it is already there)
 *   npm run db:seed:analytics -- --fresh deletes that one conference (and only that one) and adds it again
 *   npm run db:seed:analytics -- --chair=someone@example.com   makes that EXISTING account (sign up first) the chair instead of chair@example.test;
 *                                its password is not touched
 *
 * Adds a separate chair account (chair@example.test) and one conference, "demo-analytics-2027", that it chairs, with 14 submitted papers
 * (+ 1 draft and 1 withdrawn paper that the Analytics page must leave out) from several countries, institutions and decisions,
 * submitted over twelve days. The super admin stays the dev account of serve-local-db.ts (dev@example.test): the two are different people. All names, emails and titles are made up (example.test addresses): no email is ever sent to them.
 * It also fills in EVERY conference setting (details, dates, areas and topics, tracks, submission types, policies, review limits and timeline,
 * decision labels) so the chair workspace is not locked by the setup checklist. Run it again on an existing demo conference and it just fills the
 * settings in again (only the keys it owns are overwritten).
 * It also adds five reviewers with review assignments and reviews (seed-analytics-reviews.ts) for the Review tab, once per conference.
 * `--bulk` (and `--again` to replace it) adds hundreds of extra papers, authors and reviews to both conferences (seed-analytics-bulk.ts) for the charts.
 * It also adds last year's edition (demo-analytics-2026, seed-analytics-previous.ts: bigger, finished, other countries and decisions) for the Compare tab.
 * It refuses to run against any database that is not on this machine.
 */
import { randomUUID } from 'node:crypto';
import { hash } from '@node-rs/argon2';
import postgres from 'postgres';
import { seedReviews } from './seed-analytics-reviews.ts';
import { seedPreviousEdition } from './seed-analytics-previous.ts';
import { seedBulk } from './seed-analytics-bulk.ts';

const SLUG = 'demo-analytics-2027';
const CHAIR = {
  id: '00000000-0000-4000-8000-000000000002',
  email: 'chair@example.test',
  password: 'smartconferu-chair',
};
const URL_ =
  process.env.DATABASE_URL ?? 'postgres://postgres@127.0.0.1:54329/postgres';
const host = new URL(URL_).hostname;
if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host)) {
  console.error(
    `Refusing to seed ${host}: this script only writes to a database on this machine.`,
  );
  process.exit(1);
}

type Outcome =
  | 'no_decision'
  | 'accept'
  | 'reject'
  | 'revise'
  | 'waitlist'
  | 'plagiarism_clear'
  | 'registered';
type Author = [name: string, country: string, affiliation: string];
interface Paper {
  title: string;
  /** Days after the first submission day. */
  day: number;
  outcome: Outcome;
  /** "acc" = the Accepted decision type, "rej" = Rejected. */
  decision?: 'acc' | 'rej';
  status?: 'submitted' | 'draft' | 'withdrawn';
  keywords: string[];
  authors: Author[];
}

// The first author of each paper is its corresponding author. Asha Verma is on three papers (a repeat author); "IIT Bombay" is written three ways.
const PAPERS: Paper[] = [
  { title: 'Federated Learning for Rural Health Records', day: 0, outcome: 'accept', decision: 'acc', keywords: ['Federated Learning', 'Healthcare', 'Privacy'], authors: [['Asha Verma', 'India', 'IIT Bombay'], ['Ravi Menon', 'India', 'IIT Bombay']] },
  { title: 'Low-Cost Soil Sensors with LoRa', day: 1, outcome: 'accept', decision: 'acc', keywords: ['IoT', 'Agriculture', 'LoRa'], authors: [['Meera Joshi', 'India', 'IIT Delhi']] },
  { title: 'A Survey of Graph Neural Networks in Chemistry', day: 1, outcome: 'reject', decision: 'rej', keywords: ['Graph Neural Networks', 'Chemistry', 'Survey'], authors: [['John Carter', 'United States', 'MIT'], ['Lena Fischer', 'Germany', 'TU Munich']] },
  { title: 'Explainable AI for Loan Approval', day: 2, outcome: 'accept', decision: 'acc', keywords: ['Explainable AI', 'Finance', 'Fairness'], authors: [['Asha Verma', 'India', 'iit  bombay'], ['Kabir Shah', 'India', 'NIT Surat']] },
  { title: 'Quantum Annealing for Vehicle Routing', day: 3, outcome: 'reject', decision: 'rej', keywords: ['Quantum Computing', 'Optimisation'], authors: [['Hiro Tanaka', 'Japan', 'Kyoto University']] },
  { title: 'Edge Inference on Microcontrollers', day: 4, outcome: 'revise', keywords: ['TinyML', 'Edge Computing', 'IoT'], authors: [['Wei Zhang', 'China', 'Tsinghua University'], ['Li Na', 'China', 'Tsinghua University']] },
  { title: 'Digital Public Infrastructure and Inclusion', day: 5, outcome: 'accept', decision: 'acc', keywords: ['Digital Inclusion', 'Policy'], authors: [['Priya Nair', 'India', 'IIM Ahmedabad']] },
  { title: 'Detecting Misinformation in Regional Languages', day: 5, outcome: 'waitlist', keywords: ['NLP', 'Misinformation', 'Low-resource Languages'], authors: [['Chidi Okafor', 'Nigeria', 'University of Lagos']] },
  { title: 'Carbon-Aware Scheduling in Cloud Data Centres', day: 5, outcome: 'no_decision', keywords: ['Cloud Computing', 'Sustainability'], authors: [['Emma Clarke', 'United Kingdom', 'University of Edinburgh'], ['Arjun Rao', 'India', 'I.I.T. Bombay']] },
  { title: 'Satellite Imagery for Crop Yield Estimation', day: 7, outcome: 'plagiarism_clear', keywords: ['Remote Sensing', 'Agriculture', 'Deep Learning'], authors: [['Lucas Almeida', 'Brazil', 'University of Sao Paulo']] },
  { title: 'Blockchain Land Records: A Field Study', day: 8, outcome: 'no_decision', keywords: ['Blockchain', 'Governance'], authors: [['Sneha Kulkarni', 'India', 'IIT Delhi'], ['Asha Verma', 'India', 'IIT Bombay']] },
  { title: 'Differential Privacy in Census Releases', day: 9, outcome: 'no_decision', keywords: ['Privacy', 'Statistics'], authors: [['Sarah Lee', 'United States', 'Stanford University']] },
  { title: 'Conversational Agents for Farmer Advisory', day: 10, outcome: 'accept', decision: 'acc', keywords: ['Chatbots', 'Agriculture', 'NLP'], authors: [['Deepak Iyer', 'India', 'IISc Bangalore'], ['Farah Khan', '', 'IISc Bangalore']] },
  { title: 'Anonymous Position Paper (no country given)', day: 11, outcome: 'no_decision', keywords: ['Policy'], authors: [['Sam Unknown', '', '']] },
  // These two must NOT be counted: a draft was never sent, a withdrawn paper is out of the conference.
  { title: 'Unfinished Draft', day: 6, outcome: 'no_decision', status: 'draft', keywords: ['Draft'], authors: [['Draft Author', 'Peru', 'Universidad de Lima']] },
  { title: 'Withdrawn Submission', day: 6, outcome: 'no_decision', status: 'withdrawn', keywords: ['Withdrawn'], authors: [['Gone Author', 'Chile', 'Universidad de Chile']] },
];

/** Every setting of the demo conference, filled with made-up values. Dates are relative to the first paper (two weeks ago). */
async function fillSettings(q: postgres.Sql, id: string, day: (n: number) => Date, date: (d: Date) => string) {
  const details = {
    timezone: 'India | GMT +05:30',
    abstractDeadline: date(day(10)),
    summary: 'A test conference on applied computing: AI, IoT and data science for public good.',
    summaryAuto: false,
    language: 'English',
    topics: ['Federated Learning', 'Explainable AI', 'TinyML and Edge Computing', 'Natural Language Processing', 'Privacy-Preserving Machine Learning', 'Remote Sensing and Agriculture'],
    address: 'Bandra Kurla Complex, Mumbai',
    postalCode: '400051',
    lat: 19.0596,
    lng: 72.8656,
  };
  const settings = {
    // Analytics > Submissions > Rounds: three periods that follow each other over the days the papers came in (inclusive days).
    analyticsRounds: [
      { name: 'Early Bird', start: date(day(0)), end: date(day(4)) },
      { name: 'Regular', start: date(day(5)), end: date(day(9)) },
      { name: 'Extended', start: date(day(10)), end: date(day(20)) },
    ],
    tracks: [
      ['Artificial Intelligence and Machine Learning', 'Learning methods, models and their evaluation.'],
      ['Internet of Things and Edge Computing', 'Sensors, devices, networks and on-device inference.'],
      ['Data Science and Analytics', 'Data engineering, statistics and decision support.'],
      ['Security, Privacy and Trust', 'Privacy-preserving computation, fairness and governance.'],
      ['Applications for Society', 'Health, agriculture, finance and public services.'],
    ].map(([name, description]) => ({ id: randomUUID(), name, description })),
    presentationTypes: ['Paper Presentation', 'Poster Presentation', 'Virtual Presentation'],
    reviewTimeline: { opensAt: date(day(21)), closesAt: date(day(40)), reviewDays: 14, reminder1Enabled: true, reminder1Days: 3, reminder2Enabled: true, reminder2Days: 0 },
    reviewLimits: { reviewersPerPaper: 3, maxPapersPerReviewer: 5 },
    submissionPolicy: { accepting: true, opensAt: date(day(-3)), allowUpdates: true, allowMultiple: true, editAfterAccept: false, idFormat: 'numeric', startNumber: null, maxSubmissions: 200, maxPerAuthor: 3, tracksOn: true, typesOn: true },
    reviewPolicy: { abstractFirst: true, presenterRequired: true, shareResults: true, hiddenFields: [], sameReviewersForRevision: false },
    screeningReminders: {
      initialCheck: { reminder1Enabled: true, reminder1Days: 3, reminder2Enabled: true, reminder2Days: 0 },
      plagiarism: { reminder1Enabled: true, reminder1Days: 3, reminder2Enabled: true, reminder2Days: 0 },
    },
  };
  await q`
    update conferences set
      about = ${'The Demo Conference on Applied Computing 2027 brings together researchers and practitioners working on artificial intelligence, the Internet of Things and data science. It welcomes full papers, short papers and posters on methods, systems and real-world deployments, with a focus on work that serves public needs such as health, agriculture and finance. (Test data.)'},
      web_page = 'https://demo-analytics-2027.example.test',
      contact_email = 'chairs@demo-analytics-2027.example.test',
      primary_area = 'Computer Science & AI',
      secondary_area = 'Machine Learning & Deep Learning',
      mode = 'in_person', venue = 'Jio World Convention Centre', city = 'Mumbai', state = 'Maharashtra', country = 'India',
      start_date = ${date(day(60))}, end_date = ${date(day(62))},
      submission_deadline = ${day(20)}, review_deadline = ${day(40)}, notification_date = ${date(day(45))}, camera_ready_deadline = ${day(55)},
      registration_deadline = ${date(day(52))},
      registration_url = 'https://demo-analytics-2027.example.test/register',
      participant_registration_url = 'https://demo-analytics-2027.example.test/attend',
      currency = 'INR', review_mode = 'double_blind',
      details = details || ${details as never}::jsonb,
      settings = settings || ${settings as never}::jsonb
    where id = ${id}`;

  // Decision labels: what authors are told, and the two outcomes the first seed did not have.
  const labels: Array<[string, string, string, 'accept' | 'reject' | 'revise' | 'waitlist', number, string]> = [
    ['Accepted', '#16A34A', 'Accepted', 'accept', 0, 'Your paper is accepted.'],
    ['Rejected', '#DC2626', 'Rejected', 'reject', 1, 'Your paper was not accepted.'],
    ['Revision', '#2563EB', 'Revise', 'revise', 2, 'Please revise your paper and send it again.'],
    ['Hold', '#64748B', 'Waitlist', 'waitlist', 3, 'Your paper is on the waiting list.'],
  ];
  for (const [label, color, , outcome, position, authorLabel] of labels) {
    const [row] = await q<{ id: string }[]>`select id from decision_types where conference_id = ${id} and label = ${label}`;
    if (row) await q`update decision_types set author_label = ${authorLabel}, position = ${position} where id = ${row.id}`;
    else await q`insert into decision_types (conference_id, label, color, outcome, position, author_label) values (${id}, ${label}, ${color}, ${outcome}, ${position}, ${authorLabel})`;
  }
}

/** `--bulk`: a lot more papers, authors and reviews in BOTH demo conferences, so the charts have a long curve and many countries to show. */
async function maybeBulk(q: postgres.Sql, chairId: string, day: (n: number) => Date) {
  if (!process.argv.includes('--bulk')) return;
  const again = process.argv.includes('--again');
  await seedBulk(q, chairId, day, {
    slug: SLUG, total: 320, fromDay: -75, toDay: 13, finished: false, seed: 7,
    rounds: [['Early Bird', -75, -46], ['Regular', -45, -16], ['Extended', -15, 20]],
  }, again);
  const first = new Date();
  first.setUTCHours(9, 30, 0, 0);
  first.setUTCDate(first.getUTCDate() - 400); // the same "day 0" as last year's edition (seed-analytics-previous.ts)
  await seedBulk(q, chairId, (n) => new Date(first.getTime() + n * 86400000), {
    slug: 'demo-analytics-2026', total: 420, fromDay: -30, toDay: 40, finished: true, seed: 11,
    rounds: [['Early Bird', -30, 4], ['Regular', 5, 24], ['Extended', 25, 40]],
  }, again);
}

const chairArg = process.argv.find((a) => a.startsWith('--chair='))?.slice('--chair='.length).trim().toLowerCase();

const sql = postgres(URL_, { max: 1, onnotice: () => undefined });
try {
  const [dev] = await sql<{ id: string }[]>`select id from users where email = 'dev@example.test'`;
  if (!dev) {
    console.error(
      'The dev account (dev@example.test) is not in this database. Start it with `npm run db:serve` first.',
    );
    process.exit(1);
  }

  // The chair: an existing account named with --chair=<email> (its password stays as it is), else the demo chair account, made once.
  let chairId: string;
  if (chairArg) {
    const [own] = await sql<{ id: string; super: boolean }[]>`select id, is_super_admin as super from users where lower(email) = ${chairArg}`;
    if (!own) {
      console.error(`There is no account ${chairArg} in this database. Sign up with it first, then run this again.`);
      process.exit(1);
    }
    if (own.super) console.log('Note: that account is also a super admin.');
    chairId = own.id;
  } else {
    const [demo] = await sql<{ id: string }[]>`select id from users where email = ${CHAIR.email}`;
    if (!demo) {
      const passwordHash = await hash(CHAIR.password);
      await sql.begin(async (tx) => {
        await tx`insert into users (id, email, password_hash, email_verified_at, is_super_admin) values (${CHAIR.id}, ${CHAIR.email}, ${passwordHash}, now(), false)`;
        await tx`insert into profiles (id, first_name, last_name) values (${CHAIR.id}, 'Demo', 'Chair')`;
        await tx`insert into profile_details (user_id) values (${CHAIR.id})`;
      });
      console.log(`Added the chair account ${CHAIR.email}.`);
    }
    chairId = demo?.id ?? CHAIR.id;
  }

  const first = new Date();
  first.setUTCHours(9, 30, 0, 0);
  first.setUTCDate(first.getUTCDate() - 14); // the first paper came in two weeks ago
  const day = (n: number) => new Date(first.getTime() + n * 86400000);
  const date = (d: Date) => d.toISOString().slice(0, 10);

  const [existing] = await sql<{ id: string }[]>`select id from conferences where slug = ${SLUG}`;
  if (existing && process.argv.includes('--fresh')) {
    await sql`delete from conferences where id = ${existing.id}`;
    console.log('Removed the old demo conference.');
  } else if (existing) {
    if (chairArg) {
      // --chair on an existing demo: make that account a chair of both editions too.
      await sql`insert into conference_members (conference_id, user_id, role, status)
        select c.id, ${chairId}, 'chair', 'active' from conferences c
        where c.slug in (${SLUG}, 'demo-analytics-2026')
          and not exists (select 1 from conference_members m where m.conference_id = c.id and m.user_id = ${chairId} and m.role = 'chair')`;
      console.log(`${chairArg} is a chair of the demo conferences.`);
    }
    await fillSettings(sql, existing.id, day, date);
    await seedReviews(sql, existing.id, chairId, day);
    await seedPreviousEdition(sql, chairId, false);
    await maybeBulk(sql, chairId, day);
    console.log(
      `The demo conference is already there (slug ${SLUG}): its papers were left as they are and all its settings were filled in. Use --fresh to add everything again.`,
    );
    process.exit(0);
  }

  let confId = '';
  await sql.begin(async (tx) => {
    const [conf] = await tx<{ id: string }[]>`
      insert into conferences (slug, acronym, title, about, mode, city, country, start_date, end_date, submission_deadline, review_mode, status, created_by, next_paper_no)
      values (${SLUG}, 'DEMO 2027', 'Demo Conference on Applied Computing 2027', 'Test conference for the Analytics page (seed data).',
              'in_person', 'Mumbai', 'India', ${date(day(60))}, ${date(day(62))}, ${day(20)}, 'double_blind', 'active', ${chairId}, ${PAPERS.length + 1})
      returning id`;
    confId = conf.id;
    await tx`insert into conference_members (conference_id, user_id, role, status) values (${conf.id}, ${chairId}, 'chair', 'active')`;

    const types: Record<'acc' | 'rej', string> = { acc: '', rej: '' };
    const defs = [
      ['acc', 'Accepted', '#16A34A', 'accept', 0],
      ['rej', 'Rejected', '#DC2626', 'reject', 1],
    ] as const;
    for (const [key, label, color, outcome, position] of defs) {
      const [row] = await tx<{ id: string }[]>`
        insert into decision_types (conference_id, label, color, outcome, position)
        values (${conf.id}, ${label}, ${color}, ${outcome}, ${position}) returning id`;
      types[key] = row.id;
    }

    let no = 0;
    for (const p of PAPERS) {
      no += 1;
      const status = p.status ?? 'submitted';
      const [paper] = await tx<{ id: string }[]>`
        insert into submissions (conference_id, submitter_id, title, abstract, keywords, paper_no, status, outcome, decision_type_id, submitted_at, withdrawn_at, withdrawn_by)
        values (${conf.id}, ${chairId}, ${p.title}, ${`Abstract of "${p.title}" (seed data).`}, ${p.keywords}::text[], ${no}, ${status}, ${p.outcome},
                ${p.decision ? types[p.decision] : null}, ${day(p.day)}, ${status === 'withdrawn' ? day(p.day + 1) : null}, ${status === 'withdrawn' ? 'author' : null})
        returning id`;
      let position = 0;
      for (const [name, country, affiliation] of p.authors) {
        const email = `${name.toLowerCase().replace(/[^a-z]+/g, '.')}@example.test`;
        await tx`
          insert into submission_authors (submission_id, position, name, email, affiliation, country, is_corresponding)
          values (${paper.id}, ${position}, ${name}, ${email}, ${affiliation || null}, ${country || null}, ${position === 0})`;
        position += 1;
      }
    }
  });

  await fillSettings(sql, confId, day, date);
  await seedReviews(sql, confId, chairId, day);
  await seedPreviousEdition(sql, chairId, process.argv.includes('--fresh'));
  await maybeBulk(sql, chairId, day);
  console.log(
    `Added the demo conference: ${PAPERS.length} papers (${PAPERS.filter((p) => (p.status ?? 'submitted') === 'submitted').length} submitted).\n` +
      `Chair:        ${chairArg ?? `${CHAIR.email} / ${CHAIR.password}`}  ->  /chair/${SLUG}/analytics
` +
      'Super admin:  dev@example.test / smartconferu-dev',
  );
} finally {
  await sql.end();
}
