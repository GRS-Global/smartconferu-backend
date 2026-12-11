import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import request from 'supertest';
import { MIGRATIONS_DIR } from './db/local-db.js';
import {
  createTestApp,
  type TestApp,
  type TestUser,
} from './support/test-app.js';

/**
 * QA pass on recording a participant's payment and the payment-receipt settings (registration
 * module). Complements participants / receipts / registration e2e specs; it does not repeat them.
 */

interface Participant {
  id: string;
  email: string;
  name: string;
  payment: string;
  amount: number | null;
  currency: string | null;
  receiptNo: number | null;
  receiptSentAt: string | null;
  signatureId: string | null;
  receipt: { fileName: string } | null;
}

const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]);
const PDF = Buffer.from('%PDF-1.7\n%%EOF\n');
const ZERO_UUID = '00000000-0000-4000-8000-000000000000';

const dayOffset = (days: number) => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

describe('Payments and receipts: QA pass', () => {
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

  const as = (token: string) => {
    const auth = { Authorization: `Bearer ${token}` };
    return {
      get: (path: string) => http().get(api(path)).set(auth),
      post: (path: string, body?: object) =>
        http()
          .post(api(path))
          .set(auth)
          .send(body ?? {}),
      put: (path: string, body: object) =>
        http().put(api(path)).set(auth).send(body),
      patch: (path: string, body: object) =>
        http().patch(api(path)).set(auth).send(body),
      delete: (path: string) => http().delete(api(path)).set(auth),
      upload: (path: string, data: Buffer, name: string) =>
        http().post(api(path)).set(auth).attach('file', data, name),
    };
  };

  /** A live conference in USD, owned by `chair`. */
  async function liveConference(
    chair: { token: string },
    adminToken: string,
    acronym: string,
  ) {
    const created = await as(chair.token)
      .post('/conferences', { acronym, title: `${acronym} conference` })
      .expect(201);
    const id = created.body.id as string;
    await as(chair.token)
      .patch(`/conferences/${id}`, {
        currency: 'USD',
        registrationUrl: 'https://qa.example.org/register',
      })
      .expect(200);
    await as(adminToken)
      .post(`/admin/conferences/${id}/decision`, { approve: true })
      .expect(204);
    await as(chair.token).post(`/conferences/${id}/cfp/publish`).expect(200);
    await as(adminToken)
      .post(`/admin/conferences/${id}/cfp/decision`, { approve: true })
      .expect(204);
    return id;
  }

  /**
   * Conference QA 2027 (USD) with an accepted, notified paper by `author`; a second conference of
   * `otherChair`; a track chair, a reviewer (assigned to the paper) and a second author.
   */
  async function setup() {
    const chair = await person({ firstName: 'Carla', lastName: 'Chair' });
    const author = await person({ firstName: 'Ada', lastName: 'Author' });
    const author2 = await person({ firstName: 'Eve', lastName: 'Other' });
    const outsider = await person();
    const otherChair = await person({ firstName: 'Olga', lastName: 'Other' });
    const trackChair = await person({ firstName: 'Tina', lastName: 'Track' });
    const reviewer = await person({ firstName: 'Rey', lastName: 'Viewer' });
    const admin = await person();
    await t.db.query('update users set is_super_admin = true where id = $1', [
      admin.id,
    ]);
    await t.db.query(
      `insert into user_mfa (user_id, totp_secret, enabled_at) values ($1, 'x', now())`,
      [admin.id],
    );
    const adminToken = await t.tokenFor(admin.id, true);
    const conferenceId = await liveConference(chair, adminToken, 'QA 2027');
    const otherId = await liveConference(otherChair, adminToken, 'OTH 2027');
    for (const [who, role] of [
      [trackChair, 'track_chair'],
      [reviewer, 'reviewer'],
    ] as const) {
      await t.db.query(
        `insert into conference_members (conference_id, user_id, role, status) values ($1, $2, $3, 'active')`,
        [conferenceId, who.id, role],
      );
    }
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
                country: 'India',
                name: 'Ada Author',
                email: author.email,
                corresponding: true,
              },
            ],
          })
          .expect(201)
      ).body.id as string;
    const paper = await submit('Graph networks for protein folding');
    const types = await as(chair.token)
      .get(`/conferences/${conferenceId}/decision-types`)
      .expect(200);
    const typeOf = (outcome: string) =>
      (types.body as Array<{ id: string; outcome: string }>).find(
        (d) => d.outcome === outcome,
      )!.id;
    await as(chair.token)
      .post(`/submissions/${paper}/decision`, {
        decisionTypeId: typeOf('accept'),
      })
      .expect(200);
    await as(chair.token)
      .post(`/submissions/${paper}/decision/notify`)
      .expect(200);
    await t.db.query(
      `insert into review_assignments (submission_id, reviewer_id, status) values ($1, $2, 'accepted')`,
      [paper, reviewer.id],
    );

    const records = `/conferences/${conferenceId}/participants`;
    let counter = 0;
    /** A paid standard participant body; every call gets its own email. */
    const body = (over: object = {}) => {
      counter += 1;
      return {
        category: 'standard',
        submissionId: null,
        name: `Delegate ${counter}`,
        email: `delegate${counter}@delegates.example`,
        affiliation: null,
        country: null,
        attendance: null,
        registered: true,
        payment: 'paid',
        amount: 100,
        currency: null,
        method: 'online',
        paidOn: '2026-11-21',
        transactionRef: `TX-${counter}`,
        payerName: null,
        signatureId: null,
        note: null,
        ...over,
      };
    };
    const record = (over: object = {}, token = chair.token, path = records) =>
      as(token).post(path, body(over));
    const unpaid = {
      payment: 'not_paid',
      amount: null,
      method: null,
      paidOn: null,
      transactionRef: null,
      payerName: null,
    };
    const list = async () =>
      (await as(chair.token).get(records).expect(200)).body as Participant[];
    const dbRow = async (id: string) =>
      (
        await t.db.query<Record<string, unknown>>(
          'select * from conference_participants where id = $1',
          [id],
        )
      ).rows[0];
    const count = async () =>
      Number(
        (
          await t.db.query<{ n: string }>(
            'select count(*) n from conference_participants',
          )
        ).rows[0].n,
      );
    const send = (ids: string[], token = chair.token, id = conferenceId) =>
      as(token).post(`/conferences/${id}/receipts/send`, {
        participantIds: ids,
      });
    return {
      chair,
      author,
      author2,
      outsider,
      otherChair,
      trackChair,
      reviewer,
      adminToken,
      adminId: admin.id,
      conferenceId,
      otherId,
      paper,
      records,
      body,
      record,
      unpaid,
      list,
      dbRow,
      count,
      send,
    };
  }
  type S = Awaited<ReturnType<typeof setup>>;

  const addSignature = (
    token: string,
    conferenceId: string,
    name: string,
    file: Buffer = PNG,
    fileName = 'signature.png',
    designation = 'Director',
  ) =>
    http()
      .post(api(`/conferences/${conferenceId}/receipt-signatures`))
      .set('Authorization', `Bearer ${token}`)
      .field('name', name)
      .field('designation', designation)
      .attach('file', file, fileName);

  /** The receipt emails sent so far (the decision emails etc. are left out). */
  const receiptMails = () =>
    t.outbox().filter((m) => /payment receipt/i.test(m.subject));
  const linkOf = (html: string) => /\/receipt\/([\w-]+)/.exec(html)![1];

  const design = (label: string) => ({
    version: 2,
    elements: [{ id: 't1', type: 'text', name: label, text: '{{receiptNo}}' }],
  });

  // ---------------------------------------------------------------------------------------------
  describe('who may record, change and delete a payment', () => {
    it('lets only the chairs (and a verified super admin) in; everyone else gets 401 / 403 / 404 and nothing changes', async () => {
      const s = await setup();
      const paid = (await s.record().expect(201)).body as Participant;
      const before = await s.dbRow(paid.id);
      const base = s.records;
      const receiptPath = `${base}/${paid.id}/receipt-data`;
      const put = { ...s.body(), name: 'Hijacked', amount: 1 };

      type Call = (token?: string) => request.Test;
      const withToken = (r: request.Test, token?: string) =>
        token ? r.set('Authorization', `Bearer ${token}`) : r;
      const calls: Array<[string, Call]> = [
        ['list', (k) => withToken(http().get(api(base)), k)],
        ['create', (k) => withToken(http().post(api(base)).send(s.body()), k)],
        [
          'update',
          (k) =>
            withToken(
              http()
                .put(api(`${base}/${paid.id}`))
                .send(put),
              k,
            ),
        ],
        [
          'delete',
          (k) => withToken(http().delete(api(`${base}/${paid.id}`)), k),
        ],
        ['receipt data', (k) => withToken(http().get(api(receiptPath)), k)],
        [
          'send',
          (k) =>
            withToken(
              http()
                .post(api(`/conferences/${s.conferenceId}/receipts/send`))
                .send({ participantIds: [paid.id] }),
              k,
            ),
        ],
        [
          'settings read',
          (k) =>
            withToken(
              http().get(
                api(`/conferences/${s.conferenceId}/registration-settings`),
              ),
              k,
            ),
        ],
        [
          'settings save',
          (k) =>
            withToken(
              http()
                .put(
                  api(`/conferences/${s.conferenceId}/registration-settings`),
                )
                .send({
                  organiserName: 'Evil',
                  organiserLogoId: null,
                  participationFormOpen: true,
                }),
              k,
            ),
        ],
        [
          'designs read',
          (k) =>
            withToken(
              http().get(api(`/conferences/${s.conferenceId}/receipt-designs`)),
              k,
            ),
        ],
        [
          'design add',
          (k) =>
            withToken(
              http()
                .post(api(`/conferences/${s.conferenceId}/receipt-designs`))
                .send({
                  name: 'X',
                  templateKey: 'classic',
                  design: design('x'),
                }),
              k,
            ),
        ],
        [
          'signatures read',
          (k) =>
            withToken(
              http().get(
                api(`/conferences/${s.conferenceId}/receipt-signatures`),
              ),
              k,
            ),
        ],
        [
          'attach file',
          (k) =>
            withToken(
              http()
                .post(api(`${base}/${paid.id}/receipt`))
                .attach('file', PDF, 'p.pdf'),
              k,
            ),
        ],
      ];

      const denied: Array<[string, string | undefined, number]> = [
        ['signed out', undefined, 401],
        ['author', s.author.token, 403],
        ['reviewer', s.reviewer.token, 403],
        ['stranger', s.outsider.token, 404],
        ['chair of another conference', s.otherChair.token, 404],
      ];
      for (const [who, token, status] of denied) {
        for (const [what, call] of calls) {
          const res = await call(token);
          expect(
            res.status,
            `${who} → ${what} (${JSON.stringify(res.body)})`,
          ).toBe(status);
        }
      }
      // Nothing changed.
      expect(await s.count()).toBe(1);
      expect(await s.dbRow(paid.id)).toEqual(before);
      expect(
        (
          await t.db.query(
            `select 1 from registration_settings where conference_id = $1`,
            [s.conferenceId],
          )
        ).rows,
      ).toEqual([]);
      expect(
        (
          await as(s.chair.token).get(
            `/conferences/${s.conferenceId}/receipt-designs`,
          )
        ).body,
      ).toEqual([]);
    });

    it('treats a track chair as a chair (documented: they see and edit every payment of the conference)', async () => {
      const s = await setup();
      const made = await s.record({}, s.trackChair.token).expect(201);
      await as(s.trackChair.token).get(s.records).expect(200);
      await as(s.trackChair.token)
        .put(`${s.records}/${made.body.id}`, s.body({ amount: 55 }))
        .expect(200);
      await as(s.trackChair.token)
        .delete(`${s.records}/${made.body.id}`)
        .expect(204);
    });

    it('lets a super admin in only inside a two-step-verified session', async () => {
      const s = await setup();
      await as(s.adminToken).get(s.records).expect(200);
      const plain = await t.tokenFor(s.adminId, false);
      const res = await as(plain).get(s.records);
      expect([403, 404]).toContain(res.status);
    });

    it("never lets a chair reach another conference's participant through their own conference path", async () => {
      const s = await setup();
      const mine = (await s.record().expect(201)).body as Participant;
      const theirs = (
        await s
          .record(
            {},
            s.otherChair.token,
            `/conferences/${s.otherId}/participants`,
          )
          .expect(201)
      ).body as Participant;
      const before = await s.dbRow(theirs.id);
      const mixed = `${s.records}/${theirs.id}`;
      await as(s.chair.token)
        .put(mixed, s.body({ name: 'Taken over' }))
        .expect(404);
      await as(s.chair.token).delete(mixed).expect(404);
      await as(s.chair.token).get(`${mixed}/receipt-data`).expect(404);
      await as(s.chair.token).get(`${mixed}/receipt`).expect(404);
      await as(s.chair.token)
        .upload(`${mixed}/receipt`, PDF, 'x.pdf')
        .expect(404);
      await as(s.chair.token).get(`${mixed}/participation`).expect(404);
      expect(await s.dbRow(theirs.id)).toEqual(before);
      expect((await s.list()).map((p) => p.id)).toEqual([mine.id]);
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('what a payment may contain', () => {
    it.each([
      ['amount zero', { amount: 0 }],
      ['negative amount', { amount: -5 }],
      ['amount of a billion', { amount: 1_000_000_000 }],
      ['amount far too large', { amount: 1e21 }],
      ['three decimals', { amount: 10.005 }],
      ['amount as text', { amount: '100' }],
      ['amount as text with a sign', { amount: '₹100' }],
      ['amount as boolean', { amount: true }],
      ['amount as list', { amount: [100] }],
      ['paid without an amount', { amount: null }],
      ['paid with the amount left out', { amount: undefined }],
      ['one-letter currency', { currency: 'U' }],
      ['four-letter currency', { currency: 'EURO' }],
      ['currency with a digit', { currency: 'US1' }],
      ['currency with a symbol', { currency: '$$$' }],
      ['currency as number', { currency: 123 }],
      ['unknown method', { method: 'bitcoin' }],
      ['method in capitals', { method: 'ONLINE' }],
      ['payment in capitals', { payment: 'PAID' }],
      ['unknown payment status', { payment: 'refunded' }],
      ['payment left out', { payment: undefined }],
      ['date that does not exist', { paidOn: '2026-02-30' }],
      ['date in words', { paidOn: 'yesterday' }],
      ['day-first date', { paidOn: '21/11/2026' }],
      ['date with a time', { paidOn: '2026-11-21T10:00:00Z' }],
      ['date two days ahead', { paidOn: dayOffset(2) }],
      ['date in 2999', { paidOn: '2999-01-01' }],
      ['date before 2000', { paidOn: '1999-12-31' }],
      ['date as number', { paidOn: 20261121 }],
      ['transaction id of 201 characters', { transactionRef: 'x'.repeat(201) }],
      ['payer of 201 characters', { payerName: 'p'.repeat(201) }],
      ['note of 1001 characters', { note: 'n'.repeat(1001) }],
      ['affiliation of 301 characters', { affiliation: 'a'.repeat(301) }],
      ['country of 101 characters', { country: 'c'.repeat(101) }],
      ['name of 201 characters', { name: 'N'.repeat(201) }],
      ['empty name', { name: '' }],
      ['blank name', { name: '   ' }],
      ['name as number', { name: 42 }],
      ['not an email', { email: 'not-an-email' }],
      ['email of 330 characters', { email: `${'a'.repeat(320)}@x.example` }],
      ['registered left out', { registered: undefined }],
      ['registered as text', { registered: 'yes' }],
      ['unknown category', { category: 'vip' }],
      ['unknown attendance', { attendance: 'both' }],
      ['unknown field', { discount: 10 }],
      ['status the server decides', { receiptNo: 99 }],
      ['id sent by the client', { id: ZERO_UUID }],
      ['signature that is not an id', { signatureId: 'abc' }],
      ['paper for a standard participant', { submissionId: ZERO_UUID }],
      ['author without a paper', { category: 'author' }],
      [
        'author on a paper that does not exist',
        { category: 'author', submissionId: ZERO_UUID },
      ],
      ['paid but not registered', { registered: false }],
      [
        'amount on a fee that is not paid',
        {
          payment: 'not_paid',
          method: null,
          paidOn: null,
          transactionRef: null,
        },
      ],
      [
        'method on a waived fee',
        { payment: 'waived', amount: null, paidOn: null, transactionRef: null },
      ],
      [
        'waived but not registered',
        {
          payment: 'waived',
          registered: false,
          amount: null,
          method: null,
          paidOn: null,
          transactionRef: null,
        },
      ],
      [
        'currency on a fee that is not paid',
        {
          payment: 'not_paid',
          amount: null,
          method: null,
          paidOn: null,
          transactionRef: null,
          currency: 'USD',
        },
      ],
    ])('refuses %s and records nothing', async (_label, over) => {
      const s = await setup();
      const res = await s.record(over);
      expect(res.status, JSON.stringify(res.body)).toBe(400);
      expect(res.body.message).toEqual(expect.any(String));
      expect(await s.count()).toBe(0);
    });

    it('answers 400, not a server error, to an amount written in exponent form (1e-7)', async () => {
      const s = await setup();
      const res = await s.record({ amount: 1e-7 });
      expect(res.status).toBe(400);
      expect(await s.count()).toBe(0);
    });

    it('refuses a body that is not an object', async () => {
      const s = await setup();
      await as(s.chair.token)
        .post(s.records, [] as unknown as object)
        .expect(400);
      const res = await http()
        .post(api(s.records))
        .set('Authorization', `Bearer ${s.chair.token}`)
        .set('Content-Type', 'application/json')
        .send('{"name": ');
      expect(res.status).toBe(400);
      expect(await s.count()).toBe(0);
    });

    it('accepts the limits, normalises text, and keeps unicode', async () => {
      const s = await setup();
      const check = async (over: object, expected: object) => {
        const res = await s.record(over);
        expect(res.status, JSON.stringify(res.body)).toBe(201);
        expect(res.body).toMatchObject(expected);
        return res.body as Participant;
      };
      await check({ amount: 0.01 }, { amount: 0.01 });
      await check({ amount: 999_999_999.99 }, { amount: 999_999_999.99 });
      await check({ amount: 10.1 }, { amount: 10.1 });
      await check({ paidOn: dayOffset(0) }, { paidOn: dayOffset(0) });
      await check({ paidOn: dayOffset(1) }, { paidOn: dayOffset(1) });
      await check({ paidOn: '2000-01-01' }, { paidOn: '2000-01-01' });
      await check({ paidOn: null }, { paidOn: null });
      await check({ currency: ' eur ' }, { currency: 'EUR' });
      await check({ name: 'N'.repeat(200) }, {});
      await check({ note: 'n'.repeat(1000) }, {});
      await check({ transactionRef: 'x'.repeat(200) }, {});
      await check(
        {
          name: '  Zoë Ünal 山田太郎 🎓  ',
          payerName: '  Ünal Ltd  ',
          email: 'zoe@x.example',
        },
        { name: 'Zoë Ünal 山田太郎 🎓', payerName: 'Ünal Ltd' },
      );
      // Empty text means "none", not an empty string.
      await check(
        { transactionRef: '   ', note: '', affiliation: ' ' },
        { transactionRef: null, note: null, affiliation: null },
      );
      // A waived / unpaid fee with no details is fine, and has no receipt number.
      const waived = await check(
        { ...s.unpaid, payment: 'waived' },
        { payment: 'waived', receiptNo: null },
      );
      expect(waived.amount).toBeNull();
    });

    it('lets a payment be in a currency other than the conference currency, and shows it on the receipt', async () => {
      const s = await setup();
      const p = (
        await s.record({ amount: 125000, currency: 'inr' }).expect(201)
      ).body as Participant;
      expect(p.currency).toBe('INR');
      const r = await as(s.chair.token)
        .get(`${s.records}/${p.id}/receipt-data`)
        .expect(200);
      expect(r.body).toMatchObject({
        amount: 125000,
        currency: 'INR',
        amountInWords: 'One Lakh Twenty Five Thousand',
      });
    });

    it('records the same transaction id for two people (documented: there is no duplicate check)', async () => {
      const s = await setup();
      await s.record({ transactionRef: 'DUP-1' }).expect(201);
      const again = await s.record({ transactionRef: 'DUP-1' });
      // Suggested improvement: warn the chair. Today both are saved silently.
      expect(again.status).toBe(201);
    });

    it('refuses a second record for the same email (any capitals) in a conference, once for an author per paper', async () => {
      const s = await setup();
      await s.record({ email: 'Same@x.example' }).expect(201);
      await s.record({ email: 'same@X.EXAMPLE' }).expect(409);
      const asAuthor = (over: object = {}) =>
        s.record({
          category: 'author',
          submissionId: s.paper,
          email: s.author.email,
          name: 'Ada Author',
          ...over,
        });
      await asAuthor().expect(201);
      await asAuthor({ email: s.author.email.toUpperCase() }).expect(409);
      expect(await s.count()).toBe(2);
    });

    it('creates exactly one record when the same new participant is sent twice at once', async () => {
      const s = await setup();
      const one = s.body({ email: 'race@x.example' });
      const results = await Promise.all([
        as(s.chair.token).post(s.records, one),
        as(s.chair.token).post(s.records, one),
      ]);
      expect(results.map((r) => r.status).sort((a, b) => a - b)).toEqual([
        201, 409,
      ]);
      expect(await s.count()).toBe(1);
    });

    it('does not let an author be added on a paper that is not accepted', async () => {
      const s = await setup();
      const second = (
        await as(s.author.token)
          .post(`/conferences/${s.conferenceId}/submissions`, {
            title: 'Undecided',
            abstract: 'x',
            keywords: ['k'],
            authors: [
              {
                affiliation: 'U',
                country: 'India',
                name: 'Ada Author',
                email: s.author.email,
                corresponding: true,
              },
            ],
          })
          .expect(201)
      ).body.id as string;
      const res = await s.record({
        category: 'author',
        submissionId: second,
        email: s.author.email,
      });
      expect(res.status).toBe(422);
    });

    it('does not let the client pick the receipt number, and ignores a fee that is not paid', async () => {
      const s = await setup();
      const unpaid = (await s.record(s.unpaid).expect(201)).body as Participant;
      expect(unpaid.receiptNo).toBeNull();
      const paid = (await s.record().expect(201)).body as Participant;
      expect(paid.receiptNo).toBe(1);
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('changing and deleting a payment', () => {
    it('refuses bad changes with the record untouched', async () => {
      const s = await setup();
      const a = (await s.record({ email: 'a@x.example' }).expect(201))
        .body as Participant;
      const b = (await s.record({ email: 'b@x.example' }).expect(201))
        .body as Participant;
      const before = await s.dbRow(a.id);
      const put = (over: object, id = a.id) =>
        as(s.chair.token).put(`${s.records}/${id}`, {
          ...s.body({ email: 'a@x.example' }),
          ...over,
        });

      expect((await put({ email: 'B@x.example' })).status).toBe(409);
      expect((await put({ amount: 0 })).status).toBe(400);
      expect((await put({ amount: -1 })).status).toBe(400);
      expect((await put({ paidOn: dayOffset(3) })).status).toBe(400);
      expect((await put({ unknown: 1 })).status).toBe(400);
      expect((await put({ registered: false })).status).toBe(400);
      expect((await put({ payment: 'waived' })).status).toBe(400); // still has amount / method
      expect(
        (await put({ category: 'author', submissionId: null })).status,
      ).toBe(400);
      expect((await put({ signatureId: ZERO_UUID })).status).toBe(400);
      expect((await put({}, ZERO_UUID)).status).toBe(404);
      await as(s.chair.token)
        .put(`${s.records}/not-a-uuid`, s.body())
        .expect(400);
      await as(s.chair.token).delete(`${s.records}/not-a-uuid`).expect(400);
      const row = await s.dbRow(a.id);
      expect({ ...row, updated_at: null }).toEqual({
        ...before,
        updated_at: null,
      });
      expect((await s.list()).find((p) => p.id === b.id)!.amount).toBe(100);
    });

    it('changes a paid amount without changing the receipt number, and the receipt shows the new amount', async () => {
      const s = await setup();
      const p = (await s.record({ amount: 100 }).expect(201))
        .body as Participant;
      await s.record({ amount: 200 }).expect(201);
      const changed = await as(s.chair.token)
        .put(
          `${s.records}/${p.id}`,
          s.body({
            email: p.email,
            name: p.name,
            amount: 175.5,
            currency: 'EUR',
          }),
        )
        .expect(200);
      expect(changed.body).toMatchObject({
        receiptNo: 1,
        amount: 175.5,
        currency: 'EUR',
      });
      const r = await as(s.chair.token)
        .get(`${s.records}/${p.id}/receipt-data`)
        .expect(200);
      expect(r.body).toMatchObject({
        receiptNo: 1,
        amount: 175.5,
        currency: 'EUR',
        amountInWords: 'One Hundred And Seventy Five And Fifty Cents',
      });
    });

    it('takes the receipt away while the fee is not paid, and gives the same number and link back when paid again', async () => {
      const s = await setup();
      const p = (await s.record({ name: 'Pat Payer' }).expect(201))
        .body as Participant;
      const link = async () => {
        await s.send([p.id]).expect(200);
        await t.sendQueuedEmails();
        const mail = t
          .outbox()
          .filter((m) => m.to === p.email)
          .pop()!;
        return /\/receipt\/([A-Za-z0-9_-]+)/.exec(mail.html)![1];
      };
      const token = await link();
      await as(s.chair.token)
        .upload(`${s.records}/${p.id}/receipt`, PDF, 'proof.pdf')
        .expect(200);
      await http()
        .get(api(`/receipts/${token}`))
        .expect(200);

      const unpaid = await as(s.chair.token)
        .put(
          `${s.records}/${p.id}`,
          s.body({ ...s.unpaid, email: p.email, name: p.name }),
        )
        .expect(200);
      expect(unpaid.body).toMatchObject({
        payment: 'not_paid',
        amount: null,
        receipt: null,
        receiptNo: 1,
      });
      await as(s.chair.token)
        .get(`${s.records}/${p.id}/receipt-data`)
        .expect(404);
      await as(s.chair.token).get(`${s.records}/${p.id}/receipt`).expect(404);
      await http()
        .get(api(`/receipts/${token}`))
        .expect(404);
      const notSent = await s.send([p.id]).expect(200);
      expect(notSent.body).toMatchObject({
        sent: 0,
        notSent: [
          { participantId: p.id, reason: 'The fee is not recorded as Paid.' },
        ],
      });

      const repaid = await as(s.chair.token)
        .put(
          `${s.records}/${p.id}`,
          s.body({ email: p.email, name: p.name, amount: 80 }),
        )
        .expect(200);
      expect(repaid.body.receiptNo).toBe(1);
      const again = await http()
        .get(api(`/receipts/${token}`))
        .expect(200);
      expect(again.body).toMatchObject({ receiptNo: 1, amount: 80 });
    });

    it('keeps the already sent link working with the new figures after an edit (documented) and keeps the sent time', async () => {
      const s = await setup();
      const p = (await s.record({ amount: 100 }).expect(201))
        .body as Participant;
      await s.send([p.id]).expect(200);
      await t.sendQueuedEmails();
      const token = linkOf(receiptMails()[0].html);
      await as(s.chair.token)
        .put(
          `${s.records}/${p.id}`,
          s.body({ email: p.email, name: p.name, amount: 999 }),
        )
        .expect(200);
      const now = (await s.list()).find((x) => x.id === p.id)!;
      expect(now.receiptSentAt).toEqual(expect.any(String));
      // Suggested improvement: tell the chair the emailed receipt no longer matches.
      const shown = await http()
        .get(api(`/receipts/${token}`))
        .expect(200);
      expect(shown.body.amount).toBe(999);
    });

    it('deletes a participant with their receipt link and file, and the chair can add them again', async () => {
      const s = await setup();
      const p = (await s.record().expect(201)).body as Participant;
      await as(s.chair.token)
        .upload(`${s.records}/${p.id}/receipt`, PDF, 'proof.pdf')
        .expect(200);
      await s.send([p.id]).expect(200);
      await t.sendQueuedEmails();
      const token = linkOf(receiptMails()[0].html);
      await as(s.chair.token).delete(`${s.records}/${p.id}`).expect(204);
      await http()
        .get(api(`/receipts/${token}`))
        .expect(404);
      await as(s.chair.token).get(`${s.records}/${p.id}/receipt`).expect(404);
      await as(s.chair.token)
        .get(`${s.records}/${p.id}/receipt-data`)
        .expect(404);
      await as(s.chair.token).put(`${s.records}/${p.id}`, s.body()).expect(404);
      expect((await s.send([p.id]).expect(200)).body).toMatchObject({
        sent: 0,
        notSent: [
          {
            participantId: p.id,
            reason: 'Not a registration of this conference.',
          },
        ],
      });
      await s.record({ email: p.email }).expect(201);
    });

    it('chooses a signature only for a paid fee, from its own conference', async () => {
      const s = await setup();
      const mine = (
        await addSignature(s.chair.token, s.conferenceId, 'Mine').expect(201)
      ).body.id as string;
      const theirs = (
        await addSignature(s.otherChair.token, s.otherId, 'Theirs').expect(201)
      ).body.id as string;
      expect((await s.record({ signatureId: theirs })).status).toBe(400);
      const ok = (await s.record({ signatureId: mine }).expect(201))
        .body as Participant;
      expect(ok.signatureId).toBe(mine);
      // The choice is dropped when the fee stops being paid.
      const unpaid = await as(s.chair.token)
        .put(
          `${s.records}/${ok.id}`,
          s.body({
            ...s.unpaid,
            email: ok.email,
            name: ok.name,
            signatureId: mine,
          }),
        )
        .expect(200);
      expect(unpaid.body.signatureId).toBeNull();
      expect(await s.count()).toBe(1);
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('receipt numbers', () => {
    it('numbers paid fees 1, 2, 3 in order, skipping unpaid and waived ones, and each conference on its own', async () => {
      const s = await setup();
      const nos: Array<number | null> = [];
      for (const over of [
        {},
        s.unpaid,
        { ...s.unpaid, payment: 'waived' },
        {},
        {},
      ]) {
        nos.push(
          ((await s.record(over).expect(201)).body as Participant).receiptNo,
        );
      }
      expect(nos).toEqual([1, null, null, 2, 3]);
      const other = await s
        .record(
          {},
          s.otherChair.token,
          `/conferences/${s.otherId}/participants`,
        )
        .expect(201);
      expect(other.body.receiptNo).toBe(1);
    });

    it('gives unique, gap-free numbers when many are paid at once', async () => {
      const s = await setup();
      const results = await Promise.all(
        Array.from({ length: 8 }, () =>
          as(s.chair.token).post(s.records, s.body()),
        ),
      );
      expect(results.map((r) => r.status)).toEqual(Array(8).fill(201));
      const nos = results
        .map((r) => (r.body as Participant).receiptNo!)
        .sort((a, b) => a - b);
      expect(nos).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    });

    it('gives unique numbers when several unpaid fees are marked paid at once', async () => {
      const s = await setup();
      const made = await Promise.all(
        Array.from({ length: 5 }, () => s.record(s.unpaid).expect(201)),
      );
      const rows = made.map((m) => m.body as Participant);
      const results = await Promise.all(
        rows.map((p) =>
          as(s.chair.token).put(
            `${s.records}/${p.id}`,
            s.body({ email: p.email, name: p.name }),
          ),
        ),
      );
      expect(results.map((r) => r.status)).toEqual(Array(5).fill(200));
      const nos = results
        .map((r) => (r.body as Participant).receiptNo!)
        .sort((a, b) => a - b);
      expect(nos).toEqual([1, 2, 3, 4, 5]);
    });

    it('keeps a number on its person when an earlier one is paid again or edited', async () => {
      const s = await setup();
      const a = (await s.record().expect(201)).body as Participant;
      const b = (await s.record().expect(201)).body as Participant;
      await as(s.chair.token)
        .put(
          `${s.records}/${a.id}`,
          s.body({ email: a.email, name: a.name, amount: 5 }),
        )
        .expect(200);
      const list = await s.list();
      expect(list.find((p) => p.id === a.id)!.receiptNo).toBe(1);
      expect(list.find((p) => p.id === b.id)!.receiptNo).toBe(2);
    });

    it('never hands a number out twice, not even after the last receipt was deleted', async () => {
      const s = await setup();
      await s.record().expect(201);
      const b = (await s.record().expect(201)).body as Participant;
      expect(b.receiptNo).toBe(2);
      await as(s.chair.token).delete(`${s.records}/${b.id}`).expect(204);
      const c = (await s.record().expect(201)).body as Participant;
      expect(c.receiptNo).toBe(3);
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('receipt data', () => {
    it('prints the right amount, currency, words, name, date and method for different payments', async () => {
      const s = await setup();
      const get = async (over: object) => {
        const p = (await s.record(over).expect(201)).body as Participant;
        return (
          await as(s.chair.token)
            .get(`${s.records}/${p.id}/receipt-data`)
            .expect(200)
        ).body as Record<string, unknown>;
      };
      expect(await get({ amount: 1000 })).toMatchObject({
        amount: 1000,
        currency: 'USD',
        amountInWords: 'One Thousand',
      });
      expect(await get({ amount: 1_000_000 })).toMatchObject({
        amountInWords: 'One Million',
      });
      expect(await get({ amount: 100000, currency: 'INR' })).toMatchObject({
        amountInWords: 'One Lakh',
      });
      expect(await get({ amount: 12345.67, currency: 'GBP' })).toMatchObject({
        amountInWords:
          'Twelve Thousand Three Hundred And Forty Five And Sixty Seven Pence',
      });
      const nameless = await get({
        name: 'Zoë Ünal',
        payerName: null,
        method: null,
        paidOn: null,
      });
      expect(nameless).toMatchObject({
        name: 'Zoë Ünal',
        method: null,
        methodLabel: null,
        date: dayOffset(0),
        category: 'Standard',
        paperId: null,
        paperTitle: null,
      });
      expect(
        await get({ name: 'Zoë', payerName: 'Acme Ltd, 山田' }),
      ).toMatchObject({ name: 'Acme Ltd, 山田' });
      const student = await get({
        category: 'student',
        method: 'cash',
        transactionRef: null,
      });
      expect(student).toMatchObject({
        category: 'Student',
        methodLabel: 'Cash',
        reference: null,
      });
    });

    it('writes an amount under one unit without a leading "Zero"', async () => {
      const s = await setup();
      const p = (await s.record({ amount: 0.5 }).expect(201))
        .body as Participant;
      const r = await as(s.chair.token)
        .get(`${s.records}/${p.id}/receipt-data`)
        .expect(200);
      expect(r.body.amountInWords).toBe('Fifty Cents');
    });

    it('shows an author their own receipt only, and nothing to a reviewer, another author or a stranger', async () => {
      const s = await setup();
      const ada = (
        await s
          .record({
            category: 'author',
            submissionId: s.paper,
            email: s.author.email,
            name: 'Ada Author',
            payerName: 'Ada Payer Secret',
          })
          .expect(201)
      ).body as Participant;
      const path = `/submissions/${s.paper}/participants/${ada.id}/receipt-data`;
      await as(s.author.token).get(path).expect(200);
      await as(s.trackChair.token).get(path).expect(200);
      for (const who of [s.reviewer, s.author2, s.outsider, s.otherChair]) {
        const res = await as(who.token).get(path);
        expect([403, 404], `status ${res.status}`).toContain(res.status);
        expect(JSON.stringify(res.body)).not.toContain('Ada Payer Secret');
      }
      await http().get(api(path)).expect(401);
      // The paper page the reviewer is assigned to carries no payment and no author details.
      const view = await as(s.reviewer.token).get(`/submissions/${s.paper}`);
      const text = JSON.stringify(view.body);
      for (const secret of [
        s.author.email,
        'Ada Payer Secret',
        'receiptNo',
        'transactionRef',
      ]) {
        expect(text, secret).not.toContain(secret);
      }
      // A receipt id of another paper's (or no paper's) participant cannot be read through this paper.
      const delegate = (await s.record().expect(201)).body as Participant;
      await as(s.author.token)
        .get(`/submissions/${s.paper}/participants/${delegate.id}/receipt-data`)
        .expect(404);
      await as(s.chair.token)
        .get(`/submissions/${s.paper}/participants/${delegate.id}/receipt-data`)
        .expect(404);
    });

    it('shows the author a receipt only once told the paper is accepted', async () => {
      const s = await setup();
      const ada = (
        await s
          .record({
            category: 'author',
            submissionId: s.paper,
            email: s.author.email,
            name: 'Ada Author',
          })
          .expect(201)
      ).body as Participant;
      const path = `/submissions/${s.paper}/participants/${ada.id}/receipt-data`;
      await as(s.author.token).get(path).expect(200);
      // Accepted by the chair but not yet told (e.g. the decision is still being finalised): hidden.
      await t.db.query(
        'update submissions set notified_outcome = null where id = $1',
        [s.paper],
      );
      const res = await as(s.author.token).get(path);
      expect([403, 404]).toContain(res.status);
      await as(s.chair.token)
        .get(`${s.records}/${ada.id}/receipt-data`)
        .expect(200);
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('sending receipts by email', () => {
    it('sends one email per paid fee to that person only, once per request, with the right number and an escaped name', async () => {
      const s = await setup();
      const a = (
        await s
          .record({ name: 'Ann <b>Bold</b> & "Co"', email: 'ann@x.example' })
          .expect(201)
      ).body as Participant;
      const b = (
        await s
          .record({ email: 'bob@x.example', name: 'Bob', amount: 321.5 })
          .expect(201)
      ).body as Participant;
      const waived = (
        await s
          .record({ ...s.unpaid, payment: 'waived', email: 'wal@x.example' })
          .expect(201)
      ).body as Participant;
      const notPaid = (
        await s.record({ ...s.unpaid, email: 'nop@x.example' }).expect(201)
      ).body as Participant;

      const res = await s
        .send([a.id, a.id, b.id, waived.id, notPaid.id, ZERO_UUID])
        .expect(200);
      expect(res.body.sent).toBe(2);
      expect(res.body.notSent).toHaveLength(3);
      expect(
        res.body.notSent
          .map((n: { participantId: string }) => n.participantId)
          .sort(),
      ).toEqual([waived.id, notPaid.id, ZERO_UUID].sort());
      expect(
        res.body.notSent.filter(
          (n: { participantId: string }) => n.participantId === ZERO_UUID,
        ),
      ).toEqual([
        {
          participantId: ZERO_UUID,
          name: '',
          reason: 'Not a registration of this conference.',
        },
      ]);
      await t.sendQueuedEmails();
      const mails = t
        .outbox()
        .filter((m) => /payment receipt/i.test(m.subject));
      expect(mails.map((m) => m.to).sort()).toEqual([
        'ann@x.example',
        'bob@x.example',
      ]);
      const mailA = mails.find((m) => m.to === 'ann@x.example')!;
      expect(mailA.subject).toBe('Your payment receipt: QA 2027 receipt 0001');
      expect(mailA.html).toContain(
        'Ann &lt;b&gt;Bold&lt;/b&gt; &amp; &quot;Co&quot;',
      );
      expect(mailA.html).not.toContain('<b>Bold</b>');
      expect(mails.find((m) => m.to === 'bob@x.example')!.subject).toBe(
        'Your payment receipt: QA 2027 receipt 0002',
      );
      // Nobody else gets anything (not the chair who recorded them).
      expect(
        t
          .outbox()
          .some(
            (m) => m.to === 'bob@x.example' && m.html.includes('ann@x.example'),
          ),
      ).toBe(false);
      expect(receiptMails().filter((m) => m.to === s.chair.email)).toEqual([]);
      const mailRows = await t.db.query<{ n: string }>(
        `select count(*) n from email_log where subject like 'Your payment receipt%'`,
      );
      expect(Number(mailRows.rows[0].n)).toBe(2);
      // Unsent ones show no sent time, sent ones do.
      const list = await s.list();
      expect(list.find((p) => p.id === a.id)!.receiptSentAt).not.toBeNull();
      expect(list.find((p) => p.id === waived.id)!.receiptSentAt).toBeNull();
      // A new send emails again (the chair asked), with the same link.
      await s.send([a.id]).expect(200);
      await t.sendQueuedEmails();
      const again = t.outbox().filter((m) => m.to === 'ann@x.example');
      expect(again).toHaveLength(2);
      expect(/\/receipt\/([\w-]+)/.exec(again[0].html)![1]).toBe(
        /\/receipt\/([\w-]+)/.exec(again[1].html)![1],
      );
    });

    it('refuses a bad list and a list of another conference, and sends nothing', async () => {
      const s = await setup();
      const mine = (await s.record().expect(201)).body as Participant;
      const theirs = (
        await s
          .record(
            {},
            s.otherChair.token,
            `/conferences/${s.otherId}/participants`,
          )
          .expect(201)
      ).body as Participant;
      const post = (b: object) =>
        as(s.chair.token).post(
          `/conferences/${s.conferenceId}/receipts/send`,
          b,
        );
      await post({ participantIds: [] }).expect(400);
      await post({ participantIds: ['nope'] }).expect(400);
      await post({ participantIds: [mine.id], extra: 1 }).expect(400);
      await post({}).expect(400);
      await post({ participantIds: mine.id }).expect(400);
      await post({
        participantIds: Array.from({ length: 501 }, () => ZERO_UUID),
      }).expect(400);
      const foreign = await post({ participantIds: [theirs.id] }).expect(200);
      expect(foreign.body).toMatchObject({
        sent: 0,
        notSent: [
          {
            participantId: theirs.id,
            reason: 'Not a registration of this conference.',
          },
        ],
      });
      await t.sendQueuedEmails();
      expect(
        t.outbox().filter((m) => /payment receipt/i.test(m.subject)),
      ).toEqual([]);
      const row = await s.dbRow(theirs.id);
      expect(row.receipt_token).toBeNull();
      expect(row.receipt_sent_at).toBeNull();
    });

    it('sends two receipts to one address (a person on two papers) as two emails', async () => {
      const s = await setup();
      const second = (
        await as(s.author.token)
          .post(`/conferences/${s.conferenceId}/submissions`, {
            title: 'Second accepted paper',
            abstract: 'x',
            keywords: ['k'],
            authors: [
              {
                affiliation: 'U',
                country: 'India',
                name: 'Ada Author',
                email: s.author.email,
                corresponding: true,
              },
            ],
          })
          .expect(201)
      ).body.id as string;
      const types = await as(s.chair.token)
        .get(`/conferences/${s.conferenceId}/decision-types`)
        .expect(200);
      const accept = (
        types.body as Array<{ id: string; outcome: string }>
      ).find((d) => d.outcome === 'accept')!.id;
      await as(s.chair.token)
        .post(`/submissions/${second}/decision`, { decisionTypeId: accept })
        .expect(200);
      const one = (
        await s
          .record({
            category: 'author',
            submissionId: s.paper,
            email: s.author.email,
            name: 'Ada',
          })
          .expect(201)
      ).body as Participant;
      const two = (
        await s
          .record({
            category: 'author',
            submissionId: second,
            email: s.author.email,
            name: 'Ada',
          })
          .expect(201)
      ).body as Participant;
      expect((await s.send([one.id, two.id]).expect(200)).body.sent).toBe(2);
      await t.sendQueuedEmails();
      const mails = t
        .outbox()
        .filter(
          (m) => m.to === s.author.email && /payment receipt/i.test(m.subject),
        );
      expect(mails.map((m) => m.subject).sort()).toEqual([
        'Your payment receipt: QA 2027 receipt 0001',
        'Your payment receipt: QA 2027 receipt 0002',
      ]);
    });

    it('sends the receipt of a paid fee exactly once when the chair clicks twice at the same moment', async () => {
      const s = await setup();
      const p = (await s.record().expect(201)).body as Participant;
      const both = await Promise.all([s.send([p.id]), s.send([p.id])]);
      expect(both.map((r) => r.status)).toEqual([200, 200]);
      const tokens = await t.db.query<{ receipt_token: string }>(
        'select receipt_token from conference_participants where id = $1',
        [p.id],
      );
      expect(tokens.rows[0].receipt_token).toMatch(/^[A-Za-z0-9_-]{20,64}$/);
      await t.sendQueuedEmails();
      // Two clicks are two requests: two emails, both with the one link.
      const links = receiptMails().map((m) => linkOf(m.html));
      expect(new Set(links).size).toBe(1);
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('the public receipt link and the signature picture', () => {
    it('opens only for the real link, shows no private data, and keeps working without a session', async () => {
      const s = await setup();
      const p = (
        await s
          .record({
            name: 'Pat Private',
            email: 'pat.private@x.example',
            note: 'chair-only note',
            payerName: 'Pat Payer',
            transactionRef: 'REF-9',
          })
          .expect(201)
      ).body as Participant;
      await s.send([p.id]).expect(200);
      await t.sendQueuedEmails();
      const token = linkOf(receiptMails()[0].html);
      const ok = await http()
        .get(api(`/receipts/${token}`))
        .expect(200);
      expect(ok.body).toMatchObject({
        receiptNo: 1,
        name: 'Pat Payer',
        reference: 'REF-9',
      });
      const text = JSON.stringify(ok.body);
      for (const secret of [
        'pat.private@x.example',
        'chair-only note',
        s.chair.email,
      ]) {
        expect(text, secret).not.toContain(secret);
      }
      for (const bad of [
        token.toUpperCase() === token
          ? token.toLowerCase()
          : token.toUpperCase(),
        `${token}x`,
        token.slice(0, 19),
        'x'.repeat(65),
        `${token}%20`,
        '..',
        'signature-image',
        '%27%20or%201=1--',
        '00000000-0000-4000-8000-000000000000',
      ]) {
        const res = await http().get(api(`/receipts/${bad}`));
        expect(res.status, bad).toBe(404);
      }
    });

    it('serves a signature picture only through an untouched signed link, and not after the signature is removed', async () => {
      const s = await setup();
      const sig = (
        await addSignature(s.chair.token, s.conferenceId, 'Sig One').expect(201)
      ).body as { id: string; imageUrl: string };
      const url = sig.imageUrl.replace('http://api.test', '');
      await http().get(url).expect(200);
      await http()
        .get(url.replace(/expires=\d+/, 'expires=1'))
        .expect(404);
      await http()
        .get(
          url.replace(
            /expires=\d+/,
            `expires=${Math.floor(Date.now() / 1000) - 10}`,
          ),
        )
        .expect(404);
      await http()
        .get(url.replace(/expires=\d+/, 'expires=99999999999'))
        .expect(404);
      await http().get(url.split('?')[0]).expect(404);
      await http()
        .get(`${url.split('?')[0]}?expires=&signature=`)
        .expect(404);
      await http().get(api('/receipts/signature-image/not-a-uuid')).expect(400);
      await as(s.chair.token)
        .delete(`/conferences/${s.conferenceId}/receipt-signatures/${sig.id}`)
        .expect(204);
      await http().get(url).expect(404);
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('registration settings', () => {
    it.each([
      ['organiser of 201 characters', { organiserName: 'o'.repeat(201) }],
      ['organiser as number', { organiserName: 5 }],
      ['logo that is not an id', { organiserLogoId: 'logo' }],
      ['logo of nobody', { organiserLogoId: ZERO_UUID }],
      ['form switch left out', { participationFormOpen: undefined }],
      ['form switch as text', { participationFormOpen: 'yes' }],
      ['form switch as number', { participationFormOpen: 1 }],
      ['the design in use (read only)', { activeDesignId: ZERO_UUID }],
      ['an unknown field', { currency: 'USD' }],
    ])('refuses %s and saves nothing', async (_label, over) => {
      const s = await setup();
      const path = `/conferences/${s.conferenceId}/registration-settings`;
      const good = {
        organiserName: 'Keep Me',
        organiserLogoId: null,
        participationFormOpen: true,
      };
      await as(s.chair.token).put(path, good).expect(200);
      const res = await as(s.chair.token).put(path, { ...good, ...over });
      expect(res.status, JSON.stringify(res.body)).toBe(400);
      expect(
        (await as(s.chair.token).get(path).expect(200)).body,
      ).toMatchObject(good);
    });

    it("refuses a logo from another conference's library and an empty body", async () => {
      const s = await setup();
      const path = `/conferences/${s.conferenceId}/registration-settings`;
      const theirs = await t.db.query<{ id: string }>(
        `insert into certificate_assets (conference_id, name, storage_path, content_type, size_bytes) values ($1, 'Theirs', 'x/t.png', 'image/png', 10) returning id`,
        [s.otherId],
      );
      const res = await as(s.chair.token).put(path, {
        organiserName: null,
        organiserLogoId: theirs.rows[0].id,
        participationFormOpen: false,
      });
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/picture library/);
      await as(s.chair.token).put(path, {}).expect(400);
    });

    it('trims, treats blank as none, keeps unicode, and keeps the design in use when saved again', async () => {
      const s = await setup();
      const path = `/conferences/${s.conferenceId}/registration-settings`;
      const created = await as(s.chair.token)
        .post(`/conferences/${s.conferenceId}/receipt-designs`, {
          name: 'Default',
          templateKey: 'classic',
          design: design('x'),
        })
        .expect(201);
      const saved = await as(s.chair.token)
        .put(path, {
          organiserName: '  Gesellschaft für Ökologie 学会  ',
          organiserLogoId: null,
          participationFormOpen: true,
        })
        .expect(200);
      expect(saved.body).toMatchObject({
        organiserName: 'Gesellschaft für Ökologie 学会',
        activeDesignId: created.body.id,
        participationFormOpen: true,
      });
      expect(saved.body.updatedAt).toEqual(expect.any(String));
      const blank = await as(s.chair.token)
        .put(path, {
          organiserName: '   ',
          organiserLogoId: null,
          participationFormOpen: false,
        })
        .expect(200);
      expect(blank.body).toMatchObject({
        organiserName: null,
        organiserLogoId: null,
        participationFormOpen: false,
        activeDesignId: created.body.id,
      });
      // The same save twice gives the same result.
      const twice = await as(s.chair.token)
        .put(path, {
          organiserName: '   ',
          organiserLogoId: null,
          participationFormOpen: false,
        })
        .expect(200);
      expect(twice.body).toMatchObject({
        organiserName: null,
        participationFormOpen: false,
      });
      await as(s.chair.token)
        .put(path, {
          organiserName: 'x'.repeat(200),
          organiserLogoId: null,
          participationFormOpen: true,
        })
        .expect(200);
    });

    it("keeps one conference's settings apart from another's", async () => {
      const s = await setup();
      await as(s.chair.token)
        .put(`/conferences/${s.conferenceId}/registration-settings`, {
          organiserName: 'Mine',
          organiserLogoId: null,
          participationFormOpen: true,
        })
        .expect(200);
      const other = await as(s.otherChair.token)
        .get(`/conferences/${s.otherId}/registration-settings`)
        .expect(200);
      expect(other.body).toMatchObject({
        organiserName: null,
        participationFormOpen: false,
        updatedAt: null,
      });
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('receipt designs', () => {
    it.each([
      ['no name', { name: undefined }],
      ['blank name', { name: '   ' }],
      ['name of 121 characters', { name: 'n'.repeat(121) }],
      ['name as number', { name: 5 }],
      ['no template', { templateKey: undefined }],
      ['template of 61 characters', { templateKey: 't'.repeat(61) }],
      ['no design', { design: undefined }],
      ['design that is a list', { design: [] }],
      ['design that is text', { design: 'x' }],
      [
        'design with elements that are not a list',
        { design: { elements: 'x' } },
      ],
      ['design with no elements', { design: { version: 2 } }],
      ['use as text', { use: 'yes' }],
      ['unknown field', { inUse: true }],
    ])('refuses to add a design with %s', async (_label, over) => {
      const s = await setup();
      const res = await as(s.chair.token).post(
        `/conferences/${s.conferenceId}/receipt-designs`,
        {
          name: 'Good',
          templateKey: 'classic',
          design: design('ok'),
          ...over,
        },
      );
      expect(res.status, JSON.stringify(res.body)).toBe(400);
      expect(
        (
          await as(s.chair.token).get(
            `/conferences/${s.conferenceId}/receipt-designs`,
          )
        ).body,
      ).toEqual([]);
    });

    it.each([
      ['name', { name: null }],
      ['template', { templateKey: null }],
      ['design', { design: null }],
    ])(
      'refuses to clear the %s of a design with null (and answers 400, not a server error)',
      async (_label, over) => {
        const s = await setup();
        const created = await as(s.chair.token)
          .post(`/conferences/${s.conferenceId}/receipt-designs`, {
            name: 'Default',
            templateKey: 'classic',
            design: design('ok'),
          })
          .expect(201);
        const res = await as(s.chair.token).patch(
          `/conferences/${s.conferenceId}/receipt-designs/${created.body.id}`,
          over,
        );
        expect(res.status, JSON.stringify(res.body)).toBe(400);
        const still = (
          await as(s.chair.token).get(
            `/conferences/${s.conferenceId}/receipt-designs`,
          )
        ).body;
        expect(still[0]).toMatchObject({
          name: 'Default',
          templateKey: 'classic',
        });
        expect(still[0].design.elements).toHaveLength(1);
      },
    );

    it('keeps designs of different conferences apart, and the same name may be used twice', async () => {
      const s = await setup();
      const mine = `/conferences/${s.conferenceId}/receipt-designs`;
      const theirs = `/conferences/${s.otherId}/receipt-designs`;
      const a = (
        await as(s.chair.token)
          .post(mine, {
            name: 'Same',
            templateKey: 'classic',
            design: design('a'),
          })
          .expect(201)
      ).body;
      const b = (
        await as(s.otherChair.token)
          .post(theirs, {
            name: 'Theirs',
            templateKey: 'classic',
            design: design('b'),
          })
          .expect(201)
      ).body;
      await as(s.chair.token)
        .post(mine, {
          name: 'Same',
          templateKey: 'classic',
          design: design('c'),
        })
        .expect(201);
      for (const [method, path, payload] of [
        ['patch', `${mine}/${b.id}`, { name: 'Stolen' }],
        ['post', `${mine}/${b.id}/use`, undefined],
        ['delete', `${mine}/${b.id}`, undefined],
      ] as const) {
        const res = await as(s.chair.token)[method](path, payload as object);
        expect(res.status, `${method} ${path}`).toBe(404);
      }
      await as(s.chair.token)
        .patch(`${mine}/${ZERO_UUID}`, { name: 'x' })
        .expect(404);
      await as(s.chair.token)
        .patch(`${mine}/not-a-uuid`, { name: 'x' })
        .expect(400);
      const theirList = (await as(s.otherChair.token).get(theirs).expect(200))
        .body;
      expect(theirList).toHaveLength(1);
      expect(theirList[0]).toMatchObject({ name: 'Theirs', inUse: true });
      expect(
        (
          await as(s.chair.token).get(
            `/conferences/${s.conferenceId}/registration-settings`,
          )
        ).body.activeDesignId,
      ).toBe(a.id);
    });

    it('switches the design in use at creation, and a receipt follows the switch', async () => {
      const s = await setup();
      const path = `/conferences/${s.conferenceId}/receipt-designs`;
      const a = (
        await as(s.chair.token)
          .post(path, {
            name: 'A',
            templateKey: 'classic',
            design: design('a'),
          })
          .expect(201)
      ).body;
      const b = (
        await as(s.chair.token)
          .post(path, {
            name: 'B',
            templateKey: 'modern',
            design: design('b'),
            use: true,
          })
          .expect(201)
      ).body;
      expect(b.inUse).toBe(true);
      const p = (await s.record().expect(201)).body as Participant;
      const r = await as(s.chair.token)
        .get(`${s.records}/${p.id}/receipt-data`)
        .expect(200);
      expect(r.body.design).toMatchObject({ id: b.id, templateKey: 'modern' });
      await as(s.chair.token).delete(`${path}/${b.id}`).expect(422);
      await as(s.chair.token).post(`${path}/${a.id}/use`).expect(200);
      await as(s.chair.token).delete(`${path}/${b.id}`).expect(204);
      await as(s.chair.token).delete(`${path}/${b.id}`).expect(404);
      const again = await as(s.chair.token)
        .get(`${s.records}/${p.id}/receipt-data`)
        .expect(200);
      expect(again.body.design).toMatchObject({ id: a.id });
    });

    it('accepts a design of exactly the size limit and refuses one just over', async () => {
      const s = await setup();
      const path = `/conferences/${s.conferenceId}/receipt-designs`;
      const pad = (bytes: number) => {
        const base = { elements: [] as unknown[], pad: '' };
        const overhead = Buffer.byteLength(JSON.stringify(base));
        return { ...base, pad: 'x'.repeat(bytes - overhead) };
      };
      const limit = 2 * 1024 * 1024;
      await as(s.chair.token)
        .post(path, { name: 'Max', templateKey: 'classic', design: pad(limit) })
        .expect(201);
      const over = await as(s.chair.token).post(path, {
        name: 'Over',
        templateKey: 'classic',
        design: pad(limit + 1),
      });
      expect(over.status).toBe(400);
    });

    it('answers 404 to a stranger who posts a broken design (permission before validation)', async () => {
      const s = await setup();
      const res = await as(s.outsider.token).post(
        `/conferences/${s.conferenceId}/receipt-designs`,
        {
          name: 'x',
          templateKey: 'classic',
          design: { nope: true },
        },
      );
      expect(res.status).toBe(404);
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('receipt signatures', () => {
    const path = (s: S) => `/conferences/${s.conferenceId}/receipt-signatures`;

    it('refuses bad pictures and bad names', async () => {
      const s = await setup();
      await addSignature(
        s.chair.token,
        s.conferenceId,
        'Txt',
        Buffer.from('hello'),
        'a.png',
      ).expect(400);
      await addSignature(
        s.chair.token,
        s.conferenceId,
        'Pdf as png',
        PDF,
        'a.png',
      ).expect(400);
      await addSignature(
        s.chair.token,
        s.conferenceId,
        'Empty',
        Buffer.alloc(0),
        'a.png',
      ).expect(400);
      await addSignature(
        s.chair.token,
        s.conferenceId,
        'Exe',
        Buffer.from('MZ\u0090\u0000'),
        'a.png',
      ).expect(400);
      const big = Buffer.concat([PNG, Buffer.alloc(1024 * 1024)]);
      const tooBig = await addSignature(
        s.chair.token,
        s.conferenceId,
        'Big',
        big,
      );
      expect([400, 413]).toContain(tooBig.status);
      await addSignature(s.chair.token, s.conferenceId, '   ').expect(400);
      await addSignature(s.chair.token, s.conferenceId, 'n'.repeat(201)).expect(
        400,
      );
      await addSignature(
        s.chair.token,
        s.conferenceId,
        'Ok',
        PNG,
        'a.png',
        'd'.repeat(201),
      ).expect(400);
      await http()
        .post(api(path(s)))
        .set('Authorization', `Bearer ${s.chair.token}`)
        .field('name', 'No file')
        .expect(400);
      await http()
        .post(api(path(s)))
        .set('Authorization', `Bearer ${s.chair.token}`)
        .attach('file', PNG, 's.png')
        .expect(400);
      await http()
        .post(api(path(s)))
        .set('Authorization', `Bearer ${s.chair.token}`)
        .field('name', 'X')
        .field('isDefault', 'true')
        .attach('file', PNG, 's.png')
        .expect(400);
      expect((await as(s.chair.token).get(path(s)).expect(200)).body).toEqual(
        [],
      );
    });

    it('accepts a JPG and a picture of exactly 1 MB, keeps the designation optional, and a renamed extension is judged by content', async () => {
      const s = await setup();
      const jpg = await addSignature(
        s.chair.token,
        s.conferenceId,
        'Jay',
        JPG,
        'sig.jpg',
        '',
      ).expect(201);
      expect(jpg.body).toMatchObject({
        name: 'Jay',
        designation: '',
        isDefault: true,
      });
      const exact = Buffer.concat([
        PNG,
        Buffer.alloc(1024 * 1024 - PNG.length),
      ]);
      expect(exact.length).toBe(1024 * 1024);
      await addSignature(
        s.chair.token,
        s.conferenceId,
        'Exactly 1 MB',
        exact,
      ).expect(201);
      const renamed = await addSignature(
        s.chair.token,
        s.conferenceId,
        'Ünal 山田',
        PNG,
        'sig.pdf',
      );
      expect([201, 400]).toContain(renamed.status);
      await http()
        .post(api(path(s)))
        .set('Authorization', `Bearer ${s.chair.token}`)
        .field('name', 'No designation')
        .attach('file', PNG, 's.png')
        .expect(201);
    });

    it('keeps conferences apart: no listing, default switching or removing across them', async () => {
      const s = await setup();
      const mine = (
        await addSignature(s.chair.token, s.conferenceId, 'Mine').expect(201)
      ).body.id as string;
      const theirs = (
        await addSignature(s.otherChair.token, s.otherId, 'Theirs').expect(201)
      ).body.id as string;
      expect(
        (await as(s.chair.token).get(path(s)).expect(200)).body.map(
          (x: { id: string }) => x.id,
        ),
      ).toEqual([mine]);
      await as(s.chair.token)
        .post(`${path(s)}/${theirs}/default`)
        .expect(404);
      await as(s.chair.token)
        .delete(`${path(s)}/${theirs}`)
        .expect(404);
      await as(s.chair.token)
        .post(`${path(s)}/not-a-uuid/default`)
        .expect(400);
      await as(s.chair.token)
        .delete(`${path(s)}/${ZERO_UUID}`)
        .expect(404);
      const stillThere = await as(s.otherChair.token)
        .get(`/conferences/${s.otherId}/receipt-signatures`)
        .expect(200);
      expect(stillThere.body).toEqual([
        expect.objectContaining({ id: theirs, isDefault: true }),
      ]);
      // Only one default at a time, and removing the only one leaves receipts with no signature.
      const second = (
        await addSignature(s.chair.token, s.conferenceId, 'Second').expect(201)
      ).body.id as string;
      await as(s.chair.token)
        .post(`${path(s)}/${second}/default`)
        .expect(200);
      await as(s.chair.token)
        .post(`${path(s)}/${second}/default`)
        .expect(200);
      const defaults = (await as(s.chair.token).get(path(s))).body.filter(
        (x: { isDefault: boolean }) => x.isDefault,
      );
      expect(defaults).toHaveLength(1);
      const p = (await s.record().expect(201)).body as Participant;
      await as(s.chair.token)
        .delete(`${path(s)}/${second}`)
        .expect(204);
      await as(s.chair.token)
        .delete(`${path(s)}/${mine}`)
        .expect(204);
      const r = await as(s.chair.token)
        .get(`${s.records}/${p.id}/receipt-data`)
        .expect(200);
      expect(r.body.signature).toBeNull();
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('the attached proof of payment', () => {
    it('checks the file by its content, size and the fee, and shows the newest version', async () => {
      const s = await setup();
      const p = (await s.record().expect(201)).body as Participant;
      const url = `${s.records}/${p.id}/receipt`;
      const up = (data: Buffer, name: string) =>
        as(s.chair.token).upload(url, data, name);

      await up(Buffer.from('plain text'), 'note.txt').expect(400);
      await up(Buffer.from('MZ binary'), 'tool.exe').expect(400);
      await up(PNG, 'renamed.pdf').expect(400);
      await up(PDF, 'renamed.png').expect(400);
      await up(Buffer.alloc(0), 'empty.pdf').expect(400);
      await as(s.chair.token).post(url).expect(400);
      const tooBig = await up(
        Buffer.concat([PDF, Buffer.alloc(10 * 1024 * 1024)]),
        'big.pdf',
      );
      expect([400, 413]).toContain(tooBig.status);
      expect((await s.list())[0].receipt).toBeNull();

      const v1 = Buffer.concat([PDF, Buffer.from('version one')]);
      const v2 = Buffer.concat([PNG, Buffer.from('version two')]);
      await up(v1, 'proof-ü 山田.pdf').expect(200);
      const second = await up(v2, 'scan.png').expect(200);
      expect(second.body.receipt.fileName).toBe('scan.png');
      const file = await as(s.chair.token).get(url).expect(200);
      expect(file.headers['content-type']).toMatch(/image\/png/);
      expect(Buffer.from(file.body as Buffer).equals(v2)).toBe(true);
      expect(file.headers['content-disposition']).toContain('attachment');
      await as(s.chair.token).delete(url).expect(200);
      await as(s.chair.token).delete(url).expect(404);
      await as(s.chair.token).get(url).expect(404);
    });

    it('refuses a file for a fee that is not paid', async () => {
      const s = await setup();
      const p = (await s.record(s.unpaid).expect(201)).body as Participant;
      const w = (await s.record({ ...s.unpaid, payment: 'waived' }).expect(201))
        .body as Participant;
      for (const id of [p.id, w.id]) {
        const res = await as(s.chair.token).upload(
          `${s.records}/${id}/receipt`,
          PDF,
          'p.pdf',
        );
        expect(res.status).toBe(422);
        expect(res.body.message).toMatch(/Paid/);
      }
    });

    it('lets an author download only their own proof of payment', async () => {
      const s = await setup();
      const ada = (
        await s
          .record({
            category: 'author',
            submissionId: s.paper,
            email: s.author.email,
            name: 'Ada Author',
          })
          .expect(201)
      ).body as Participant;
      await as(s.chair.token)
        .upload(`${s.records}/${ada.id}/receipt`, PDF, 'ada.pdf')
        .expect(200);
      const own = `/submissions/${s.paper}/participants/${ada.id}/receipt`;
      await as(s.author.token).get(own).expect(200);
      for (const who of [s.author2, s.outsider, s.reviewer]) {
        const res = await as(who.token).get(own);
        expect([403, 404]).toContain(res.status);
      }
      await http().get(api(own)).expect(401);
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('fixes: decimals, receipt counter, designs (2026-12-11)', () => {
    const counter = async (conferenceId: string) =>
      Number(
        (
          await t.db.query<{ n: number }>(
            'select next_receipt_no n from conferences where id = $1',
            [conferenceId],
          )
        ).rows[0].n,
      );
    const importAs = (s: S, rows: object[], token = s.chair.token) =>
      as(token).post(`/conferences/${s.conferenceId}/registrations/import`, {
        kind: 'participants',
        rows,
        apply: true,
      });
    const importRow = (n: number, over: object = {}) => ({
      row: n + 1,
      category: 'Standard',
      name: `Importee ${n}`,
      email: `importee${n}@delegates.example`,
      payment: 'Paid',
      amount: '50',
      currency: 'USD',
      method: 'Online',
      paidOn: '2026-11-20',
      ...over,
    });

    it.each([1e-7, 1e-10, 1e21, 10.123])(
      'refuses a PUT with amount %s (400, "at most 2 decimals" for tiny values) and leaves the record unchanged',
      async (amount) => {
        const s = await setup();
        const p = (await s.record().expect(201)).body as Participant;
        const before = await s.dbRow(p.id);
        const res = await as(s.chair.token).put(
          `${s.records}/${p.id}`,
          s.body({ email: p.email, name: p.name, amount }),
        );
        expect(res.status, JSON.stringify(res.body)).toBe(400);
        if (amount === 1e-7)
          expect(JSON.stringify(res.body)).toContain('at most 2 decimals');
        expect(await s.dbRow(p.id)).toEqual(before);
      },
    );

    it('says "at most 2 decimals" for a POST of 1e-7 and still takes 0.01, 10.1, 1e3 and 999999999.99', async () => {
      const s = await setup();
      const res = await s.record({ amount: 1e-7 });
      expect(res.status).toBe(400);
      expect(JSON.stringify(res.body)).toContain('at most 2 decimals');
      expect(await s.count()).toBe(0);
      for (const amount of [0.01, 10.1, 1e3, 999_999_999.99, 0.29, 1.1]) {
        const ok = await s.record({ amount });
        expect(ok.status, String(amount)).toBe(201);
        expect(ok.body.amount).toBe(amount);
      }
    });

    it.each([1e-7, 1e-10, 0.0001, 1.2345])(
      'refuses a tax rate of %s with 400 "at most 3 decimals" and saves nothing',
      async (rate) => {
        const s = await setup();
        const res = await s.record({ taxes: [{ name: 'GST', rate }] });
        expect(res.status, JSON.stringify(res.body)).toBe(400);
        expect(JSON.stringify(res.body)).toContain('at most 3 decimals');
        expect(await s.count()).toBe(0);
        // Same on a change of an existing record.
        const p = (await s.record().expect(201)).body as Participant;
        const before = await s.dbRow(p.id);
        const put = await as(s.chair.token).put(
          `${s.records}/${p.id}`,
          s.body({
            email: p.email,
            name: p.name,
            taxes: [{ name: 'GST', rate }],
          }),
        );
        expect(put.status).toBe(400);
        expect(await s.dbRow(p.id)).toEqual(before);
      },
    );

    it('accepts a tax rate with 3 decimals and in exponent form that is a clean number (1e1)', async () => {
      const s = await setup();
      await s.record({ taxes: [{ name: 'GST', rate: 12.345 }] }).expect(201);
      await s.record({ taxes: [{ name: 'GST', rate: 1e1 }] }).expect(201);
    });

    it('gives a stranger, a reviewer and an author a 404 / 403 (never a 500) for amount 1e-7, and saves nothing', async () => {
      const s = await setup();
      for (const [who, status] of [
        [s.outsider, 404],
        [s.reviewer, 403],
        [s.author, 403],
        [s.otherChair, 404],
      ] as const) {
        const res = await s.record({ amount: 1e-7 }, who.token);
        expect([status, 400], `${res.status}`).toContain(res.status);
      }
      expect(await s.count()).toBe(0);
    });

    it('gives the next number after a paid record goes away with its paper (cascade)', async () => {
      const s = await setup();
      const mine = (
        await s
          .record({
            category: 'author',
            submissionId: s.paper,
            email: s.author.email,
            name: 'Ada Author',
          })
          .expect(201)
      ).body as Participant;
      expect(mine.receiptNo).toBe(1);
      const two = (await s.record().expect(201)).body as Participant;
      expect(two.receiptNo).toBe(2);
      // The newest paid record belongs to the paper: delete the paper, the record goes with it.
      const last = (
        await t.db.query<{ id: string }>(
          'select id from conference_participants where receipt_no = 1',
        )
      ).rows[0];
      expect(last.id).toBe(mine.id);
      await t.db.query('delete from submissions where id = $1', [s.paper]);
      expect(await s.count()).toBe(1);
      // Now delete the highest (2) too, via its paper-less record, and pay again.
      await as(s.chair.token).delete(`${s.records}/${two.id}`).expect(204);
      expect(await s.count()).toBe(0);
      const next = (await s.record().expect(201)).body as Participant;
      expect(next.receiptNo).toBe(3);
    });

    it('does not reuse the number of a record that went with its paper when it was the newest', async () => {
      const s = await setup();
      await s.record().expect(201); // 1
      await s
        .record({
          category: 'author',
          submissionId: s.paper,
          email: s.author.email,
          name: 'Ada Author',
        })
        .expect(201); // 2
      await t.db.query('delete from submissions where id = $1', [s.paper]);
      expect(await s.count()).toBe(1);
      const next = (await s.record().expect(201)).body as Participant;
      expect(next.receiptNo).toBe(3);
    });

    it('continues the counter in an import after a delete', async () => {
      const s = await setup();
      await s.record().expect(201); // 1
      const b = (await s.record().expect(201)).body as Participant; // 2
      await as(s.chair.token).delete(`${s.records}/${b.id}`).expect(204);
      const res = await importAs(s, [importRow(1), importRow(2)]);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const nos = (await s.list())
        .map((p) => p.receiptNo)
        .sort((x, y) => x! - y!);
      expect(nos).toEqual([1, 3, 4]);
      expect(await counter(s.conferenceId)).toBe(5);
      // A manual record carries on from the same counter.
      expect(
        ((await s.record().expect(201)).body as Participant).receiptNo,
      ).toBe(5);
    });

    it('does not move the counter for an import preview, a refused row or a not-paid row', async () => {
      const s = await setup();
      await as(s.chair.token)
        .post(`/conferences/${s.conferenceId}/registrations/import`, {
          kind: 'participants',
          rows: [importRow(1)],
          apply: false,
        })
        .expect(200);
      expect(await counter(s.conferenceId)).toBe(1);
      await importAs(s, [
        importRow(2, {
          payment: 'Not paid',
          amount: '',
          currency: '',
          method: '',
          paidOn: '',
        }),
      ]);
      expect(await counter(s.conferenceId)).toBe(1);
      await importAs(s, [importRow(3, { amount: '-4' })]);
      expect(await counter(s.conferenceId)).toBe(1);
      expect(await s.count()).toBe(1);
    });

    it('keeps a separate counter per conference, and a stranger or refused request moves none', async () => {
      const s = await setup();
      const there = `/conferences/${s.otherId}/participants`;
      await s.record().expect(201);
      await s.record().expect(201);
      const first = await s.record({}, s.otherChair.token, there).expect(201);
      expect(first.body.receiptNo).toBe(1);
      expect(await counter(s.conferenceId)).toBe(3);
      expect(await counter(s.otherId)).toBe(2);
      // Strangers, a reviewer and a bad body move nothing.
      await s.record({}, s.chair.token, there).expect(404);
      await s.record({}, s.outsider.token).expect(404);
      await s.record({}, s.reviewer.token).expect(403);
      await s.record({ amount: -1 }).expect(400);
      await s.record({ amount: 1e-7 }).expect(400);
      expect(await counter(s.conferenceId)).toBe(3);
      expect(await counter(s.otherId)).toBe(2);
      // Deleting in one conference leaves the other alone.
      const mine = (await s.list())[0];
      await as(s.chair.token).delete(`${s.records}/${mine.id}`).expect(204);
      expect(await counter(s.conferenceId)).toBe(3);
      expect(await counter(s.otherId)).toBe(2);
    });

    it('does not use up a number when a record is refused (duplicate email, bad body)', async () => {
      const s = await setup();
      await s.record({ email: 'same@x.example' }).expect(201);
      await s.record({ email: 'same@x.example' }).expect(409);
      await s.record({ amount: 10.123 }).expect(400);
      expect(
        ((await s.record().expect(201)).body as Participant).receiptNo,
      ).toBe(2);
      expect(await counter(s.conferenceId)).toBe(3);
    });

    it('gives two paid records created at the same moment different numbers, also with a delete in between', async () => {
      const s = await setup();
      const first = (await s.record().expect(201)).body as Participant;
      const [a, b, c] = await Promise.all([
        s.record(),
        s.record(),
        as(s.chair.token).delete(`${s.records}/${first.id}`),
      ]);
      expect([a.status, b.status, c.status]).toEqual([201, 201, 204]);
      const nos = [a.body.receiptNo, b.body.receiptNo].sort((x, y) => x - y);
      expect(nos).toEqual([2, 3]);
      expect(await counter(s.conferenceId)).toBe(4);
    });

    it('does not give a new number when a not-paid record is saved again, and re-paying keeps the number (paid → unpaid → paid)', async () => {
      const s = await setup();
      const p = (await s.record().expect(201)).body as Participant;
      const q = (await s.record().expect(201)).body as Participant;
      const put = (who: Participant, over: object) =>
        as(s.chair.token).put(
          `${s.records}/${who.id}`,
          s.body({ email: who.email, name: who.name, ...over }),
        );
      const unpaid = await put(p, s.unpaid).expect(200);
      expect(unpaid.body.receiptNo).toBe(1);
      await put(p, s.unpaid).expect(200);
      expect(await counter(s.conferenceId)).toBe(3);
      const repaid = await put(p, { amount: 70 }).expect(200);
      expect(repaid.body.receiptNo).toBe(1);
      await put(p, { amount: 71 }).expect(200);
      expect(await counter(s.conferenceId)).toBe(3);
      expect((await s.list()).find((x) => x.id === q.id)!.receiptNo).toBe(2);
      // A record that was never paid takes the next number the first time only.
      const n = (await s.record(s.unpaid).expect(201)).body as Participant;
      expect(n.receiptNo).toBeNull();
      const paid1 = await put(n, { amount: 5 }).expect(200);
      expect(paid1.body.receiptNo).toBe(3);
      await put(n, s.unpaid).expect(200);
      expect((await put(n, { amount: 6 }).expect(200)).body.receiptNo).toBe(3);
      expect(await counter(s.conferenceId)).toBe(4);
    });

    it('lets a stranger / reviewer / author get 404 or 403 and a chair 400 for a broken design on POST, whatever the shape', async () => {
      const s = await setup();
      const path = `/conferences/${s.conferenceId}/receipt-designs`;
      const huge = { elements: [], pad: 'x'.repeat(2 * 1024 * 1024 + 10) };
      for (const bad of [{ nope: true }, huge]) {
        for (const [who, status] of [
          [s.outsider, 404],
          [s.otherChair, 404],
          [s.author, 403],
          [s.reviewer, 403],
        ] as const) {
          const res = await as(who.token).post(path, {
            name: 'x',
            templateKey: 'classic',
            design: bad,
          });
          expect(
            res.status,
            `${who === s.outsider ? 'stranger' : 'other'}`,
          ).toBe(status);
        }
        const mine = await as(s.chair.token).post(path, {
          name: 'x',
          templateKey: 'classic',
          design: bad,
        });
        expect(mine.status).toBe(400);
      }
      expect((await as(s.chair.token).get(path).expect(200)).body).toEqual([]);
    });

    it('gives a stranger 404 and a chair 400 for a PATCH with a broken design; the design stays as it was', async () => {
      const s = await setup();
      const path = `/conferences/${s.conferenceId}/receipt-designs`;
      const created = (
        await as(s.chair.token)
          .post(path, {
            name: 'Keep',
            templateKey: 'classic',
            design: design('ok'),
          })
          .expect(201)
      ).body;
      const url = `${path}/${created.id}`;
      const huge = { elements: [], pad: 'x'.repeat(2 * 1024 * 1024 + 10) };
      for (const bad of [{ nope: true }, huge]) {
        for (const [who, status] of [
          [s.outsider, 404],
          [s.otherChair, 404],
          [s.author, 403],
          [s.reviewer, 403],
        ] as const) {
          const res = await as(who.token).patch(url, { design: bad });
          expect(res.status).toBe(status);
        }
        const mine = await as(s.chair.token).patch(url, { design: bad });
        expect(mine.status).toBe(400);
      }
      const list = (await as(s.chair.token).get(path).expect(200)).body;
      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({ name: 'Keep' });
      expect(list[0].design.elements[0].name).toBe('ok');
      // A good document by the chair still saves.
      const ok = await as(s.chair.token)
        .patch(url, { design: design('new') })
        .expect(200);
      expect(ok.body.design.elements[0].name).toBe('new');
    });

    it('answers 404 for a PATCH with a broken design on an id that does not exist, or that belongs to another conference', async () => {
      const s = await setup();
      const mine = `/conferences/${s.conferenceId}/receipt-designs`;
      const theirs = `/conferences/${s.otherId}/receipt-designs`;
      const foreign = (
        await as(s.otherChair.token)
          .post(theirs, {
            name: 'T',
            templateKey: 'classic',
            design: design('t'),
          })
          .expect(201)
      ).body;
      for (const id of [ZERO_UUID, foreign.id]) {
        const res = await as(s.chair.token).patch(`${mine}/${id}`, {
          design: { nope: true },
        });
        expect(res.status, id).toBe(404);
      }
      // A stranger on a non-existent design is 404 too.
      await as(s.outsider.token)
        .patch(`${mine}/${ZERO_UUID}`, { design: { nope: true } })
        .expect(404);
      expect(
        (await as(s.otherChair.token).get(theirs).expect(200)).body[0].design
          .elements[0].name,
      ).toBe('t');
    });

    it('writes amounts under one unit without "Zero", and keeps other wording', async () => {
      const s = await setup();
      const words = async (amount: number, currency: string) => {
        const p = (await s.record({ amount, currency }).expect(201))
          .body as Participant;
        return (
          await as(s.chair.token)
            .get(`${s.records}/${p.id}/receipt-data`)
            .expect(200)
        ).body.amountInWords as string;
      };
      expect(await words(0.01, 'EUR')).toBe('One Cents');
      expect(await words(0.99, 'GBP')).toBe('Ninety Nine Pence');
      expect(await words(0.25, 'INR')).toBe('Twenty Five Paise');
      expect(await words(1, 'USD')).toBe('One');
      expect(await words(1.01, 'USD')).toBe('One And One Cents');
      expect(await words(1005, 'USD')).toBe('One Thousand And Five');
    });

    it('accepts 582705858.95 and 0.1 + 0.2, refuses 10.000000001', async () => {
      const s = await setup();
      for (const amount of [582705858.95, 0.1 + 0.2]) {
        const ok = await s.record({ amount });
        expect(ok.status, String(amount) + JSON.stringify(ok.body)).toBe(201);
      }
      const bad = await s.record({ amount: 10.000000001 });
      expect(bad.status).toBe(400);
      expect(await s.count()).toBe(2);
    });

    it('lists each validation message once for a text amount', async () => {
      const s = await setup();
      const res = await s.record({ amount: 'abc' });
      expect(res.status).toBe(400);
      const text = JSON.stringify(res.body);
      const found =
        text.match(/amount must be a number with at most 2 decimals/g) ?? [];
      expect(found.length).toBeLessThanOrEqual(1);
      const walk = (v: unknown): void => {
        if (Array.isArray(v)) {
          const strings = v.filter((x) => typeof x === 'string');
          expect(new Set(strings).size).toBe(strings.length);
          v.forEach(walk);
        } else if (v && typeof v === 'object') Object.values(v).forEach(walk);
      };
      walk(res.body);
    });

    // The counter backfill of migration 0051, run on a database that has the column already.
    describe('migration 0051 backfill', () => {
      const sql = readFileSync(
        join(MIGRATIONS_DIR, '0051_receipt-counter.sql'),
        'utf8',
      ).replace(/^ALTER TABLE[^\n]*\n/, '');
      const log = (
        s: S,
        action: string,
        data: object,
        conferenceId = s.conferenceId,
      ) =>
        t.db.query(
          `insert into audit_log (action, entity_type, entity_id, data) values ($1, 'conference_participant', $2, $3::jsonb)`,
          [action, ZERO_UUID, JSON.stringify({ conferenceId, ...data })],
        );
      const run = async () => {
        // The file has statements separated by blank breakpoints; PGlite runs them in one go.
        await t.db.exec(sql);
      };

      it('starts the counter after the highest of the rows in use and the activity log, safe to run twice', async () => {
        const s = await setup();
        await s.record().expect(201);
        await s.record().expect(201);
        // Pretend the migration has not run yet: counter at its default, receipt 7 deleted earlier.
        await t.db.query('update conferences set next_receipt_no = 1');
        await log(s, 'participant.deleted', { receiptNo: 7 });
        await log(s, 'participant.updated', {
          receiptNo: 3,
          before: { receiptNo: 9 },
        });
        // Odd values must not break it.
        await log(s, 'participant.created', { receiptNo: null });
        await log(s, 'participant.created', { receiptNo: 'seven' });
        await log(s, 'participant.updated', {
          receiptNo: 4,
          before: { receiptNo: 'x' },
        });
        await log(s, 'participant.updated', { receiptNo: 4, before: null });
        // Another conference's log and an unrelated action must not leak in.
        await log(s, 'participant.deleted', { receiptNo: 50 }, s.otherId);
        await log(s, 'something.else', { receiptNo: 400 });
        await t.db.query(
          `insert into audit_log (action, entity_type, data) values ('participant.created', 'conference_participant', '{}'::jsonb)`,
        );
        await run();
        expect(await counter(s.conferenceId)).toBe(10); // before.receiptNo 9 + 1
        expect(await counter(s.otherId)).toBe(51);
        await run();
        expect(await counter(s.conferenceId)).toBe(10);
        expect(await counter(s.otherId)).toBe(51);
        // New receipts carry on from there.
        expect(
          ((await s.record().expect(201)).body as Participant).receiptNo,
        ).toBe(10);
      });

      const sent = (s: S, receiptNos: unknown, id = s.conferenceId) =>
        t.db.query(
          `insert into audit_log (action, entity_type, entity_id, data) values ('participant.receipts_sent', 'conference', $1, $2::jsonb)`,
          [id, JSON.stringify({ count: 1, receiptNos })],
        );

      it('reads the receipts-sent log entries ([3, 11, null] gives 12), ignores a scalar, and a second run changes nothing', async () => {
        const s = await setup();
        await sent(s, [3, 11, null, 'x']);
        await sent(s, 500); // scalar: ignored
        await sent(s, { a: 400 }); // object: ignored
        await sent(s, [2], s.otherId);
        await run();
        expect(await counter(s.conferenceId)).toBe(12);
        expect(await counter(s.otherId)).toBe(3);
        await run();
        expect(await counter(s.conferenceId)).toBe(12);
        expect(await counter(s.otherId)).toBe(3);
      });

      it('does not touch a counter that is already high enough', async () => {
        const s = await setup();
        await sent(s, [4]);
        await t.db.query(
          'update conferences set next_receipt_no = 20 where id = $1',
          [s.conferenceId],
        );
        await run();
        expect(await counter(s.conferenceId)).toBe(20);
      });

      it('uses the rows when the log is lower, gives 1 to a conference with neither, and never lowers a counter', async () => {
        const s = await setup();
        for (let i = 0; i < 5; i += 1) await s.record().expect(201);
        await t.db.query('update conferences set next_receipt_no = 1');
        await log(s, 'participant.deleted', { receiptNo: 3 });
        await run();
        expect(await counter(s.conferenceId)).toBe(6);
        expect(await counter(s.otherId)).toBe(1);
        await t.db.query(
          'update conferences set next_receipt_no = 99 where id = $1',
          [s.conferenceId],
        );
        await run();
        expect(await counter(s.conferenceId)).toBe(99);
      });
    });
  });
});
