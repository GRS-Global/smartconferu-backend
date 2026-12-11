/**
 * Part of seed-analytics-demo.ts: five made-up reviewers with review assignments and reviews for the demo conference, so the Review tab of
 * the Analytics page has data (some accepted-but-late, invited, declined, and a few papers where the reviewers disagree). Runs once per
 * conference: if it already has review assignments nothing is added. LOCAL development database only (the caller checks that).
 */
import type postgres from 'postgres';

const REVIEWERS = ['Asha Verma', 'Ben Carter', 'Chen Wei', 'Dana Okafor', 'Elena Rossi'];
const TEXT =
  'The paper states a clear problem and the method is easy to follow but the evaluation needs more baselines and a fuller discussion of the limits of the approach, the data and how the results would carry over to other settings.';
const RECS = ['accept', 'revise', 'reject'] as const;
const CONFIDENCE = ['high', 'medium', 'high', 'low', 'medium', 'high'] as const;

/** `finished`: the conference is over (last year's edition): every review is in, only a few reviewers declined, nothing is overdue or still waiting. */
export async function seedReviews(q: postgres.Sql, confId: string, chairId: string, day: (n: number) => Date, finished = false) {
  const [done] = await q<{ n: number }[]>`
    select count(*)::int as n from review_assignments ra join submissions s on s.id = ra.submission_id where s.conference_id = ${confId}`;
  if (done.n > 0) {
    console.log('Reviews were already seeded for this conference: left as they are.');
    await seedExtensions(q, confId, finished);
    return;
  }
  const papers = await q<{ id: string }[]>`
    select id from submissions where conference_id = ${confId} and status = 'submitted' order by paper_no`;

  const reviewers: string[] = [];
  for (const name of REVIEWERS) {
    const [first, last] = name.split(' ');
    const email = `${first.toLowerCase()}.reviewer@example.test`;
    let [u] = await q<{ id: string }[]>`select id from users where email = ${email}`;
    if (!u) {
      [u] = await q<{ id: string }[]>`insert into users (email, email_verified_at, is_super_admin) values (${email}, now(), false) returning id`;
      await q`insert into profiles (id, first_name, last_name) values (${u.id}, ${first}, ${last})`;
      await q`insert into profile_details (user_id) values (${u.id})`;
    }
    await q`insert into conference_members (conference_id, user_id, role, status) values (${confId}, ${u.id}, 'reviewer', 'active') on conflict do nothing`;
    reviewers.push(u.id);
  }

  const now = Date.now();
  let made = 0;
  // Three reviewers per paper (round-robin); the last papers get fewer, the very last two none.
  for (let i = 0; i < (finished ? papers.length : papers.length - 2); i++) {
    const count = !finished && i >= papers.length - 5 ? 1 + (i % 2) : 3;
    for (let k = 0; k < count; k++) {
      const reviewer = reviewers[(i + k) % reviewers.length];
      made += 1;
      const assignedAt = day(1 + (i % 4));
      const roll = (i * 3 + k * 5) % 11;
      const status = roll === 0 ? 'declined' : finished ? 'submitted' : roll === 1 ? 'assigned' : roll === 2 || roll === 3 ? 'accepted' : 'submitted';
      const dueAt = finished ? new Date(assignedAt.getTime() + 21 * 86400000) : new Date(now + (roll === 2 ? -3 : 7) * 86400000); // one kind of "accepted" is already overdue
      const answeredAt = status === 'assigned' ? null : new Date(assignedAt.getTime() + 86400000);
      const reason = status === 'declined' ? (made % 2 ? 'Conflict of interest' : 'Too busy this month') : null;
      const [a] = await q<{ id: string }[]>`
        insert into review_assignments (submission_id, reviewer_id, status, due_at, assigned_by, assigned_at, responded_at, decline_reason)
        values (${papers[i].id}, ${reviewer}, ${status}, ${dueAt}, ${chairId}, ${assignedAt}, ${answeredAt}, ${reason}) returning id`;
      if (status !== 'submitted') continue;

      // Every 4th paper the reviewers disagree; otherwise they mostly agree.
      const rec = i % 4 === 3 ? RECS[(i + k) % 3] : RECS[i % 3 === 0 ? 2 : i % 5 === 0 ? 1 : 0];
      const score = rec === 'accept' ? 4 + ((i + k) % 2) : rec === 'revise' ? 3 : 1 + ((i + k) % 2);
      const words = (i + k) % 7 === 0 ? 12 : 40 + ((i * 7 + k * 13) % 30);
      const toAuthor = TEXT.split(' ').slice(0, Math.min(words, 40)).join(' ');
      const toChair = words > 40 ? TEXT : null;
      const submittedAt = new Date(assignedAt.getTime() + (3 + ((i * 5 + k * 3) % 9)) * 86400000);
      await q`
        insert into reviews (assignment_id, submission_id, reviewer_id, score, confidence, recommendation, comments_to_author, comments_to_chair, status, submitted_at)
        values (${a.id}, ${papers[i].id}, ${reviewer}, ${score}, ${CONFIDENCE[(i + k) % CONFIDENCE.length]}, ${rec}, ${toAuthor}, ${toChair}, 'submitted', ${submittedAt})`;
    }
  }
  console.log(`Added ${reviewers.length} reviewers (<first>.reviewer@example.test, no password) and ${made} review assignments to the demo conference.`);
  await seedExtensions(q, confId, finished);
}

// Some "Ask for more time" requests (approved, declined, still waiting) on accepted / submitted assignments. Once per conference.
async function seedExtensions(q: postgres.Sql, confId: string, finished: boolean) {
  const [has] = await q<{ n: number }[]>`
    select count(*)::int as n from review_extension_requests e join review_assignments ra on ra.id = e.assignment_id
    join submissions s on s.id = ra.submission_id where s.conference_id = ${confId}`;
  if (has.n > 0) return;
  const rows = await q<{ id: string }[]>`
    select ra.id from review_assignments ra join submissions s on s.id = ra.submission_id
    where s.conference_id = ${confId} and ra.status in ('accepted', 'submitted') order by ra.assigned_at, ra.id limit 7`;
  // In a finished conference nothing is left waiting for a chair.
  const statuses = (['approved', 'approved', 'declined', 'pending', 'approved', 'declined', 'pending'] as const).map((s) => (finished && s === 'pending' ? 'approved' : s));
  for (const [i, r] of rows.entries()) {
    await q`
      insert into review_extension_requests (assignment_id, requested_date, reason, status, decided_at)
      values (${r.id}, (now() + ${3 + (i % 5)} * interval '1 day')::date, 'Need more time to read the full paper.', ${statuses[i]}, ${statuses[i] === 'pending' ? null : new Date()})`;
  }
  console.log(`Added ${rows.length} review extension requests.`);
}
