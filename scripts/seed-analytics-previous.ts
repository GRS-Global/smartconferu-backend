/**
 * Part of seed-analytics-demo.ts: LAST YEAR'S edition of the demo conference ("demo-analytics-2026", same chair), so the Compare tab of the
 * Analytics page has a second conference to line up with "demo-analytics-2027". It is finished: its papers came in about 13 months ago, every
 * decision is made and every review is in. It is bigger and more international than the 2027 one on purpose, with different acceptance, authors,
 * countries and keywords, so the comparison shows real differences. All names, emails and titles are made up (example.test); LOCAL database only
 * (the caller checks that). Runs once; `--fresh` of the main script removes it and adds it again.
 */
import type postgres from 'postgres';
import { randomUUID } from 'node:crypto';
import { seedReviews } from './seed-analytics-reviews.ts';

export const PREVIOUS_SLUG = 'demo-analytics-2026';

type Author = [name: string, country: string, affiliation: string];
// Some of these also author papers of the 2027 edition (repeat authors across the two years); "iit bombay" is written the same way on purpose.
const POOL: Author[] = [
  ['Asha Verma', 'India', 'IIT Bombay'], ['Ravi Menon', 'India', 'IIT Bombay'], ['Meera Joshi', 'India', 'IIT Delhi'], ['Kabir Shah', 'India', 'NIT Surat'],
  ['Priya Nair', 'India', 'IIM Ahmedabad'], ['Deepak Iyer', 'India', 'IISc Bangalore'], ['Anita Desai', 'India', 'IIT Madras'], ['Rohan Gupta', 'India', 'BITS Pilani'],
  ['Sunil Reddy', 'India', 'IIIT Hyderabad'], ['Tara Bose', 'India', 'Jadavpur University'],
  ['John Carter', 'United States', 'MIT'], ['Sarah Lee', 'United States', 'Stanford University'], ['Mike Brown', 'United States', 'Carnegie Mellon University'], ['Nora Hill', 'United States', 'MIT'],
  ['Emma Clarke', 'United Kingdom', 'University of Edinburgh'], ['Oliver Grant', 'United Kingdom', 'University of Oxford'], ['Zoe Adams', 'United Kingdom', 'Imperial College London'],
  ['Lena Fischer', 'Germany', 'TU Munich'], ['Jonas Weber', 'Germany', 'RWTH Aachen'], ['Marta Keller', 'Germany', 'TU Munich'],
  ['Hiro Tanaka', 'Japan', 'Kyoto University'], ['Yuki Sato', 'Japan', 'University of Tokyo'],
  ['Wei Zhang', 'China', 'Tsinghua University'], ['Li Na', 'China', 'Tsinghua University'], ['Chen Yu', 'China', 'Zhejiang University'],
  ['Lucas Almeida', 'Brazil', 'University of Sao Paulo'], ['Camila Souza', 'Brazil', 'UNICAMP'],
  ['Chidi Okafor', 'Nigeria', 'University of Lagos'], ['Amara Eze', 'Nigeria', 'University of Ibadan'],
  ['Jack Wilson', 'Australia', 'University of Melbourne'], ['Mia Thompson', 'Australia', 'University of Sydney'],
  ['Tan Wei Ming', 'Singapore', 'NUS'], ['Aisha Rahman', 'Singapore', 'NTU'],
  ['Omar Haddad', 'United Arab Emirates', 'Khalifa University'], ['Lina Mansour', 'Egypt', 'Cairo University'],
  ['Pierre Dubois', 'France', 'Sorbonne University'], ['Sofia Rossi', 'Italy', 'Politecnico di Milano'],
  ['Sam Unknown', '', ''],
];
const KEYWORDS = [
  'Federated Learning', 'Healthcare', 'Privacy', 'IoT', 'Agriculture', 'NLP', 'Explainable AI', 'Fairness', 'Edge Computing', 'TinyML', 'Blockchain', 'Governance',
  'Cloud Computing', 'Sustainability', 'Computer Vision', 'Reinforcement Learning', 'Smart Cities', 'Cybersecurity', 'Time Series', 'Recommender Systems',
];
const THEMES = [
  'Federated Learning', 'Anomaly Detection', 'Smart Grid Forecasting', 'Medical Image Segmentation', 'Traffic Prediction', 'Crop Disease Detection', 'Fraud Detection',
  'Speech Recognition', 'Energy-Efficient Inference', 'Secure Data Sharing', 'Code Search', 'Climate Modelling',
];
const FORMS = ['A Study of', 'Towards', 'Benchmarking', 'Lessons from', 'Scalable Methods for', 'An Empirical View of'];
// Outcome of paper i: 11 accepted (2 of them conditional), 8 rejected, 2 asked to revise, 1 waitlisted, 2 undecided.
const OUTCOMES: Array<['accept' | 'reject' | 'revise' | 'waitlist' | 'no_decision', 'acc' | 'cond' | 'rej' | null]> = [
  ['accept', 'acc'], ['reject', 'rej'], ['accept', 'acc'], ['reject', 'rej'], ['accept', 'cond'], ['accept', 'acc'], ['reject', 'rej'], ['revise', null],
  ['accept', 'acc'], ['reject', 'rej'], ['accept', 'acc'], ['waitlist', null], ['reject', 'rej'], ['accept', 'cond'], ['accept', 'acc'], ['reject', 'rej'],
  ['accept', 'acc'], ['revise', null], ['reject', 'rej'], ['accept', 'acc'], ['accept', 'acc'], ['no_decision', null], ['reject', 'rej'], ['no_decision', null],
];

interface Row { title: string; day: number; outcome: string; decision: 'acc' | 'cond' | 'rej' | null; status: string; keywords: string[]; authors: Author[] }
const papers = (): Row[] => {
  const out: Row[] = OUTCOMES.map(([outcome, decision], i) => {
    const count = i % 4 === 0 ? 3 : i % 3 === 0 ? 1 : 2;
    const authors: Author[] = [];
    for (let k = 0; authors.length < count; k++) {
      const a = POOL[(i * 7 + k * 5 + (k ? 3 : 0)) % POOL.length];
      if (!authors.includes(a)) authors.push(a);
    }
    return {
      title: `${FORMS[i % FORMS.length]} ${THEMES[(i * 5) % THEMES.length]} (2026-${i + 1})`,
      // Early days are busy (an early-bird rush), a second bump at the deadline.
      day: i < 9 ? i : i < 16 ? 10 + (i - 9) * 2 : 26 + (i - 16),
      outcome, decision, status: 'submitted',
      keywords: [KEYWORDS[(i * 3) % KEYWORDS.length], KEYWORDS[(i * 3 + 7) % KEYWORDS.length], ...(i % 3 === 0 ? [KEYWORDS[(i + 11) % KEYWORDS.length]] : [])],
      authors,
    };
  });
  // Like the 2027 data: a draft and a withdrawn paper that the Analytics page must leave out.
  out.push({ title: 'Unfinished Draft 2026', day: 5, outcome: 'no_decision', decision: null, status: 'draft', keywords: ['Draft'], authors: [['Draft Author', 'Peru', 'Universidad de Lima']] });
  out.push({ title: 'Withdrawn Submission 2026', day: 6, outcome: 'no_decision', decision: null, status: 'withdrawn', keywords: ['Withdrawn'], authors: [['Gone Author', 'Chile', 'Universidad de Chile']] });
  return out;
};

export async function seedPreviousEdition(q: postgres.Sql, chairId: string, fresh: boolean) {
  const first = new Date();
  first.setUTCHours(9, 30, 0, 0);
  first.setUTCDate(first.getUTCDate() - 400); // the first paper of last year's edition came in 400 days ago
  const day = (n: number) => new Date(first.getTime() + n * 86400000);
  const date = (d: Date) => d.toISOString().slice(0, 10);

  const [existing] = await q<{ id: string }[]>`select id from conferences where slug = ${PREVIOUS_SLUG}`;
  if (existing && fresh) {
    await q`delete from conferences where id = ${existing.id}`;
    console.log('Removed the old previous-edition demo conference.');
  } else if (existing) {
    await seedReviews(q, existing.id, chairId, day, true);
    console.log(`The previous edition is already there (slug ${PREVIOUS_SLUG}); left as it is.`);
    return;
  }

  const list = papers();
  let confId = '';
  await q.begin(async (tx) => {
    const [conf] = await tx<{ id: string }[]>`
      insert into conferences (slug, acronym, title, about, mode, city, country, start_date, end_date, submission_deadline, review_mode, status, created_by, next_paper_no)
      values (${PREVIOUS_SLUG}, 'DEMO 2026', 'Demo Conference on Applied Computing 2026', 'Last year''s edition of the demo conference (seed data).',
              'in_person', 'Bengaluru', 'India', ${date(day(60))}, ${date(day(62))}, ${day(40)}, 'double_blind', 'active', ${chairId}, ${list.length + 1})
      returning id`;
    confId = conf.id;
    await tx`insert into conference_members (conference_id, user_id, role, status) values (${conf.id}, ${chairId}, 'chair', 'active')`;

    const types: Record<'acc' | 'cond' | 'rej', string> = { acc: '', cond: '', rej: '' };
    const defs = [
      ['acc', 'Accepted', '#16A34A', 'accept', 0, 'Your paper is accepted.'],
      ['cond', 'Conditional Accept', '#D97706', 'accept', 1, 'Accepted, subject to the changes the reviewers asked for.'],
      ['rej', 'Rejected', '#DC2626', 'reject', 2, 'Your paper was not accepted.'],
    ] as const;
    for (const [key, label, color, outcome, position, authorLabel] of defs) {
      const [row] = await tx<{ id: string }[]>`
        insert into decision_types (conference_id, label, color, outcome, position, author_label)
        values (${conf.id}, ${label}, ${color}, ${outcome}, ${position}, ${authorLabel}) returning id`;
      types[key] = row.id;
    }
    await tx`insert into decision_types (conference_id, label, color, outcome, position, author_label) values (${conf.id}, 'Revision', '#2563EB', 'revise', 3, 'Please revise your paper and send it again.')`;
    await tx`insert into decision_types (conference_id, label, color, outcome, position, author_label) values (${conf.id}, 'Hold', '#64748B', 'waitlist', 4, 'Your paper is on the waiting list.')`;

    let no = 0;
    for (const p of list) {
      no += 1;
      const [paper] = await tx<{ id: string }[]>`
        insert into submissions (conference_id, submitter_id, title, abstract, keywords, paper_no, status, outcome, decision_type_id, submitted_at, withdrawn_at, withdrawn_by)
        values (${conf.id}, ${chairId}, ${p.title}, ${`Abstract of "${p.title}" (seed data).`}, ${p.keywords}::text[], ${no}, ${p.status}, ${p.outcome},
                ${p.decision ? types[p.decision] : null}, ${day(p.day)}, ${p.status === 'withdrawn' ? day(p.day + 1) : null}, ${p.status === 'withdrawn' ? 'author' : null})
        returning id`;
      for (const [position, [name, country, affiliation]] of p.authors.entries()) {
        const email = `${name.toLowerCase().replace(/[^a-z]+/g, '.')}@example.test`;
        await tx`
          insert into submission_authors (submission_id, position, name, email, affiliation, country, is_corresponding)
          values (${paper.id}, ${position}, ${name}, ${email}, ${affiliation || null}, ${country || null}, ${position === 0})`;
      }
    }
  });

  // Enough settings that the chair workspace is not locked by the setup checklist, plus the rounds of that year.
  const details = {
    timezone: 'India | GMT +05:30',
    abstractDeadline: date(day(30)),
    summary: "Last year's edition of the test conference on applied computing.",
    summaryAuto: false,
    language: 'English',
    topics: ['Federated Learning', 'Anomaly Detection', 'Smart Grids', 'Medical Imaging', 'Secure Data Sharing', 'Climate Modelling'],
  };
  const settings = {
    analyticsRounds: [
      { name: 'Early Bird', start: date(day(0)), end: date(day(9)) },
      { name: 'Regular', start: date(day(10)), end: date(day(24)) },
      { name: 'Extended', start: date(day(25)), end: date(day(40)) },
    ],
    tracks: [
      ['Artificial Intelligence and Machine Learning', 'Learning methods, models and their evaluation.'],
      ['Internet of Things and Edge Computing', 'Sensors, devices, networks and on-device inference.'],
      ['Data Science and Analytics', 'Data engineering, statistics and decision support.'],
      ['Security, Privacy and Trust', 'Privacy-preserving computation, fairness and governance.'],
    ].map(([name, description]) => ({ id: randomUUID(), name, description })),
    presentationTypes: ['Paper Presentation', 'Poster Presentation'],
    reviewLimits: { reviewersPerPaper: 3, maxPapersPerReviewer: 5 },
    submissionPolicy: { accepting: false, allowUpdates: false, allowMultiple: true, editAfterAccept: false, idFormat: 'numeric', startNumber: null, maxSubmissions: 200, maxPerAuthor: 3, tracksOn: true, typesOn: true },
    reviewPolicy: { abstractFirst: true, presenterRequired: true, shareResults: true, hiddenFields: [], sameReviewersForRevision: false },
  };
  await q`
    update conferences set
      about = ${"The Demo Conference on Applied Computing 2026 was last year's edition: researchers and practitioners on artificial intelligence, the Internet of Things and data science, with a focus on work that serves public needs. (Test data.)"},
      web_page = 'https://demo-analytics-2026.example.test',
      contact_email = 'chairs@demo-analytics-2026.example.test',
      primary_area = 'Computer Science & AI',
      secondary_area = 'Machine Learning & Deep Learning',
      venue = 'Bangalore International Centre', state = 'Karnataka',
      review_deadline = ${day(55)}, notification_date = ${date(day(58))}, camera_ready_deadline = ${day(70)},
      currency = 'INR',
      details = details || ${details as never}::jsonb,
      settings = settings || ${settings as never}::jsonb
    where id = ${confId}`;

  await seedReviews(q, confId, chairId, day, true);
  console.log(`Added last year's edition: ${list.length} papers (${list.filter((p) => p.status === 'submitted').length} submitted), slug ${PREVIOUS_SLUG}.`);
}
