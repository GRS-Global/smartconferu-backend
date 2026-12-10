import request from 'supertest';
import {
  createTestApp,
  type TestApp,
  type TestUser,
} from './support/test-app.js';

interface Registration {
  attendance: string | null;
  presenterEmail: string | null;
  presenterName: string | null;
  note: string | null;
  updatedAt: string | null;
}

describe('Attendance of accepted papers and each author’s payment', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());
  afterEach(() => t.reset());

  const http = () => request(t.app.getHttpServer());
  const api = (path: string) => `/api/v1${path}`;

  async function person(
    fields: Parameters<TestApp['createUser']>[0] = {},
  ): Promise<TestUser & { token: string }> {
    const user = await t.createUser(fields);
    return { ...user, token: await t.tokenFor(user.id) };
  }

  const as = (token: string) => ({
    get: (path: string) =>
      http().get(api(path)).set('Authorization', `Bearer ${token}`),
    post: (path: string, body?: object) =>
      http()
        .post(api(path))
        .set('Authorization', `Bearer ${token}`)
        .send(body ?? {}),
    put: (path: string, body: object) =>
      http().put(api(path)).set('Authorization', `Bearer ${token}`).send(body),
    patch: (path: string, body: object) =>
      http()
        .patch(api(path))
        .set('Authorization', `Bearer ${token}`)
        .send(body),
  });

  /** A live conference, its chair, and two papers by `author` (the second with a co-author). */
  async function setup() {
    const chair = await person({ firstName: 'Carla', lastName: 'Chair' });
    const author = await person({ firstName: 'Ada', lastName: 'Author' });
    const outsider = await person();
    const admin = await person();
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
      })
      .expect(201);
    const conferenceId = created.body.id as string;
    // Fees are in EUR, and acceptances need the registration link.
    await as(chair.token)
      .patch(`/conferences/${conferenceId}`, {
        currency: 'eur',
        registrationUrl: 'https://icx.example.org/register',
        registrationDeadline: '2027-02-28',
      })
      .expect(200);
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
    const submit = async (title: string) =>
      (
        await as(author.token)
          .post(`/conferences/${conferenceId}/submissions`, {
            title,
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
              {
                affiliation: 'Test University',
                city: 'Pune',
                country: 'India',
                name: 'Ben Second',
                email: 'Ben.Second@uni.example',
              },
            ],
          })
          .expect(201)
      ).body.id as string;
    const submissionId = await submit('Graph networks for protein folding');
    const otherId = await submit('A second paper');
    const types = await as(chair.token)
      .get(`/conferences/${conferenceId}/decision-types`)
      .expect(200);
    const typeOf = (outcome: string) =>
      (types.body as Array<{ id: string; outcome: string }>).find(
        (d) => d.outcome === outcome,
      )!.id;
    const decide = (id: string, outcome: string) =>
      as(chair.token)
        .post(`/submissions/${id}/decision`, {
          decisionTypeId: typeOf(outcome),
        })
        .expect(200);
    return {
      chair,
      author,
      outsider,
      conferenceId,
      submissionId,
      otherId,
      decide,
    };
  }

  const attendance = {
    attendance: 'physical',
    presenterEmail: 'ben.second@uni.example',
    note: 'Presents in session 2',
  };

  /** A record of one author of the paper, as the chair saves it. */
  const authorRecord = (
    submissionId: string,
    who: { name: string; email: string },
    over: Record<string, unknown> = {},
  ) => ({
    category: 'author',
    submissionId,
    name: who.name,
    email: who.email,
    affiliation: null,
    country: null,
    attendance: null,
    registered: true,
    payment: 'paid',
    amount: 250,
    currency: null,
    method: 'online',
    paidOn: '2026-11-20',
    transactionRef: 'TX-4411',
    payerName: who.name,
    signatureId: null,
    note: null,
    ...over,
  });

  it("lets a chair record an accepted paper's attendance and presenter", async () => {
    const s = await setup();

    // Not before the paper is accepted.
    const early = await as(s.chair.token)
      .put(`/submissions/${s.submissionId}/registration`, attendance)
      .expect(422);
    expect(early.body.message).toMatch(/once the paper is accepted/);
    const pending = await as(s.chair.token)
      .get(`/submissions/${s.submissionId}`)
      .expect(200);
    expect(pending.body.registration).toBeNull();

    await s.decide(s.submissionId, 'accept');
    const accepted = await as(s.chair.token)
      .get(`/submissions/${s.submissionId}`)
      .expect(200);
    expect(accepted.body.registration).toEqual({
      attendance: null,
      presenterEmail: null,
      presenterName: null,
      note: null,
      updatedAt: null,
      payments: { authors: 2, paid: 0, waived: 0, registered: 0 },
    });

    const saved = await as(s.chair.token)
      .put(`/submissions/${s.submissionId}/registration`, attendance)
      .expect(200);
    const registration = saved.body.registration as Registration;
    // The presenter is matched case-insensitively and kept as written on the paper.
    expect(registration).toMatchObject({
      attendance: 'physical',
      presenterEmail: 'Ben.Second@uni.example',
      presenterName: 'Ben Second',
      note: 'Presents in session 2',
    });
    expect(registration.updatedAt).toEqual(expect.any(String));

    // A payment is no longer part of the paper.
    await as(s.chair.token)
      .put(`/submissions/${s.submissionId}/registration`, {
        ...attendance,
        payment: 'paid',
      })
      .expect(400);

    // No email goes to the authors.
    await t.sendQueuedEmails();
    expect(t.outbox().filter((m) => /attendance/i.test(m.subject))).toEqual([]);

    // The Activity Logs show the change.
    const log = await as(s.chair.token)
      .get(`/conferences/${s.conferenceId}/activity`)
      .expect(200);
    const entries = (
      log.body.entries as Array<{
        module: string;
        description: string;
        previousValue: string | null;
        newValue: string | null;
      }>
    ).filter((e) => e.module === 'Registration');
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      description: 'Recorded the attendance of ICX-1.',
      previousValue: 'Attendance not known',
      newValue: 'Physical · Ben.Second@uni.example',
    });
  });

  it('refuses bad values, a presenter who is not an author, and anyone but a chair', async () => {
    const s = await setup();
    await s.decide(s.submissionId, 'accept');
    const path = `/submissions/${s.submissionId}/registration`;

    await as(s.chair.token)
      .put(path, { ...attendance, attendance: 'hybrid' })
      .expect(400);
    const stranger = await as(s.chair.token)
      .put(path, { ...attendance, presenterEmail: 'someone@else.example' })
      .expect(400);
    expect(stranger.body.message).toMatch(/one of the paper/);

    await as(s.author.token).put(path, attendance).expect(403);
    await as(s.outsider.token).put(path, attendance).expect(404);
  });

  it('keeps a payment for every author of the paper, under the same paper', async () => {
    const s = await setup();
    await s.decide(s.submissionId, 'accept');
    const records = `/conferences/${s.conferenceId}/participants`;
    const ada = await as(s.chair.token)
      .post(
        records,
        authorRecord(s.submissionId, {
          name: 'Ada Author',
          email: s.author.email,
        }),
      )
      .expect(201);
    const ben = await as(s.chair.token)
      .post(
        records,
        authorRecord(
          s.submissionId,
          { name: 'Ben Second', email: 'ben.second@uni.example' },
          { amount: 120, currency: 'USD', method: 'offline' },
        ),
      )
      .expect(201);
    // Each paid fee gets the next receipt number of the conference; the currency is its own or the conference's.
    expect(ada.body).toMatchObject({
      category: 'author',
      paperId: 'ICX-1',
      registered: true,
      currency: 'EUR',
      receiptNo: 1,
      onAuthorList: true,
    });
    expect(ada.body.authorId).toEqual(expect.any(String));
    expect(ben.body).toMatchObject({ currency: 'USD', receiptNo: 2 });

    // Both on the paper for the chair.
    const chairView = await as(s.chair.token)
      .get(`/submissions/${s.submissionId}`)
      .expect(200);
    expect(
      (chairView.body.participants as Array<{ name: string }>).map(
        (p) => p.name,
      ),
    ).toEqual(['Ada Author', 'Ben Second']);
    expect(chairView.body.registration.payments).toEqual({
      authors: 2,
      paid: 2,
      waived: 0,
      registered: 2,
    });

    // The author sees only their own, once told the paper is accepted.
    const unsent = await as(s.author.token)
      .get(`/submissions/${s.submissionId}`)
      .expect(200);
    expect(unsent.body.participants).toEqual([]);
    await as(s.chair.token)
      .post(`/submissions/${s.submissionId}/decision/notify`)
      .expect(200);
    const told = await as(s.author.token)
      .get(`/submissions/${s.submissionId}`)
      .expect(200);
    expect(told.body.participants).toHaveLength(1);
    expect(told.body.participants[0]).toMatchObject({
      name: 'Ada Author',
      payment: 'paid',
      receiptNo: 1,
      note: null,
      participation: null,
    });

    // Not paid any more, then paid again: the receipt number stays.
    const unpaid = await as(s.chair.token)
      .put(
        `${records}/${ada.body.id}`,
        authorRecord(
          s.submissionId,
          { name: 'Ada Author', email: s.author.email },
          {
            payment: 'not_paid',
            amount: null,
            method: null,
            paidOn: null,
            transactionRef: null,
            payerName: null,
          },
        ),
      )
      .expect(200);
    expect(unpaid.body.receiptNo).toBe(1);
    const again = await as(s.chair.token)
      .put(
        `${records}/${ada.body.id}`,
        authorRecord(s.submissionId, {
          name: 'Ada Author',
          email: s.author.email,
        }),
      )
      .expect(200);
    expect(again.body.receiptNo).toBe(1);

    // A fee is recorded only for someone registered.
    const unregistered = await as(s.chair.token)
      .put(
        `${records}/${ada.body.id}`,
        authorRecord(
          s.submissionId,
          { name: 'Ada Author', email: s.author.email },
          { registered: false },
        ),
      )
      .expect(400);
    expect(unregistered.body.message).toBe(
      'Mark them as Registered before recording a payment.',
    );

    // One record per author of a paper.
    const twice = await as(s.chair.token)
      .post(
        records,
        authorRecord(s.submissionId, {
          name: 'Ada',
          email: s.author.email.toUpperCase(),
        }),
      )
      .expect(409);
    expect(twice.body.message).toMatch(/already has a record/);
  });

  it('keeps the records when the decision changes, hiding them until the paper is accepted again', async () => {
    const s = await setup();
    await s.decide(s.submissionId, 'accept');
    await as(s.chair.token)
      .put(`/submissions/${s.submissionId}/registration`, attendance)
      .expect(200);
    await as(s.chair.token)
      .post(
        `/conferences/${s.conferenceId}/participants`,
        authorRecord(s.submissionId, {
          name: 'Ada Author',
          email: s.author.email,
        }),
      )
      .expect(201);

    await s.decide(s.submissionId, 'reject');
    const rejected = await as(s.chair.token)
      .get(`/submissions/${s.submissionId}`)
      .expect(200);
    expect(rejected.body.registration).toBeNull();
    expect(rejected.body.participants).toEqual([]);
    await as(s.chair.token)
      .put(`/submissions/${s.submissionId}/registration`, attendance)
      .expect(422);

    // "Registered" counts as accepted too.
    await s.decide(s.submissionId, 'registered');
    const back = await as(s.chair.token)
      .get(`/submissions/${s.submissionId}`)
      .expect(200);
    expect(back.body.registration).toMatchObject({ attendance: 'physical' });
    expect(back.body.participants[0]).toMatchObject({ payment: 'paid' });
  });

  it("lists each paper's attendance for the chair's filters, and follows the author's name", async () => {
    const s = await setup();
    await s.decide(s.submissionId, 'accept');
    await s.decide(s.otherId, 'accept');
    await as(s.chair.token)
      .put(`/submissions/${s.submissionId}/registration`, attendance)
      .expect(200);
    await as(s.chair.token)
      .put(`/submissions/${s.otherId}/registration`, {
        attendance: 'virtual',
        presenterEmail: s.author.email,
        note: null,
      })
      .expect(200);

    const list = await as(s.chair.token)
      .get(`/conferences/${s.conferenceId}/submissions`)
      .expect(200);
    const byId = Object.fromEntries(
      (list.body as Array<{ id: string; registration: Registration }>).map(
        (p) => [p.id, p.registration],
      ),
    );
    expect(byId[s.submissionId]).toMatchObject({ attendance: 'physical' });
    expect(byId[s.otherId]).toMatchObject({
      attendance: 'virtual',
      presenterName: 'Ada Author',
    });

    // The presenter is kept by email, so the name shown follows the author list.
    await t.db.query(
      `update submission_authors set name = 'Ada A. Author' where submission_id = $1 and position = 0`,
      [s.otherId],
    );
    const again = await as(s.chair.token)
      .get(`/submissions/${s.otherId}`)
      .expect(200);
    expect(again.body.registration.presenterName).toBe('Ada A. Author');

    // Deleting a paper deletes its registration.
    await as(s.chair.token)
      .post(`/conferences/${s.conferenceId}/submissions/delete`, {
        ids: [s.otherId],
      })
      .expect(200);
    const rows = await t.db.query(
      'select submission_id from submission_registrations',
    );
    expect(rows.rows).toEqual([{ submission_id: s.submissionId }]);
  });
});
