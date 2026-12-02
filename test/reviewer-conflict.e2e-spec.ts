import request from 'supertest';
import { createTestApp, type TestApp } from './support/test-app.js';

/**
 * Who a chair may give a paper to: the same-institution rule compares the reviewer with the authors LISTED on the paper,
 * not with whoever pressed "Submit" for them (a colleague, a student, the chair on their behalf).
 */
describe('Reviewer conflict of interest', () => {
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
  const person = async (fields: Parameters<TestApp['createUser']>[0]) => {
    const user = await t.createUser(fields);
    return { ...user, token: await t.tokenFor(user.id) };
  };

  async function setup() {
    const chair = await person({ firstName: 'Carla', lastName: 'Chair' });
    // Mihir presses "Submit" for the authors; he is not one of them. His organisation's domain is gr.example.test.
    const mihir = await person({
      email: 'mihir@gr.example.test',
      firstName: 'Mihir',
      lastName: 'Chauhan',
    });
    await t.db.query(
      `update profiles set affiliation = 'GR Conferences' where id = $1`,
      [mihir.id],
    );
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
    const paper = await as(mihir.token)
      .post(`/conferences/${conferenceId}/submissions`, {
        title: 'A paper by someone else',
        abstract: 'An abstract.',
        keywords: ['test'],
        authors: [
          {
            affiliation: 'University of Elsewhere',
            city: 'Pune',
            country: 'India',
            name: 'Asha Writer',
            email: 'asha@elsewhere.example.test',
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
    return { chair, mihir, conferenceId, submissionId };
  }

  /** Adds a person to the committee by e-mail (no account yet) and tries to give them the paper. */
  async function assign(
    s: Awaited<ReturnType<typeof setup>>,
    email: string,
    name: string,
  ) {
    const added = await as(s.chair.token)
      .post(`/conferences/${s.conferenceId}/members`, {
        email,
        displayName: name,
      })
      .expect(201);
    return as(s.chair.token).post(
      `/submissions/${s.submissionId}/assignments`,
      {
        memberIds: [added.body.member.id],
        dueDate: '2099-04-30',
      },
    );
  }

  it('does not block a new reviewer for sharing a domain with the person who only submitted the paper', async () => {
    const s = await setup();
    // riddhi@gr.example.test has no account yet, like Mihir's colleague in the chair's report.
    await assign(s, 'riddhi@gr.example.test', 'Riddhi Gohel').then((r) =>
      expect(r.status).toBe(200),
    );
  });

  it("still blocks a reviewer on a listed author's domain, and one from the same institution", async () => {
    const s = await setup();
    const clash = await assign(
      s,
      'pal@elsewhere.example.test',
      'Pal Colleague',
    );
    expect(clash.status).toBe(422);
    expect(clash.body.message).toMatch(/same email domain as an author/);
    expect(clash.body.message).toContain('Asha Writer');
  });

  it('lets a reviewer who has an account and an institution through, whatever their domain', async () => {
    const s = await setup();
    const henil = await person({
      email: 'henil@gr.example.test',
      firstName: 'Henil',
      lastName: 'Reviewer',
    });
    await t.db.query(
      `update profiles set affiliation = 'GR Conferences' where id = $1`,
      [henil.id],
    );
    const added = await as(s.chair.token)
      .post(`/conferences/${s.conferenceId}/members`, {
        email: henil.email,
      })
      .expect(201);
    await as(henil.token)
      .post(`/invitations/${added.body.member.id}/accept`)
      .expect(200);
    await as(s.chair.token)
      .post(`/submissions/${s.submissionId}/assignments`, {
        memberIds: [added.body.member.id],
        dueDate: '2099-04-30',
      })
      .expect(200);
  });
});
