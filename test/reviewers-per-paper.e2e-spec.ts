import request from 'supertest';
import { createTestApp, type TestApp } from './support/test-app.js';

/** "Number of reviewers per paper" (Review settings) is the most reviewers one paper can be given; unset it is 2. */
describe('Reviewers per paper', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());
  afterEach(() => t.reset());

  const http = () => request(t.app.getHttpServer());
  const api = (p: string) => `/api/v1${p}`;
  const as = (token: string) => ({
    post: (path: string, body?: object) =>
      http()
        .post(api(path))
        .set('Authorization', `Bearer ${token}`)
        .send(body ?? {}),
  });
  const person = async (fields: Parameters<TestApp['createUser']>[0] = {}) => {
    const user = await t.createUser(fields);
    return { ...user, token: await t.tokenFor(user.id) };
  };

  async function setup() {
    const chair = await person({ firstName: 'Carla', lastName: 'Chair' });
    const author = await person({ firstName: 'Ada', lastName: 'Author' });
    const admin = await person({ firstName: 'Super', lastName: 'Admin' });
    await t.db.query('update users set is_super_admin = true where id = $1', [
      admin.id,
    ]);
    await t.db.query(
      `insert into user_mfa (user_id, totp_secret, enabled_at) values ($1, 'x', now())`,
      [admin.id],
    );
    const adminToken = await t.tokenFor(admin.id, true);
    const created = await as(chair.token)
      .post('/conferences', {
        acronym: 'ICX 2027',
        title: 'International Conference X 2027',
        startDate: '2027-06-01',
        endDate: '2027-06-03',
      })
      .expect(201);
    const conferenceId = created.body.id as string;
    await as(adminToken)
      .post(`/admin/conferences/${conferenceId}/decision`, { approve: true })
      .expect(204);
    await as(chair.token)
      .post(`/conferences/${conferenceId}/cfp/publish`)
      .expect(200);
    await as(adminToken)
      .post(`/admin/conferences/${conferenceId}/cfp/decision`, {
        approve: true,
      })
      .expect(204);
    const paper = await as(author.token)
      .post(`/conferences/${conferenceId}/submissions`, {
        title: 'A paper',
        abstract: 'An abstract.',
        keywords: ['test'],
        authors: [
          {
            affiliation: 'Test University',
            city: 'Pune',
            country: 'India',
            name: 'Ada Author',
            email: author.email,
            corresponding: true,
          },
        ],
      })
      .expect(201);
    const submissionId = paper.body.id as string;
    await t.db.query(
      `update submissions set outcome = 'plagiarism_clear' where id = $1`,
      [submissionId],
    );
    return { chair, conferenceId, submissionId };
  }
  type S = Awaited<ReturnType<typeof setup>>;

  /** A reviewer on the committee (accepted the invitation). */
  async function committeeReviewer(s: S) {
    const who = await person({ firstName: 'Rev', lastName: 'Iewer' });
    const added = await as(s.chair.token)
      .post(`/conferences/${s.conferenceId}/members`, { email: who.email })
      .expect(201);
    await as(who.token)
      .post(`/invitations/${added.body.member.id}/accept`)
      .expect(200);
    return { ...who, memberId: added.body.member.id as string };
  }

  const give = (s: S, memberIds: string[]) =>
    as(s.chair.token).post(`/submissions/${s.submissionId}/assignments`, {
      memberIds,
      dueDate: '2099-04-30',
    });
  const setTarget = (s: S, n: number) =>
    t.db.query(
      `update conferences set settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{reviewLimits}', $2::jsonb) where id = $1`,
      [s.conferenceId, JSON.stringify({ reviewersPerPaper: n })],
    );

  it('holds a paper to two reviewers when the number was never set', async () => {
    const s = await setup();
    const [a, b, c] = [
      await committeeReviewer(s),
      await committeeReviewer(s),
      await committeeReviewer(s),
    ];
    await give(s, [a.memberId]).then((r) => expect(r.status).toBe(200));
    await give(s, [b.memberId]).then((r) => expect(r.status).toBe(200));
    const third = await give(s, [c.memberId]);
    expect(third.status).toBe(422);
    expect(third.body.message).toMatch(/already has 2 reviewers/);
    expect(third.body.message).toMatch(/Review settings/);
  });

  it('follows the number the chair saved, up and down', async () => {
    const s = await setup();
    await setTarget(s, 3);
    const revs = [
      await committeeReviewer(s),
      await committeeReviewer(s),
      await committeeReviewer(s),
      await committeeReviewer(s),
    ];
    for (const r of revs.slice(0, 3)) {
      await give(s, [r.memberId]).then((x) => expect(x.status).toBe(200));
    }
    const fourth = await give(s, [revs[3].memberId]);
    expect(fourth.status).toBe(422);
    expect(fourth.body.message).toMatch(/already has 3 reviewers/);

    // Lowered to 1 afterwards: the three stay, nobody more is added.
    await setTarget(s, 1);
    await give(s, [revs[3].memberId]).then((x) => expect(x.status).toBe(422));
  });

  it('says how many more fit when several are given at once', async () => {
    const s = await setup();
    const [a, b, c] = [
      await committeeReviewer(s),
      await committeeReviewer(s),
      await committeeReviewer(s),
    ];
    await give(s, [a.memberId]).then((x) => expect(x.status).toBe(200));
    const both = await give(s, [b.memberId, c.memberId]);
    expect(both.status).toBe(422);
    expect(both.body.message).toMatch(/has 1 reviewer and .* allows 2/);
    expect(both.body.message).toMatch(/only 1 reviewer more/);
    // Nothing was given: one of them still fits.
    await give(s, [b.memberId]).then((x) => expect(x.status).toBe(200));
  });

  it('frees the place of a reviewer who declined', async () => {
    const s = await setup();
    const [a, b, c] = [
      await committeeReviewer(s),
      await committeeReviewer(s),
      await committeeReviewer(s),
    ];
    const first = await give(s, [a.memberId]).expect(200);
    await give(s, [b.memberId]).then((x) => expect(x.status).toBe(200));
    await give(s, [c.memberId]).then((x) => expect(x.status).toBe(422));
    const mine = first.body.assignments.find(
      (x: { reviewer: { userId: string } }) => x.reviewer.userId === a.id,
    );
    await as(a.token)
      .post(`/assignments/${mine.id}/respond`, {
        accept: false,
        reason: 'Busy',
      })
      .expect(200);
    await give(s, [c.memberId]).then((x) => expect(x.status).toBe(200));
  });

  it('counts a committee member the paper is held for until they accept', async () => {
    const s = await setup();
    const a = await committeeReviewer(s);
    // Invited by e-mail, not on the committee yet: the paper is held for them.
    const held = await as(s.chair.token)
      .post(`/conferences/${s.conferenceId}/members`, {
        email: 'later@pending.example.test',
        displayName: 'Later Pending',
      })
      .expect(201);
    await give(s, [held.body.member.id]).then((x) =>
      expect(x.status).toBe(200),
    );
    await give(s, [a.memberId]).then((x) => expect(x.status).toBe(200));
    const c = await committeeReviewer(s);
    await give(s, [c.memberId]).then((x) => expect(x.status).toBe(422));
  });
});
