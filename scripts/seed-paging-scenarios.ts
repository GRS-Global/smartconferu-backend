/**
 * Test data for the paging work (every list that is read a page at a time), for the LOCAL development database only (npm run db:serve).
 *
 *   node scripts/seed-paging-scenarios.ts                         adds the data (does nothing for a part that is already there)
 *   node scripts/seed-paging-scenarios.ts --fresh                 removes what an earlier run added (only rows marked "pg-seed") and adds it again
 *   node scripts/seed-paging-scenarios.ts --chair=me@example.com  the EXISTING account that gets the notifications, emails and reviewer pool
 *                                                                 (default chair@example.test; its password is not touched)
 *
 * What it adds (all names are made up, all emails are example.test, nothing is ever sent):
 *  - 150 conferences "pg-seed-<n>" for the Super Admin lists: 30 waiting for approval, live ones (trial, ending, expired, finished), archived,
 *    declined, 15 deleted (with an approved deletion request and its reason), 6 deletion requests waiting, Calls for Papers in review / published /
 *    sent back (some About texts mention PayPal), license extension requests (waiting, approved, declined);
 *  - 76 name requests (institution / society / research area): 70 answered, 6 waiting;
 *  - 300 reviewers on the demo conference (demo-analytics-2027) for the Reviewer pool / Add reviewer / dashboard figures;
 *  - 260 notifications and 260 emails for the chair account (the "Load older notifications" button, the Emails tab);
 *  - 420 emails in the demo conference's Email Logs: five bulk emails sent from Email Communication (grouped), and 90 about one paper, so the
 *    Email page and a paper's "Email history" have more than 300 rows to read.
 * It refuses to run against any database that is not on this machine.
 */
import { randomUUID } from 'node:crypto';
import postgres from 'postgres';

const URL_ =
  process.env.DATABASE_URL ?? 'postgres://postgres@127.0.0.1:54329/postgres';
const host = new URL(URL_).hostname;
if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host)) {
  console.error(
    `Refusing to seed ${host}: this script only writes to a database on this machine.`,
  );
  process.exit(1);
}
const args = process.argv.slice(2);
const fresh = args.includes('--fresh');
const chairEmail =
  args.find((a) => a.startsWith('--chair='))?.slice('--chair='.length) ??
  'chair@example.test';
const DEMO = 'demo-analytics-2027';
const MARK = 'pg-seed';
const NO_LOGIN = 'x'; // not a password hash: these accounts cannot sign in

const sql = postgres(URL_, { max: 1, onnotice: () => undefined });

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
const rand = rng(20261210);
const pick = <T>(list: readonly T[]): T =>
  list[Math.floor(rand() * list.length)]!;
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000);
const isoDay = (d: Date) => d.toISOString().slice(0, 10);

const FIRST = [
  'Asha',
  'Ravi',
  'Meera',
  'Kabir',
  'Priya',
  'Deepak',
  'Anita',
  'Rohan',
  'Sunil',
  'Tara',
  'John',
  'Sarah',
  'Mike',
  'Nora',
  'Emma',
  'Oliver',
  'Zoe',
  'Lena',
  'Jonas',
  'Marta',
  'Hiro',
  'Yuki',
  'Wei',
  'Li',
  'Chen',
];
const LAST = [
  'Verma',
  'Menon',
  'Joshi',
  'Shah',
  'Nair',
  'Iyer',
  'Desai',
  'Gupta',
  'Reddy',
  'Bose',
  'Carter',
  'Lee',
  'Brown',
  'Hill',
  'Clarke',
  'Grant',
  'Adams',
  'Fischer',
  'Weber',
  'Keller',
];
const PLACES: Array<[string, string]> = [
  ['Mumbai', 'India'],
  ['Pune', 'India'],
  ['Berlin', 'Germany'],
  ['Lyon', 'France'],
  ['Tokyo', 'Japan'],
  ['Austin', 'United States'],
  ['Lagos', 'Nigeria'],
  ['Seoul', 'South Korea'],
  ['Lisbon', 'Portugal'],
  ['Sydney', 'Australia'],
  ['Cairo', 'Egypt'],
  ['Toronto', 'Canada'],
];
const TOPICS = [
  'Machine Learning',
  'Smart Cities',
  'Cybersecurity',
  'Sustainable Energy',
  'Medical Imaging',
  'Education Technology',
  'Quantum Computing',
  'Robotics',
  'Climate Modelling',
  'Digital Twins',
];
const TRACKS = ['AI & Data', 'Systems', 'Security', 'Applications'];

async function user(
  email: string,
  first: string,
  last: string,
  affiliation: string | null,
): Promise<string> {
  const [found] = await sql<
    { id: string }[]
  >`select id from users where lower(email) = lower(${email})`;
  if (found) return found.id;
  const id = randomUUID();
  await sql`insert into users (id, email, password_hash, email_verified_at, is_super_admin) values (${id}, ${email}, ${NO_LOGIN}, now(), false)`;
  await sql`insert into profiles (id, first_name, last_name, affiliation) values (${id}, ${first}, ${last}, ${affiliation})`;
  await sql`insert into profile_details (user_id) values (${id})`;
  return id;
}

async function removeEarlier() {
  const confs = await sql<
    { id: string }[]
  >`select id from conferences where slug like 'pg-seed-%'`;
  const ids = confs.map((c) => c.id);
  if (ids.length) {
    await sql`delete from license_requests where conference_id in ${sql(ids)}`;
    await sql`delete from conference_deletion_requests where conference_id in ${sql(ids)}`;
    await sql`delete from conferences where id in ${sql(ids)}`;
  }
  await sql`delete from profile_requests where name like ${`%(${MARK})`}`;
  const demo = await sql<
    { id: string }[]
  >`select id from conferences where slug = ${DEMO}`;
  if (demo[0]) {
    await sql`delete from email_log where conference_id = ${demo[0].id} and subject like ${`%[${MARK}]`}`;
    await sql`delete from conference_members where conference_id = ${demo[0].id} and invited_email like ${`${MARK}.reviewer%`}`;
    await sql`delete from conference_members where conference_id = ${demo[0].id} and user_id in (select id from users where email like ${`${MARK}.reviewer%`})`;
  }
  await sql`delete from notifications where title like ${`%[${MARK}]`}`;
  await sql`delete from email_log where subject like ${`%[${MARK}]`}`;
  await sql`delete from users where email like ${`${MARK}.%@example.test`}`;
  console.log('Removed the data of an earlier run.');
}

// ---- 1. conferences for the Super Admin lists ----------------------------------------------------------------------------------------------
async function conferences() {
  const [has] = await sql<
    { n: number }[]
  >`select count(*)::int as n from conferences where slug like 'pg-seed-%'`;
  if (has!.n > 0) {
    console.log(`Conferences: ${has!.n} already there, left as they are.`);
    return;
  }
  const askers: string[] = [];
  for (let i = 1; i <= 40; i += 1) {
    const f = pick(FIRST);
    const l = pick(LAST);
    askers.push(
      await user(
        `${MARK}.chair${i}@example.test`,
        f,
        l,
        `${pick(LAST)} Institute of Technology`,
      ),
    );
  }
  const [admin] = await sql<
    { id: string }[]
  >`select id from users where is_super_admin = true order by created_at limit 1`;
  const adminId = admin?.id ?? askers[0]!;

  type Plan = {
    status: 'pending_approval' | 'active' | 'archived' | 'rejected' | 'deleted';
    cfp?: 'draft' | 'in_review' | 'published' | 'rejected';
    flavour?: string;
  };
  const plan: Plan[] = [];
  const add = (n: number, p: Plan) => {
    for (let i = 0; i < n; i += 1) plan.push(p);
  };
  add(30, { status: 'pending_approval' });
  add(14, { status: 'active', cfp: 'published', flavour: 'trial' });
  add(14, { status: 'active', cfp: 'published', flavour: 'ending' });
  add(10, { status: 'active', cfp: 'in_review' });
  add(8, { status: 'active', cfp: 'rejected', flavour: 'expired' });
  add(14, { status: 'active', cfp: 'published', flavour: 'finished' });
  add(12, { status: 'active', cfp: 'draft', flavour: 'licensed' });
  add(11, { status: 'archived', cfp: 'published' });
  add(10, { status: 'rejected' });
  add(15, { status: 'deleted', cfp: 'published' });
  add(6, { status: 'archived', cfp: 'published', flavour: 'delete-asked' });
  add(6, { status: 'active', cfp: 'in_review', flavour: 'paypal' });

  let n = 0;
  let waitingLicense = 0;
  for (const p of plan) {
    n += 1;
    const asker = askers[(n - 1) % askers.length]!;
    const [city, country] = pick(PLACES);
    const startOffset =
      p.flavour === 'finished'
        ? -40 - Math.floor(rand() * 100)
        : p.flavour === 'expired'
          ? -200
          : 30 + Math.floor(rand() * 300);
    const start = daysAgo(-startOffset);
    const end = new Date(start.getTime() + 2 * 86_400_000);
    const details: Record<string, unknown> = {
      estimatedSubmissions: 20 + Math.floor(rand() * 400),
    };
    if (p.flavour === 'licensed') details.licenseExpiry = isoDay(daysAgo(-400));
    if (p.flavour === 'ending')
      details.licenseExpiry = isoDay(daysAgo(-(2 + Math.floor(rand() * 25))));
    if (p.flavour === 'expired') details.licenseExpiry = isoDay(daysAgo(30));
    const about =
      p.flavour === 'paypal'
        ? `Registration fees: pay now by PayPal to the organisers (${MARK}).`
        : `A made-up conference on ${pick(TOPICS)} (${MARK}).`;
    const [conf] = await sql<{ id: string }[]>`
      insert into conferences (slug, acronym, title, about, mode, city, country, start_date, end_date, submission_deadline, review_mode, status, created_by, details, created_at, deleted_at)
      values (${`pg-seed-${n}`}, ${`PGS ${2027 + (n % 3)}-${n}`}, ${`${pick(TOPICS)} Conference ${n}`}, ${about}, 'in_person', ${city}, ${country},
              ${isoDay(start)}, ${isoDay(end)}, ${daysAgo(-(startOffset - 20))}, 'double_blind', ${p.status}, ${asker}, ${sql.json(details as never)},
              ${daysAgo(5 + Math.floor(rand() * 300))}, ${p.status === 'deleted' ? daysAgo(3) : null})
      returning id`;
    await sql`insert into conference_members (conference_id, user_id, role, status) values (${conf!.id}, ${asker}, 'chair', 'active')`;
    if (p.cfp) {
      await sql`insert into cfps (conference_id, content, status, submitted_at, decided_at)
        values (${conf!.id}, ${sql.json({ publicSlug: p.cfp === 'published' ? `pg-seed-cfp-${n}` : null } as never)}, ${p.cfp},
                ${p.cfp === 'draft' ? null : daysAgo(2 + (n % 30))}, ${p.cfp === 'published' || p.cfp === 'rejected' ? daysAgo(1 + (n % 20)) : null})`;
    }
    if (p.status === 'deleted') {
      await sql`insert into conference_deletion_requests (conference_id, requested_by, reason, status, decided_by, decided_at, created_at)
        values (${conf!.id}, ${asker}, ${`Not needed any more (${MARK})`}, 'approved', ${adminId}, ${daysAgo(3)}, ${daysAgo(6)})`;
    }
    if (p.flavour === 'delete-asked') {
      await sql`insert into conference_deletion_requests (conference_id, requested_by, reason, status, created_at)
        values (${conf!.id}, ${asker}, ${`The event was cancelled (${MARK})`}, 'pending', ${daysAgo(1 + (n % 5))})`;
    }
    if (p.status === 'active' && n % 3 === 0) {
      const waiting = waitingLicense < 10;
      if (waiting) waitingLicense += 1;
      await sql`insert into license_requests (conference_id, requested_by, requested_date, reason, status, decision_reason, new_expiry, decided_by, decided_at, created_at)
        values (${conf!.id}, ${asker}, ${isoDay(daysAgo(-(60 + (n % 90))))}, ${`The dates moved (${MARK})`}, ${waiting ? 'pending' : n % 2 ? 'approved' : 'declined'},
                ${waiting ? null : 'Decided in the seed data'}, ${waiting || n % 2 === 0 ? null : isoDay(daysAgo(-120))}, ${waiting ? null : adminId}, ${waiting ? null : daysAgo(2)}, ${daysAgo(3 + (n % 20))})`;
    }
  }
  console.log(
    `Conferences: added ${plan.length} (requests, live, archived, declined, deleted, Calls for Papers, license requests, deletion requests).`,
  );
}

// ---- 2. name requests -----------------------------------------------------------------------------------------------------------------------
async function nameRequests() {
  const [has] = await sql<
    { n: number }[]
  >`select count(*)::int as n from profile_requests where name like ${`%(${MARK})`}`;
  if (has!.n > 0) {
    console.log(`Name requests: ${has!.n} already there, left as they are.`);
    return;
  }
  const [admin] = await sql<
    { id: string }[]
  >`select id from users where is_super_admin = true order by created_at limit 1`;
  const kinds = ['institution', 'society', 'research_area'] as const;
  for (let i = 1; i <= 76; i += 1) {
    const kind = kinds[i % 3]!;
    const asker = await user(
      `${MARK}.member${(i % 30) + 1}@example.test`,
      pick(FIRST),
      pick(LAST),
      null,
    );
    const name = `${kind === 'institution' ? 'Institute' : kind === 'society' ? 'Society' : 'Topic'} ${i} of ${pick(TOPICS)} (${MARK})`;
    const key = name.toLowerCase().replace(/[^a-z0-9]/g, '');
    const waiting = i > 70;
    await sql`insert into profile_requests (kind, name, name_key, parent_name, url, user_id, status, resolved_name, reason, resolved_by, resolved_at, created_at)
      values (${kind}, ${name}, ${key}, ${kind === 'research_area' && i % 2 ? 'Computer Science & AI' : null}, ${kind === 'society' ? `https://example.test/society-${i}` : null}, ${asker},
              ${waiting ? 'pending' : i % 4 === 0 ? 'rejected' : 'approved'}, ${waiting || i % 4 === 0 ? null : name}, ${i % 4 === 0 && !waiting ? 'Not a real name' : null},
              ${waiting ? null : (admin?.id ?? null)}, ${waiting ? null : daysAgo(i % 60)}, ${daysAgo(10 + i)})
      on conflict do nothing`;
  }
  console.log('Name requests: added 76 (70 answered, 6 waiting).');
}

// ---- 3. reviewers -----------------------------------------------------------------------------------------------------------------------------
async function reviewers(confId: string) {
  const [has] = await sql<
    { n: number }[]
  >`select count(*)::int as n from conference_members m join users u on u.id = m.user_id where m.conference_id = ${confId} and u.email like ${`${MARK}.reviewer%`}`;
  if (has!.n > 0) {
    console.log(`Reviewers: ${has!.n} already there, left as they are.`);
    return;
  }
  for (let i = 1; i <= 300; i += 1) {
    const id = await user(
      `${MARK}.reviewer${i}@example.test`,
      pick(FIRST),
      `${pick(LAST)}${i}`,
      `${pick(LAST)} University`,
    );
    const status =
      i % 25 === 0 ? 'declined' : i % 9 === 0 ? 'invited' : 'active';
    await sql`insert into conference_members (conference_id, user_id, role, status, expertise, invited_at, responded_at)
      values (${confId}, ${id}, 'reviewer', ${status}, ${[pick(TRACKS), pick(TRACKS)]}, ${daysAgo(20 + (i % 30))}, ${status === 'invited' ? null : daysAgo(10 + (i % 15))})
      on conflict do nothing`;
  }
  console.log(
    'Reviewers: added 300 to the demo conference (active, invited and declined).',
  );
}

// ---- 4. notifications and emails for the chair account ---------------------------------------------------------------------------------------
async function inbox(confId: string, userId: string, email: string) {
  const [has] = await sql<
    { n: number }[]
  >`select count(*)::int as n from notifications where user_id = ${userId} and title like ${`%[${MARK}]`}`;
  if (has!.n > 0) {
    console.log(`Inbox of ${email}: already there, left as it is.`);
    return;
  }
  const kinds: Array<[string, string]> = [
    ['submission_received', 'A paper was submitted'],
    ['review_submitted', 'A review came in'],
    ['decision', 'A decision was recorded'],
    ['review_assigned', 'A reviewer was assigned'],
    ['conference_decision', 'Conference approved'],
    ['cfp_decision', 'Call for Papers approved'],
  ];
  for (let i = 1; i <= 260; i += 1) {
    const [kind, title] = kinds[i % kinds.length]!;
    await sql`insert into notifications (user_id, conference_id, kind, title, body, read_at, created_at)
      values (${userId}, ${confId}, ${kind}, ${`${title} (#${i}) [${MARK}]`}, ${`Made-up notification number ${i}.`}, ${i % 3 === 0 ? daysAgo(i / 4) : null}, ${new Date(Date.now() - i * 11 * 3_600_000)})`;
  }
  for (let i = 1; i <= 260; i += 1) {
    const subject = `Update ${i} from the demo conference [${MARK}]`;
    await sql`insert into email_log (conference_id, event, template_key, template_label, to_email, to_name, recipient_type, subject, body, html, text, status, sent_at, recipient_read_at, created_at)
      values (${confId}, 'seed', 'seed', 'Seed email', ${email}, 'Chair', 'Chair', ${subject}, ${`<p>Made-up email number ${i}.</p>`}, ${`<p>Made-up email number ${i}.</p>`}, ${`Made-up email number ${i}.`},
              'sent', ${new Date(Date.now() - i * 13 * 3_600_000)}, ${i % 4 === 0 ? daysAgo(i / 5) : null}, ${new Date(Date.now() - i * 13 * 3_600_000)})`;
  }
  console.log(`Inbox of ${email}: 260 notifications and 260 emails.`);
}

// ---- 5. Email Logs of the demo conference -----------------------------------------------------------------------------------------------------
async function emailLogs(confId: string) {
  const [has] = await sql<
    { n: number }[]
  >`select count(*)::int as n from email_log where conference_id = ${confId} and subject like ${`%[${MARK}]`} and event = 'custom_email'`;
  if (has!.n > 0) {
    console.log(
      `Email Logs: ${has!.n} bulk rows already there, left as they are.`,
    );
    return;
  }
  const people = await sql<{ email: string; first_name: string | null }[]>`
    select u.email, p.first_name from users u left join profiles p on p.id = u.id where u.email like ${`${MARK}.reviewer%`} order by u.email limit 40`;
  // Five emails sent from Email Communication, each to 40 people in the same minute (one group per subject).
  for (let g = 1; g <= 5; g += 1) {
    const when = daysAgo(g * 3);
    when.setSeconds(10, 0);
    for (const [i, person] of people.entries()) {
      await sql`insert into email_log (conference_id, event, template_key, template_label, to_email, to_name, recipient_type, subject, body, html, text, status, error, sent_at, created_at)
        values (${confId}, 'custom_email', 'custom', ${`Bulk email ${g}`}, ${person.email}, ${person.first_name}, 'Reviewer', ${`Programme update ${g} [${MARK}]`}, '<p>Hello</p>', '<p>Hello</p>', 'Hello',
                ${g === 2 && i < 3 ? 'failed' : 'sent'}, ${g === 2 && i < 3 ? 'Mailbox full' : null}, ${g === 2 && i < 3 ? null : when}, ${new Date(when.getTime() + i * 700)})`;
    }
  }
  // 90 emails about one paper, and 130 about the conference in general: more than the newest 300 the Email page used to read.
  const [paper] = await sql<
    { id: string }[]
  >`select id from submissions where conference_id = ${confId} and status = 'submitted' order by paper_no limit 1`;
  const author =
    (
      await sql<
        { email: string }[]
      >`select email from submission_authors where submission_id = ${paper?.id ?? null} limit 1`
    )[0]?.email ?? 'author@example.test';
  for (let i = 1; i <= 90; i += 1) {
    await sql`insert into email_log (conference_id, submission_id, event, template_key, template_label, to_email, to_name, recipient_type, subject, body, html, text, status, sent_at, created_at)
      values (${confId}, ${paper?.id ?? null}, 'screeningCorrection', 'screeningCorrection', 'Correction requested', ${author}, 'Author', 'Author', ${`Reminder ${i} about your paper [${MARK}]`}, '<p>Please fix</p>', '<p>Please fix</p>', 'Please fix',
              'sent', ${daysAgo(60 - i / 2)}, ${daysAgo(60 - i / 2)})`;
  }
  for (let i = 1; i <= 130; i += 1) {
    await sql`insert into email_log (conference_id, event, template_key, template_label, to_email, to_name, recipient_type, subject, body, html, text, status, sent_at, created_at)
      values (${confId}, 'reviewInvitation', 'reviewInvitation', 'Reviewer invitation', ${`${MARK}.reviewer${(i % 300) + 1}@example.test`}, 'Reviewer', 'Reviewer', ${`Invitation ${i} [${MARK}]`}, '<p>Join us</p>', '<p>Join us</p>', 'Join us',
              'sent', ${daysAgo(100 - i / 2)}, ${daysAgo(100 - i / 2)})`;
  }
  console.log(
    'Email Logs: 5 bulk emails (40 people each), 90 emails about one paper, 130 others.',
  );
}

try {
  if (fresh) await removeEarlier();
  await conferences();
  await nameRequests();
  const [demo] = await sql<
    { id: string }[]
  >`select id from conferences where slug = ${DEMO}`;
  const [account] = await sql<
    { id: string; email: string }[]
  >`select id, email from users where lower(email) = lower(${chairEmail})`;
  if (!demo) {
    console.log(
      `The demo conference ${DEMO} is not there: run "npm run db:seed:analytics" first. Reviewers, inbox and Email Logs were skipped.`,
    );
  } else {
    await reviewers(demo.id);
    await emailLogs(demo.id);
    if (account) await inbox(demo.id, account.id, account.email);
    else
      console.log(
        `No account ${chairEmail}: the inbox part was skipped (sign up first, or pass --chair=<an existing account>).`,
      );
  }
  console.log('Done.');
} finally {
  await sql.end();
}
