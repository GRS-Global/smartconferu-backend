/**
 * Part of seed-analytics-demo.ts (`--bulk`): LOTS of extra made-up data for a demo conference, so the Analytics charts have something to show
 * (a long submission curve with deadline rushes, dozens of countries, hundreds of institutions and authors, many keywords, reviewers with
 * realistic workloads, decisions that follow the reviews). Everything is example.test data; LOCAL database only (the caller checks that).
 *
 *   npm run db:seed:analytics -- --bulk           adds it once to both demo conferences (skips a conference that already has it)
 *   npm run db:seed:analytics -- --bulk --again   removes the earlier bulk data of those two conferences and adds it again
 *
 * The papers of the bulk data are recognised by "(bulk seed data)" in their abstract, so removing them never touches the hand-written ones.
 */
import type postgres from 'postgres';

const MARK = '(bulk seed data)';

// A small deterministic random generator: the same data every run.
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// country, weight (how many authors come from it)
const COUNTRIES: Array<[string, number]> = [
  ['India', 32], ['China', 9], ['United States', 9], ['United Kingdom', 4], ['Germany', 4], ['France', 3], ['Italy', 3], ['Spain', 2], ['Japan', 4], ['South Korea', 3],
  ['Singapore', 2], ['Australia', 3], ['Brazil', 3], ['Nigeria', 3], ['Egypt', 2], ['Turkey', 2], ['Pakistan', 3], ['Bangladesh', 3], ['Sri Lanka', 1], ['Nepal', 1],
  ['Indonesia', 2], ['Malaysia', 2], ['Vietnam', 2], ['Thailand', 2], ['Philippines', 1], ['Russia', 2], ['Kazakhstan', 1], ['Ukraine', 1], ['Poland', 1], ['Netherlands', 2],
  ['Sweden', 1], ['Canada', 3], ['Mexico', 1], ['Argentina', 1], ['Chile', 1], ['Colombia', 1], ['South Africa', 2], ['Kenya', 1], ['Ghana', 1], ['Morocco', 1],
  ['Saudi Arabia', 2], ['United Arab Emirates', 2], ['Iran', 2], ['Israel', 1], ['Portugal', 1], ['Greece', 1], ['Finland', 1], ['New Zealand', 1], ['Tunisia', 1], ['Ethiopia', 1],
  ['', 2], // authors who gave no country
];
const INDIAN_INSTITUTIONS = [
  'IIT Bombay', 'IIT Delhi', 'IIT Madras', 'IIT Kanpur', 'IIT Kharagpur', 'IISc Bangalore', 'NIT Trichy', 'NIT Surat', 'BITS Pilani', 'IIIT Hyderabad', 'Anna University',
  'Jadavpur University', 'VIT Vellore', 'SRM Institute of Science and Technology', 'Amrita Vishwa Vidyapeetham', 'Delhi Technological University', 'Manipal Institute of Technology',
  'Savitribai Phule Pune University', 'Jawaharlal Nehru University', 'IIM Ahmedabad',
];
const institutionsOf = (country: string): string[] =>
  country === 'India'
    ? INDIAN_INSTITUTIONS
    : [`University of ${country}`, `${country} Institute of Technology`, `National University of ${country}`, `${country} Technical University`, `${country} Research Institute`, `Central University of ${country}`];

const FIRST = ['Asha', 'Ravi', 'Meera', 'Kabir', 'Priya', 'Deepak', 'Anita', 'Rohan', 'Sunil', 'Tara', 'John', 'Sarah', 'Mike', 'Nora', 'Emma', 'Oliver', 'Zoe', 'Lena', 'Jonas', 'Marta',
  'Hiro', 'Yuki', 'Wei', 'Li', 'Chen', 'Lucas', 'Camila', 'Chidi', 'Amara', 'Jack', 'Mia', 'Tan', 'Aisha', 'Omar', 'Lina', 'Pierre', 'Sofia', 'Ivan', 'Olga', 'Kofi', 'Fatima', 'Hassan', 'Noor', 'Sana', 'Arjun', 'Neha', 'Vikram', 'Isha', 'Karan', 'Diya'];
const LAST = ['Verma', 'Menon', 'Joshi', 'Shah', 'Nair', 'Iyer', 'Desai', 'Gupta', 'Reddy', 'Bose', 'Carter', 'Lee', 'Brown', 'Hill', 'Clarke', 'Grant', 'Adams', 'Fischer', 'Weber', 'Keller',
  'Tanaka', 'Sato', 'Zhang', 'Na', 'Yu', 'Almeida', 'Souza', 'Okafor', 'Eze', 'Wilson', 'Thompson', 'Ming', 'Rahman', 'Haddad', 'Mansour', 'Dubois', 'Rossi', 'Petrov', 'Ivanova', 'Mensah',
  'Khan', 'Ali', 'Sharma', 'Patel', 'Singh', 'Kapoor', 'Mehta', 'Rao', 'Kulkarni', 'Pillai'];
const KEYWORDS = [
  'Federated Learning', 'Healthcare', 'Privacy', 'IoT', 'Agriculture', 'NLP', 'Explainable AI', 'Fairness', 'Edge Computing', 'TinyML', 'Blockchain', 'Governance', 'Cloud Computing',
  'Sustainability', 'Computer Vision', 'Reinforcement Learning', 'Smart Cities', 'Cybersecurity', 'Time Series', 'Recommender Systems', 'Graph Neural Networks', 'Quantum Computing',
  'Digital Twins', 'Anomaly Detection', 'Large Language Models', 'Speech Recognition', 'Robotics', '5G Networks', 'Smart Grid', 'Medical Imaging', 'Remote Sensing', 'Transfer Learning',
  'Data Mining', 'Optimisation', 'Social Networks', 'Education Technology', 'Autonomous Vehicles', 'Natural Disasters', 'Climate Modelling', 'Genomics', 'Fintech', 'Supply Chain',
  'Human-Computer Interaction', 'Software Engineering', 'Code Generation', 'Differential Privacy', 'Knowledge Graphs', 'Multimodal Learning', 'Energy Efficiency', 'Wearables',
];
const FORMS = ['A Study of', 'Towards', 'Benchmarking', 'Lessons from', 'Scalable Methods for', 'An Empirical View of', 'Rethinking', 'Practical', 'Efficient', 'Robust'];
const THEMES = ['Federated Learning', 'Anomaly Detection', 'Smart Grid Forecasting', 'Medical Image Segmentation', 'Traffic Prediction', 'Crop Disease Detection', 'Fraud Detection',
  'Speech Recognition', 'Energy-Efficient Inference', 'Secure Data Sharing', 'Code Search', 'Climate Modelling', 'Land Record Digitisation', 'Early Warning Systems', 'Edge Analytics'];
const TEXT = 'The paper states a clear problem and the method is easy to follow but the evaluation needs more baselines and a fuller discussion of the limits of the approach, the data and how the results would carry over to other settings in practice.';

export interface BulkOptions {
  slug: string;
  /** How many papers to add. */
  total: number;
  /** The first and last day of the submissions, in days relative to `day(0)` (can be negative). */
  fromDay: number;
  toDay: number;
  /** A finished conference: nearly every paper is decided and every review is in. */
  finished: boolean;
  /** Rounds to save (days relative to day(0)): [name, firstDay, lastDay]. */
  rounds: Array<[string, number, number]>;
  seed: number;
}

export async function seedBulk(q: postgres.Sql, chairId: string, day: (n: number) => Date, o: BulkOptions, again: boolean) {
  const [conf] = await q<{ id: string }[]>`select id from conferences where slug = ${o.slug}`;
  if (!conf) return;
  const [has] = await q<{ n: number }[]>`select count(*)::int as n from submissions where conference_id = ${conf.id} and abstract like ${`%${MARK}%`}`;
  if (has.n > 0 && !again) {
    console.log(`${o.slug}: the bulk data is already there (use --again to replace it).`);
    return;
  }
  if (has.n > 0) {
    await q`delete from submissions where conference_id = ${conf.id} and abstract like ${`%${MARK}%`}`;
    console.log(`${o.slug}: removed the earlier bulk data.`);
  }
  const rand = rng(o.seed);
  const pick = <T>(list: T[]): T => list[Math.floor(rand() * list.length)];
  const now = Date.now();

  // ---- authors: a pool where a few people write many papers (power-law-ish pick) ----
  const weighted: string[] = COUNTRIES.flatMap(([c, w]) => Array<string>(w).fill(c));
  const pool = Array.from({ length: 420 }, (_, i) => {
    const country = pick(weighted);
    const first = FIRST[Math.floor(rand() * FIRST.length)];
    const last = LAST[Math.floor(rand() * LAST.length)];
    const institution = country ? pick(institutionsOf(country)) : '';
    const name = `${first} ${last}`;
    return { name, email: `${first}.${last}.${o.slug.slice(-4)}${i}@example.test`.toLowerCase(), country, institution };
  });
  const pickAuthor = () => pool[Math.floor(Math.pow(rand(), 1.7) * pool.length)];

  // ---- decision types of this conference ----
  const types = await q<{ id: string; label: string }[]>`select id, label from decision_types where conference_id = ${conf.id}`;
  const typeId = (label: string) => types.find((t) => t.label === label)?.id ?? null;

  // ---- submission days: a quiet start, rushes just before the end of each round ----
  const span = o.toDay - o.fromDay + 1;
  const dayWeight = (d: number) => {
    const t = d / Math.max(1, span - 1);
    let w = 0.5 + 2.2 * t * t; // grows towards the end
    for (const [, , last] of o.rounds) if (Math.abs(o.fromDay + d - last) <= 2) w += 4; // deadline rush
    return w;
  };
  const weights = Array.from({ length: span }, (_, d) => dayWeight(d));
  const wsum = weights.reduce((a, b) => a + b, 0);
  const dayOf = () => {
    let r = rand() * wsum;
    for (let d = 0; d < span; d++) { r -= weights[d]; if (r <= 0) return o.fromDay + d; }
    return o.toDay;
  };

  const [{ max }] = await q<{ max: number | null }[]>`select max(paper_no) as max from submissions where conference_id = ${conf.id}`;
  let no = max ?? 0;

  interface Made { id: string; submittedAt: Date; quality: number; outcome: string }
  const made: Made[] = [];
  for (let i = 0; i < o.total; i++) {
    no += 1;
    const quality = rand(); // how good the paper is: decisions and review scores follow it
    const d = dayOf();
    const submittedAt = new Date(day(d).getTime() + Math.floor(rand() * 10 * 3600000));
    if (submittedAt.getTime() > now) submittedAt.setTime(now - 3600000);
    // Decision from quality; an ongoing conference has many undecided papers, most of them the recent ones.
    const decided = o.finished ? rand() < 0.97 : (now - submittedAt.getTime()) / 86400000 > 18 && rand() < 0.7;
    let outcome = 'no_decision';
    let decision: string | null = null;
    if (decided) {
      if (quality > 0.62) { outcome = 'accept'; decision = quality > 0.9 ? 'Conditional Accept' : 'Accepted'; }
      else if (quality > 0.5) { outcome = rand() < 0.5 ? 'revise' : 'waitlist'; }
      else outcome = 'reject';
      if (outcome === 'reject') decision = 'Rejected';
      if (outcome === 'revise') decision = 'Revision';
      if (outcome === 'waitlist') decision = 'Hold';
    } else if (rand() < 0.15) outcome = 'plagiarism_clear';
    const title = `${pick(FORMS)} ${pick(THEMES)} (${o.slug.slice(-4)}-B${no})`;
    const kwCount = 2 + Math.floor(rand() * 3);
    const keywords = [...new Set(Array.from({ length: kwCount }, () => KEYWORDS[Math.floor(Math.pow(rand(), 1.5) * KEYWORDS.length)]))];
    const [paper] = await q<{ id: string }[]>`
      insert into submissions (conference_id, submitter_id, title, abstract, keywords, paper_no, status, outcome, decision_type_id, submitted_at)
      values (${conf.id}, ${chairId}, ${title}, ${`Abstract of "${title}" ${MARK}.`}, ${keywords}::text[], ${no}, 'submitted', ${outcome}, ${decision ? typeId(decision) : null}, ${submittedAt})
      returning id`;
    const n = rand() < 0.12 ? 1 : rand() < 0.5 ? 2 : rand() < 0.8 ? 3 : 4 + Math.floor(rand() * 3);
    const authors = [] as typeof pool;
    while (authors.length < n) { const a = pickAuthor(); if (!authors.includes(a)) authors.push(a); }
    await q`insert into submission_authors ${q(
      authors.map((a, position) => ({ submission_id: paper.id, position, name: a.name, email: a.email, affiliation: a.institution || null, country: a.country || null, is_corresponding: position === 0 })),
    )}`;
    made.push({ id: paper.id, submittedAt, quality, outcome });
  }
  await q`update conferences set next_paper_no = greatest(next_paper_no, ${no + 1}) where id = ${conf.id}`;

  // ---- rounds that cover all those days ----
  const date = (x: Date) => x.toISOString().slice(0, 10);
  const analyticsRounds = o.rounds.map(([name, a, b]) => ({ name, start: date(day(a)), end: date(day(b)) }));
  await q`update conferences set settings = settings || ${{ analyticsRounds } as never}::jsonb where id = ${conf.id}`;

  // ---- reviewers (24 per conference) and their reviews ----
  const reviewers: string[] = [];
  for (let i = 0; i < 24; i++) {
    const first = FIRST[(i * 7 + o.seed) % FIRST.length];
    const last = LAST[(i * 11 + o.seed) % LAST.length];
    const email = `${first}.${last}.rev${o.slug.slice(-4)}${i}@example.test`.toLowerCase();
    let [u] = await q<{ id: string }[]>`select id from users where email = ${email}`;
    if (!u) {
      [u] = await q<{ id: string }[]>`insert into users (email, email_verified_at, is_super_admin) values (${email}, now(), false) returning id`;
      await q`insert into profiles (id, first_name, last_name) values (${u.id}, ${first}, ${last})`;
      await q`insert into profile_details (user_id) values (${u.id})`;
    }
    await q`insert into conference_members (conference_id, user_id, role, status) values (${conf.id}, ${u.id}, 'reviewer', 'active') on conflict do nothing`;
    reviewers.push(u.id);
  }
  // Some reviewers are busy, some are not: a skewed pick.
  const pickReviewer = () => reviewers[Math.floor(Math.pow(rand(), 1.4) * reviewers.length)];
  let assignments = 0;
  let reviewCount = 0;
  const rows: Array<Record<string, unknown>> = [];
  const metas: Array<{ made: Made; status: string; assignedAt: Date; dueAt: Date; submittedAt: Date | null; reviewer: string }> = [];
  for (const m of made) {
    const k = rand() < 0.1 ? 2 : 3;
    const chosen = new Set<string>();
    while (chosen.size < k) chosen.add(pickReviewer());
    for (const reviewer of chosen) {
      const assignedAt = new Date(m.submittedAt.getTime() + (2 + Math.floor(rand() * 5)) * 86400000);
      if (assignedAt.getTime() > now) continue; // not assigned yet
      const dueAt = new Date(assignedAt.getTime() + 21 * 86400000);
      const doneAt = new Date(assignedAt.getTime() + (4 + Math.floor(rand() * 26)) * 86400000);
      const roll = rand();
      let status: string;
      if (roll < 0.08) status = 'declined';
      else if (!o.finished && roll < 0.12) status = 'assigned';
      else if (doneAt.getTime() > now) status = o.finished ? 'submitted' : 'accepted';
      else status = 'submitted';
      metas.push({ made: m, status, assignedAt, dueAt, submittedAt: status === 'submitted' ? (doneAt.getTime() > now ? new Date(now - 86400000) : doneAt) : null, reviewer });
      rows.push({
        submission_id: m.id, reviewer_id: reviewer, status, due_at: dueAt, assigned_by: chairId, assigned_at: assignedAt,
        responded_at: status === 'assigned' ? null : new Date(assignedAt.getTime() + 86400000),
        decline_reason: status === 'declined' ? pick(['Conflict of interest', 'Too busy this month', 'Outside my area', 'Already reviewing too many papers']) : null,
      });
    }
  }
  const CHUNK = 150;
  for (let i = 0; i < rows.length; i += CHUNK) {
    const ids = await q<{ id: string }[]>`insert into review_assignments ${q(rows.slice(i, i + CHUNK))} returning id`;
    assignments += ids.length;
    const revs: Array<Record<string, unknown>> = [];
    ids.forEach((a, j) => {
      const meta = metas[i + j];
      if (meta.status !== 'submitted' || !meta.submittedAt) return;
      // The score follows the paper's quality with some disagreement between reviewers.
      const noise = (rand() - 0.5) * 0.9;
      const score = Math.max(1, Math.min(5, Math.round(1 + (meta.made.quality + noise * 0.6) * 4)));
      const recommendation = score >= 4 ? 'accept' : score === 3 ? 'revise' : 'reject';
      const words = rand() < 0.12 ? 10 + Math.floor(rand() * 30) : 60 + Math.floor(rand() * 140);
      revs.push({
        assignment_id: a.id, submission_id: meta.made.id, reviewer_id: meta.reviewer, score,
        confidence: pick(['high', 'medium', 'medium', 'low']), recommendation,
        comments_to_author: TEXT.split(' ').slice(0, Math.min(words, 45)).join(' '), comments_to_chair: words > 80 ? TEXT : null, status: 'submitted', submitted_at: meta.submittedAt,
      });
    });
    if (revs.length) { await q`insert into reviews ${q(revs)}`; reviewCount += revs.length; }
  }

  // ---- a few "ask for more time" requests ----
  const asked = await q<{ id: string }[]>`
    select ra.id from review_assignments ra join submissions s on s.id = ra.submission_id
    where s.conference_id = ${conf.id} and s.abstract like ${`%${MARK}%`} and ra.status in ('accepted', 'submitted') and random() < 0.07`;
  for (const [i, a] of asked.entries()) {
    const status = o.finished ? (i % 4 === 0 ? 'declined' : 'approved') : ['approved', 'approved', 'declined', 'pending'][i % 4];
    await q`insert into review_extension_requests (assignment_id, requested_date, reason, status, decided_at)
            values (${a.id}, (now() + ${3 + (i % 6)} * interval '1 day')::date, 'Need more time to read the full paper.', ${status}, ${status === 'pending' ? null : new Date()})`;
  }

  console.log(`${o.slug}: added ${o.total} papers, ${assignments} review assignments (${reviewCount} reviews), ${asked.length} extension requests, ${reviewers.length} reviewers.`);
}
