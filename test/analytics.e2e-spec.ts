import request from 'supertest';
import { createTestApp, type TestApp } from './support/test-app.js';

/** GET conferences/:id/analytics: chairs only, numbers from the conference's submitted papers. */
describe('Chair analytics', () => {
  let t: TestApp;
  let chairToken: string;
  let memberToken: string;
  let outsiderToken: string;
  let conferenceId: string;
  let chairId: string;

  const get = (path: string, token: string) =>
    request(t.app.getHttpServer())
      .get(`/api/v1${path}`)
      .set('Authorization', `Bearer ${token}`);

  async function paper(
    no: number,
    status: string,
    outcome: string,
    authors: Array<[string, string, string]>,
  ) {
    const { rows } = await t.db.query<{ id: string }>(
      `insert into submissions (conference_id, submitter_id, title, paper_no, status, outcome, keywords)
       values ($1, $2, $3, $4, $5, $6, '{ai}') returning id`,
      [conferenceId, chairId, `Paper ${no}`, no, status, outcome],
    );
    for (const [i, [name, country, affiliation]] of authors.entries()) {
      await t.db.query(
        `insert into submission_authors (submission_id, position, name, email, affiliation, country, is_corresponding)
         values ($1, $2, $3, $4, $5, $6, $7)`,
        [
          rows[0].id,
          i,
          name,
          `${name.toLowerCase()}@x.org`,
          affiliation,
          country,
          i === 0,
        ],
      );
    }
  }

  beforeAll(async () => {
    t = await createTestApp();
    const chair = await t.createUser();
    const member = await t.createUser();
    const outsider = await t.createUser();
    chairId = chair.id;
    chairToken = await t.tokenFor(chair.id);
    memberToken = await t.tokenFor(member.id);
    outsiderToken = await t.tokenFor(outsider.id);
    const { rows } = await t.db.query<{ id: string }>(
      `insert into conferences (slug, acronym, title, country, created_by) values ('ana-2027', 'ANA 2027', 'Analytics', 'India', $1) returning id`,
      [chair.id],
    );
    conferenceId = rows[0].id;
    await t.db.query(
      `insert into conference_members (conference_id, user_id, role, status) values ($1, $2, 'chair', 'active'), ($1, $3, 'reviewer', 'active')`,
      [conferenceId, chair.id, member.id],
    );
    await paper(1, 'submitted', 'accept', [['Asha', 'India', 'IIT Bombay']]);
    await paper(2, 'submitted', 'reject', [['Ravi', 'France', 'Sorbonne']]);
    await paper(3, 'submitted', 'no_decision', [
      ['Asha', 'India', 'IIT Bombay'],
      ['Mira', 'Japan', 'Kyoto University'],
    ]);
    await paper(4, 'draft', 'no_decision', [['Draftie', 'Peru', 'Nowhere']]);
    await paper(5, 'withdrawn', 'no_decision', [['Gone', 'Chile', 'Nowhere']]);
  });
  afterAll(() => t.close());

  it('gives a chair the figures of the submitted papers only (no draft, no withdrawn)', async () => {
    const res = await get('/conferences/ana-2027/analytics', chairToken).expect(
      200,
    );
    expect(res.body.summary).toMatchObject({
      totalPapers: 3,
      accepted: 1,
      rejected: 1,
      underReview: 1,
      acceptanceRate: 50,
      domesticCountry: 'India',
      domesticPapers: 2,
      internationalPapers: 1,
      uniqueAuthors: 3,
    });
    expect(res.body.authors.repeatAuthors).toBe(1);
    expect(
      res.body.countries.table.map((r: { country: string }) => r.country),
    ).not.toContain('Peru');
    expect(res.body.topKeywords).toEqual([{ keyword: 'ai', count: 3 }]);
    // Regions come from the master table (migration 0045): the owner's list.
    const regionOf = Object.fromEntries(
      res.body.countries.table.map((r: { country: string; region: string }) => [
        r.country,
        r.region,
      ]),
    );
    expect(regionOf).toMatchObject({
      India: 'India',
      France: 'Europe',
      Japan: 'North Asia',
    });
  });

  it('works by the conference id as well as by the slug', async () => {
    await get(`/conferences/${conferenceId}/analytics`, chairToken).expect(200);
  });

  it('refuses a member who is not a chair, and hides the conference from an outsider', async () => {
    await get('/conferences/ana-2027/analytics', memberToken).expect(403);
    await get('/conferences/ana-2027/analytics', outsiderToken).expect(404);
  });

  it('gives a chair the Review tab figures, and refuses a non-chair', async () => {
    const { rows: papers } = await t.db.query<{ id: string; paper_no: number }>(
      `select id, paper_no from submissions where conference_id = $1 and status = 'submitted' order by paper_no`,
      [conferenceId],
    );
    const { rows: users } = await t.db.query<{ id: string }>(
      `select user_id as id from conference_members where conference_id = $1 and role = 'reviewer'`,
      [conferenceId],
    );
    const reviewer = users[0].id;
    const past = '2020-01-01T00:00:00Z';
    for (const [i, status] of ['submitted', 'accepted', 'declined'].entries()) {
      const { rows } = await t.db.query<{ id: string }>(
        `insert into review_assignments (submission_id, reviewer_id, status, due_at, decline_reason)
         values ($1, $2, $3, $4, $5) returning id`,
        [
          papers[i].id,
          reviewer,
          status,
          past,
          status === 'declined' ? 'Busy' : null,
        ],
      );
      if (status === 'submitted') {
        await t.db.query(
          `insert into reviews (assignment_id, submission_id, reviewer_id, score, confidence, recommendation, comments_to_author, status, submitted_at)
           values ($1, $2, $3, 4, 'high', 'accept', 'Good paper with a clear method', 'submitted', now())`,
          [rows[0].id, papers[i].id, reviewer],
        );
      }
    }
    await t.db.query(
      `insert into review_extension_requests (assignment_id, requested_date, status)
       select id, (now() + interval '5 days')::date, 'approved' from review_assignments where status = 'accepted' and reviewer_id = $1`,
      [reviewer],
    );
    const res = await get(
      '/conferences/ana-2027/analytics/reviews',
      chairToken,
    ).expect(200);
    expect(res.body.summary).toMatchObject({
      assignments: 3,
      submitted: 1,
      pending: 1,
      overdue: 1,
      declined: 1,
      papers: 3,
      papersWithoutReviewer: 0,
      fullyReviewedPapers: 1,
    });
    expect(res.body.recommendations[0]).toMatchObject({
      recommendation: 'accept',
      count: 1,
    });
    expect(res.body.reviewers).toHaveLength(1);
    expect(res.body.extensions).toMatchObject({
      total: 1,
      approved: 1,
      reviewersAsking: 1,
    });
    expect(res.body.decisionMatch).toMatchObject({ decided: 1, matched: 1 });
    expect(res.body.declineReasons).toEqual([{ reason: 'Busy', count: 1 }]);
    await get('/conferences/ana-2027/analytics/reviews', memberToken).expect(
      403,
    );
    await get('/conferences/ana-2027/analytics/reviews', outsiderToken).expect(
      404,
    );
  });

  it('saves the rounds of a chair and counts the papers in them', async () => {
    const put = (token: string, rounds: unknown) =>
      request(t.app.getHttpServer())
        .put('/api/v1/conferences/ana-2027/analytics/rounds')
        .set('Authorization', `Bearer ${token}`)
        .send({ rounds });
    const today = new Date().toISOString().slice(0, 10);
    await put(memberToken, []).expect(403);
    await put(chairToken, [
      { name: 'A', start: '2026-01-01', end: '2026-01-10' },
      { name: 'B', start: '2026-01-10', end: '2026-01-20' },
    ]).expect(400);
    await put(chairToken, [{ name: 'All', start: '2020-01-01', end: today }]).expect(200);
    const res = await get('/conferences/ana-2027/analytics', chairToken).expect(200);
    expect(res.body.rounds.rows).toHaveLength(1);
    expect(res.body.rounds.rows[0]).toMatchObject({ name: 'All' });
    await put(chairToken, []).expect(200);
    const after = await get('/conferences/ana-2027/analytics', chairToken).expect(200);
    expect(after.body.rounds).toBeNull();
  });

  it('needs a signed-in user', async () => {
    await request(t.app.getHttpServer())
      .get('/api/v1/conferences/ana-2027/analytics')
      .expect(401);
  });
});
