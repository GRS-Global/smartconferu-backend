import request from 'supertest';
import {
  createTestApp,
  type TestApp,
  type TestUser,
} from './support/test-app.js';

interface Activity {
  module: string;
  action: string;
  description: string;
}

const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
const PDF = Buffer.from('%PDF-1.7\n%%EOF\n');

describe('Receipts, registration settings and the participation form', () => {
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
      /** The participation form: fields as multipart, with the photo when given. */
      form: (
        path: string,
        fields: Record<string, string>,
        photo?: Buffer,
        name = 'me.png',
      ) => {
        let req = http().put(api(path)).set(auth);
        for (const [k, v] of Object.entries(fields)) req = req.field(k, v);
        return photo ? req.attach('photo', photo, name) : req;
      },
    };
  };

  /** A live conference in USD (7–9 December 2026), two accepted papers by `author`, told to the authors. */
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
        acronym: 'APME 2026',
        title: 'Applied Physics, Mathematics & Energy',
      })
      .expect(201);
    const conferenceId = created.body.id as string;
    await as(chair.token)
      .patch(`/conferences/${conferenceId}`, {
        currency: 'USD',
        registrationUrl: 'https://apme.example.org/register',
        startDate: '2026-12-07',
        endDate: '2026-12-09',
        city: 'Bangkok',
        country: 'Thailand',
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
                country: 'India',
                name: 'Ada Author',
                email: author.email,
                corresponding: true,
              },
              {
                affiliation: 'Test University',
                country: 'India',
                name: 'Ben Second',
                email: 'ben.second@uni.example',
              },
            ],
          })
          .expect(201)
      ).body.id as string;
    const first = await submit('Graph networks for protein folding'); // APME-1
    const types = await as(chair.token)
      .get(`/conferences/${conferenceId}/decision-types`)
      .expect(200);
    const accept = (types.body as Array<{ id: string; outcome: string }>).find(
      (d) => d.outcome === 'accept',
    )!.id;
    await as(chair.token)
      .post(`/submissions/${first}/decision`, { decisionTypeId: accept })
      .expect(200);
    await as(chair.token)
      .post(`/submissions/${first}/decision/notify`)
      .expect(200);
    const records = `/conferences/${conferenceId}/participants`;
    const record = (who: { name: string; email: string }, over: object = {}) =>
      as(chair.token).post(records, {
        category: 'author',
        submissionId: first,
        name: who.name,
        email: who.email,
        affiliation: null,
        country: null,
        attendance: null,
        registered: true,
        payment: 'paid',
        amount: 260,
        currency: null,
        method: 'online',
        paidOn: '2026-11-18',
        transactionRef: '20262786',
        payerName: 'Elisha Ochola',
        signatureId: null,
        note: null,
        ...over,
      });
    const activity = async () => {
      const log = await as(chair.token)
        .get(`/conferences/${conferenceId}/activity`)
        .expect(200);
      return log.body.entries as Activity[];
    };
    return {
      chair,
      author,
      outsider,
      conferenceId,
      first,
      records,
      record,
      activity,
    };
  }

  /** A picture and two signatures in the conference's library. */
  /** Adds a receipt signature through the API (the first one becomes the default). */
  const addSignature = (
    token: string,
    conferenceId: string,
    name: string,
    file = PNG,
  ) =>
    http()
      .post(api(`/conferences/${conferenceId}/receipt-signatures`))
      .set('Authorization', `Bearer ${token}`)
      .field('name', name)
      .field('designation', 'Director')
      .attach('file', file, 'signature.png');

  /** A picture in the conference's library, and two receipt signatures. */
  async function library(s: {
    chair: { token: string };
    conferenceId: string;
  }) {
    const asset = await t.db.query<{ id: string }>(
      `insert into certificate_assets (conference_id, name, storage_path, content_type, size_bytes)
       values ($1, 'GR Scholastic', 'x/logo.png', 'image/png', 10) returning id`,
      [s.conferenceId],
    );
    const signature = async (name: string) =>
      (await addSignature(s.chair.token, s.conferenceId, name).expect(201)).body
        .id as string;
    return {
      logoId: asset.rows[0].id,
      defaultSignature: await signature('Default Signer'),
      otherSignature: await signature('Other Signer'),
    };
  }

  describe('registration settings', () => {
    it('keeps the organiser, the receipt template and the form switch (chairs)', async () => {
      const s = await setup();
      const path = `/conferences/${s.conferenceId}/registration-settings`;
      const lib = await library(s);

      const defaults = await as(s.chair.token).get(path).expect(200);
      expect(defaults.body).toEqual({
        organiserName: null,
        organiserLogoId: null,
        activeDesignId: null,
        participationFormOpen: false,
        taxRegistrationNo: null,
        updatedAt: null,
      });

      const settings = {
        organiserName: ' G R Scholastic LLP ',
        organiserLogoId: lib.logoId,
        participationFormOpen: true,
      };
      const saved = await as(s.chair.token).put(path, settings).expect(200);
      expect(saved.body).toMatchObject({
        organiserName: 'G R Scholastic LLP',
        organiserLogoId: lib.logoId,
        participationFormOpen: true,
      });
      const otherLogo = await as(s.chair.token)
        .put(path, {
          ...settings,
          organiserLogoId: '00000000-0000-4000-8000-000000000000',
        })
        .expect(400);
      expect(otherLogo.body.message).toMatch(/picture library/);
      await as(s.author.token).get(path).expect(403);
      await as(s.author.token).put(path, settings).expect(403);
      await as(s.outsider.token).get(path).expect(404);
    });
  });

  describe('receipt designs', () => {
    const doc = (label: string) => ({
      version: 2,
      orientation: 'landscape',
      background: { kind: 'color', color: '#ffffff' },
      elements: [
        {
          id: 't1',
          type: 'text',
          name: label,
          x: 10,
          y: 10,
          w: 200,
          h: 30,
          rotation: 0,
          opacity: 1,
          text: '{{receiptNo}}',
        },
      ],
      paper: { key: 'a5', w: 148, h: 210 },
    });

    it('keeps the designs, one in use, and draws receipts with it', async () => {
      const s = await setup();
      const path = `/conferences/${s.conferenceId}/receipt-designs`;
      expect((await as(s.chair.token).get(path).expect(200)).body).toEqual([]);

      // The first design is the one in use.
      const first = await as(s.chair.token)
        .post(path, {
          name: 'Default',
          templateKey: 'classic',
          design: doc('Classic'),
        })
        .expect(201);
      expect(first.body).toMatchObject({
        name: 'Default',
        templateKey: 'classic',
        inUse: true,
      });
      const second = await as(s.chair.token)
        .post(path, {
          name: 'Elegant',
          templateKey: 'elegant',
          design: doc('Elegant'),
        })
        .expect(201);
      expect(second.body.inUse).toBe(false);
      const settings = await as(s.chair.token)
        .get(`/conferences/${s.conferenceId}/registration-settings`)
        .expect(200);
      expect(settings.body.activeDesignId).toBe(first.body.id);

      // Not a studio document, or too large: refused.
      await as(s.chair.token)
        .post(path, { name: 'Bad', templateKey: 'x', design: { nope: true } })
        .expect(400);
      await as(s.chair.token)
        .post(path, {
          name: 'Big',
          templateKey: 'x',
          design: { ...doc('Big'), blob: 'x'.repeat(2.1 * 1024 * 1024) },
        })
        .expect(400);

      // Saved as the chair edits; renamed.
      const saved = await as(s.chair.token)
        .patch(`${path}/${second.body.id}`, {
          name: 'Elegant gold',
          design: doc('Changed'),
        })
        .expect(200);
      expect(saved.body).toMatchObject({ name: 'Elegant gold', inUse: false });
      expect(saved.body.design.elements[0].name).toBe('Changed');

      // The design in use can't be deleted; switching makes the other one deletable.
      const blocked = await as(s.chair.token)
        .delete(`${path}/${first.body.id}`)
        .expect(422);
      expect(blocked.body.message).toMatch(/in use/);
      await as(s.chair.token).post(`${path}/${second.body.id}/use`).expect(200);
      const list = await as(s.chair.token).get(path).expect(200);
      expect(
        list.body.map((d: { name: string; inUse: boolean }) => [
          d.name,
          d.inUse,
        ]),
      ).toEqual([
        ['Default', false],
        ['Elegant gold', true],
      ]);

      // Receipts are drawn with the design in use.
      const ada = await s
        .record({ name: 'Ada Author', email: s.author.email })
        .expect(201);
      const receipt = await as(s.chair.token)
        .get(`${s.records}/${ada.body.id}/receipt-data`)
        .expect(200);
      expect(receipt.body.design).toMatchObject({
        id: second.body.id,
        name: 'Elegant gold',
        templateKey: 'elegant',
      });
      await as(s.chair.token).delete(`${path}/${first.body.id}`).expect(204);

      // Chairs only.
      await as(s.author.token).get(path).expect(403);
      await as(s.author.token)
        .post(path, { name: 'X', templateKey: 'classic', design: doc('X') })
        .expect(403);
      const log = await s.activity();
      expect(log.map((e) => e.description)).toEqual(
        expect.arrayContaining([
          'Added the receipt design "Default".',
          'Renamed the receipt design "Elegant".',
          'Receipts now use the design "Elegant gold".',
          'Deleted the receipt design "Default".',
        ]),
      );
    });
  });

  describe('receipt signatures', () => {
    it('keeps the receipt signatures apart from the certificates, the first one the default', async () => {
      const s = await setup();
      const path = `/conferences/${s.conferenceId}/receipt-signatures`;
      const empty = await as(s.chair.token).get(path).expect(200);
      expect(empty.body).toEqual([]);

      const first = await addSignature(
        s.chair.token,
        s.conferenceId,
        'Dr. R. Sharma',
      ).expect(201);
      expect(first.body).toMatchObject({
        name: 'Dr. R. Sharma',
        designation: 'Director',
        isDefault: true,
      });
      const second = await addSignature(
        s.chair.token,
        s.conferenceId,
        'Prof. K. Rao',
      ).expect(201);
      expect(second.body.isDefault).toBe(false);
      await addSignature(s.chair.token, s.conferenceId, 'Bad', PDF).expect(400);
      await addSignature(s.author.token, s.conferenceId, 'Author').expect(403);

      // The certificates' library doesn't see them.
      const certificates = await t.db.query(
        'select id from certificate_signatures',
      );
      expect(certificates.rows).toEqual([]);

      // The picture opens without sign-in by its signed link (for drawing receipts), not by its id alone, nor once the link is altered.
      const imageUrl = first.body.imageUrl as string;
      expect(imageUrl.split('?')[0]).toBe(
        `http://api.test/api/v1/receipts/signature-image/${first.body.id}`,
      );
      expect(imageUrl.split('?')[1]).toMatch(/^expires=\d+&signature=[\w-]+$/);
      const signed = imageUrl.replace('http://api.test', '');
      await http()
        .get(api(`/receipts/signature-image/${first.body.id}`))
        .expect(404);
      await http()
        .get(signed.replace(/signature=[\w-]+/, 'signature=forged'))
        .expect(404);
      await http()
        .get(signed.replace(first.body.id, second.body.id))
        .expect(404);
      const image = await http().get(signed).expect(200);
      expect(image.headers['content-type']).toMatch(/image\/png/);
      expect(image.headers['cross-origin-resource-policy']).toBe(
        'cross-origin',
      );

      // Another one can be made the default.
      const switched = await as(s.chair.token)
        .post(`${path}/${second.body.id}/default`)
        .expect(200);
      expect(
        (switched.body as Array<{ name: string; isDefault: boolean }>).map(
          (x) => [x.name, x.isDefault],
        ),
      ).toEqual([
        ['Dr. R. Sharma', false],
        ['Prof. K. Rao', true],
      ]);
      await as(s.chair.token)
        .post(`${path}/${first.body.id}/default`)
        .expect(200);

      // Removing the default makes the next one the default; a payment that chose it prints the default.
      const ada = await s
        .record(
          { name: 'Ada Author', email: s.author.email },
          { signatureId: first.body.id },
        )
        .expect(201);
      await as(s.chair.token).delete(`${path}/${first.body.id}`).expect(204);
      const left = await as(s.chair.token).get(path).expect(200);
      expect(left.body).toEqual([
        expect.objectContaining({ id: second.body.id, isDefault: true }),
      ]);
      const receipt = await as(s.chair.token)
        .get(`${s.records}/${ada.body.id}/receipt-data`)
        .expect(200);
      expect(receipt.body.signature).toMatchObject({
        id: second.body.id,
        name: 'Prof. K. Rao',
      });
      await as(s.chair.token).delete(`${path}/${first.body.id}`).expect(404);

      // A signature of another conference's library can't be chosen.
      const other = await as(s.chair.token)
        .put(`${s.records}/${ada.body.id}`, {
          category: 'author',
          submissionId: s.first,
          name: 'Ada Author',
          email: s.author.email,
          affiliation: null,
          country: null,
          attendance: null,
          registered: true,
          payment: 'paid',
          amount: 260,
          currency: null,
          method: 'online',
          paidOn: '2026-11-18',
          transactionRef: '1',
          payerName: null,
          signatureId: '00000000-0000-4000-8000-000000000000',
          note: null,
        })
        .expect(400);
      expect(other.body.message).toMatch(/signature/);
    });
  });

  describe('receipts', () => {
    it('gives what a receipt prints, for the chairs and for that author', async () => {
      const s = await setup();
      const lib = await library(s);
      await as(s.chair.token)
        .put(`/conferences/${s.conferenceId}/registration-settings`, {
          organiserName: 'G R Scholastic LLP',
          organiserLogoId: lib.logoId,
          participationFormOpen: false,
        })
        .expect(200);
      const ada = await s
        .record({ name: 'Ada Author', email: s.author.email })
        .expect(201);
      const ben = await s
        .record(
          { name: 'Ben Second', email: 'ben.second@uni.example' },
          {
            amount: 1250.5,
            currency: 'EUR',
            method: 'offline',
            payerName: null,
            signatureId: lib.otherSignature,
          },
        )
        .expect(201);

      const receipt = await as(s.chair.token)
        .get(`${s.records}/${ada.body.id}/receipt-data`)
        .expect(200);
      expect(receipt.body).toEqual({
        participantId: ada.body.id,
        design: null,
        category: 'Author',
        attendance: null,
        receiptNo: 1,
        receiptNumber: '0001',
        date: '2026-11-18',
        amount: 260,
        fee: 260,
        taxes: [],
        taxTotal: 0,
        taxRegistrationNo: null,
        currency: 'USD',
        amountInWords: 'Two Hundred And Sixty',
        method: 'online',
        methodLabel: 'Online Payment',
        reference: '20262786',
        name: 'Elisha Ochola',
        paperId: 'APME-1',
        paperNo: 1,
        paperIdFormat: 'numeric',
        paperTitle: 'Graph networks for protein folding',
        conference: {
          title: 'Applied Physics, Mathematics & Energy',
          acronym: 'APME 2026',
          startDate: '2026-12-07',
          endDate: '2026-12-09',
          venue: null,
          city: 'Bangkok',
          country: 'Thailand',
          logoPath: null,
        },
        organiser: { name: 'G R Scholastic LLP', logoId: lib.logoId },
        // No signature chosen: the library's default.
        signature: {
          id: lib.defaultSignature,
          name: 'Default Signer',
          designation: 'Director',
          imageUrl: expect.stringContaining(
            `/receipts/signature-image/${lib.defaultSignature}?expires=`,
          ) as unknown,
        },
      });
      // The conference's paper id format (Conference Settings › Submissions) goes with it.
      await as(s.chair.token)
        .patch(`/conferences/${s.conferenceId}/settings`, {
          settings: { submissionPolicy: { idFormat: 'prefixed' } },
        })
        .expect(200);
      const prefixed = await as(s.chair.token)
        .get(`${s.records}/${ada.body.id}/receipt-data`)
        .expect(200);
      expect(prefixed.body.paperIdFormat).toBe('prefixed');

      const second = await as(s.chair.token)
        .get(`${s.records}/${ben.body.id}/receipt-data`)
        .expect(200);
      expect(second.body).toMatchObject({
        receiptNo: 2,
        currency: 'EUR',
        amountInWords: 'One Thousand Two Hundred And Fifty And Fifty Cents',
        methodLabel: 'Offline Payment',
        name: 'Ben Second',
        signature: { id: lib.otherSignature },
      });

      // The author reads their own receipt from the paper page, not a co-author's.
      const fromPaper = (id: string) =>
        `/submissions/${s.first}/participants/${id}/receipt-data`;
      await as(s.author.token).get(fromPaper(ada.body.id)).expect(200);
      await as(s.author.token).get(fromPaper(ben.body.id)).expect(404);
      await as(s.outsider.token).get(fromPaper(ada.body.id)).expect(404);
      await as(s.author.token)
        .get(`${s.records}/${ada.body.id}/receipt-data`)
        .expect(403);

      // No receipt for a fee that isn't paid.
      const waived = await s
        .record(
          { name: 'Dana', email: 'dana@x.example' },
          {
            category: 'standard',
            submissionId: null,
            payment: 'waived',
            amount: null,
            method: null,
            paidOn: null,
            transactionRef: null,
            payerName: null,
          },
        )
        .expect(201);
      expect(waived.body.receiptNo).toBeNull();
      await as(s.chair.token)
        .get(`${s.records}/${waived.body.id}/receipt-data`)
        .expect(404);
    });

    it('prints the taxes of a payment, and the tax number only on a receipt with tax', async () => {
      const s = await setup();
      const settingsPath = `/conferences/${s.conferenceId}/registration-settings`;
      await as(s.chair.token)
        .put(settingsPath, {
          organiserName: 'G R Scholastic LLP',
          organiserLogoId: null,
          participationFormOpen: false,
          taxRegistrationNo: ' 27AAJFG1234K1Z5 ',
        })
        .expect(200);
      // Left out on a later save: kept.
      const kept = await as(s.chair.token)
        .put(settingsPath, {
          organiserName: 'G R Scholastic LLP',
          organiserLogoId: null,
          participationFormOpen: true,
        })
        .expect(200);
      expect(kept.body.taxRegistrationNo).toBe('27AAJFG1234K1Z5');

      const ada = await s
        .record(
          { name: 'Ada Author', email: s.author.email },
          {
            taxes: [
              { name: ' CGST ', rate: 9 },
              { name: 'SGST', rate: 9 },
            ],
          },
        )
        .expect(201);
      expect(ada.body).toMatchObject({
        amount: 260,
        taxes: [
          { name: 'CGST', rate: 9, amount: 23.4 },
          { name: 'SGST', rate: 9, amount: 23.4 },
        ],
        total: 306.8,
      });
      const withTax = await as(s.chair.token)
        .get(`${s.records}/${ada.body.id}/receipt-data`)
        .expect(200);
      expect(withTax.body).toMatchObject({
        amount: 306.8,
        fee: 260,
        taxes: [
          { name: 'CGST', rate: 9, amount: 23.4 },
          { name: 'SGST', rate: 9, amount: 23.4 },
        ],
        taxTotal: 46.8,
        taxRegistrationNo: '27AAJFG1234K1Z5',
        amountInWords: 'Three Hundred And Six And Eighty Cents',
      });

      // No tax: no tax lines and no tax number.
      const ben = await s
        .record({ name: 'Ben Second', email: 'ben.second@uni.example' })
        .expect(201);
      expect(ben.body).toMatchObject({ taxes: [], total: 260 });
      const noTax = await as(s.chair.token)
        .get(`${s.records}/${ben.body.id}/receipt-data`)
        .expect(200);
      expect(noTax.body).toMatchObject({
        amount: 260,
        fee: 260,
        taxes: [],
        taxTotal: 0,
        taxRegistrationNo: null,
      });

      // Taxes belong to a paid fee, each named once with a rate above 0.
      const bad = await s
        .record(
          { name: 'Cy', email: 'cy@x.example' },
          { taxes: [{ name: 'VAT', rate: 0 }] },
        )
        .expect(400);
      expect(bad.body.message).toMatch(/more than 0%/);
      const twice = await s
        .record(
          { name: 'Cy', email: 'cy@x.example' },
          {
            taxes: [
              { name: 'VAT', rate: 5 },
              { name: 'vat', rate: 5 },
            ],
          },
        )
        .expect(400);
      expect(twice.body.message).toMatch(/listed twice/);
      // A fee that stops being Paid loses its taxes.
      const unpaid = await as(s.chair.token)
        .put(`${s.records}/${ada.body.id}`, {
          category: 'author',
          submissionId: s.first,
          name: 'Ada Author',
          email: s.author.email,
          affiliation: null,
          country: null,
          attendance: null,
          registered: true,
          payment: 'waived',
          amount: null,
          currency: null,
          method: null,
          paidOn: null,
          transactionRef: null,
          payerName: null,
          signatureId: null,
          note: null,
        })
        .expect(200);
      expect(unpaid.body).toMatchObject({ taxes: [], total: null });
    });

    it('emails one or many receipts with a link that opens without signing in', async () => {
      const s = await setup();
      const ada = await s
        .record({ name: 'Ada Author', email: s.author.email })
        .expect(201);
      const unpaid = await s
        .record(
          { name: 'Ben Second', email: 'ben.second@uni.example' },
          {
            payment: 'not_paid',
            amount: null,
            method: null,
            paidOn: null,
            transactionRef: null,
            payerName: null,
          },
        )
        .expect(201);
      const send = (ids: string[]) =>
        as(s.chair.token).post(`/conferences/${s.conferenceId}/receipts/send`, {
          participantIds: ids,
        });

      const result = await send([ada.body.id, unpaid.body.id]).expect(200);
      expect(result.body).toEqual({
        sent: 1,
        notSent: [
          {
            participantId: unpaid.body.id,
            name: 'Ben Second',
            reason: 'The fee is not recorded as Paid.',
          },
        ],
      });
      await t.sendQueuedEmails();
      const mail = t.outbox().find((m) => /payment receipt/i.test(m.subject))!;
      expect(mail.to).toBe(s.author.email);
      expect(mail.subject).toBe('Your payment receipt: APME 2026 receipt 0001');
      const token = /\/receipt\/([A-Za-z0-9_-]+)/.exec(mail.html)![1];

      // The link opens the receipt without signing in.
      const opened = await http()
        .get(api(`/receipts/${token}`))
        .expect(200);
      expect(opened.body).toMatchObject({
        receiptNo: 1,
        name: 'Elisha Ochola',
      });
      await http().get(api('/receipts/not-a-real-token-at-all-x')).expect(404);

      // Sent again: the same link, a new send time.
      const record = await as(s.chair.token).get(s.records).expect(200);
      const firstSent = (
        record.body as Array<{ id: string; receiptSentAt: string | null }>
      ).find((r) => r.id === ada.body.id)!.receiptSentAt;
      expect(firstSent).toEqual(expect.any(String));
      await send([ada.body.id]).expect(200);
      const tokens = await t.db.query<{ receipt_token: string }>(
        'select receipt_token from conference_participants where id = $1',
        [ada.body.id],
      );
      expect(tokens.rows[0].receipt_token).toBe(token);

      await send([]).expect(400);
      await as(s.author.token)
        .post(`/conferences/${s.conferenceId}/receipts/send`, {
          participantIds: [ada.body.id],
        })
        .expect(403);
      const log = await s.activity();
      expect(
        log.filter((e) => e.description === 'Emailed 1 payment receipt.'),
      ).toHaveLength(2);
    });
  });

  describe('participation form', () => {
    const answers = {
      mode: 'physical',
      conferenceDate: '2026-12-08',
      fullName: 'Ada Author',
      email: 'ada@uni.example',
      organization: 'Test University',
      designation: 'Associate Professor',
      country: 'India',
      contactNumber: '+91 98765 43210',
      receiptName: 'Dr. Ada Author',
      travellingFrom: 'Pune, India',
    };

    it('opens for an author whose own fee is paid, once the chair opened it', async () => {
      const s = await setup();
      const path = `/submissions/${s.first}/participation`;
      const settings = `/conferences/${s.conferenceId}/registration-settings`;
      const open = (on: boolean) =>
        as(s.chair.token)
          .put(settings, {
            organiserName: null,
            organiserLogoId: null,
            participationFormOpen: on,
          })
          .expect(200);

      const closed = await as(s.author.token).get(path).expect(200);
      expect(closed.body).toMatchObject({
        open: false,
        canFill: false,
        reason: 'The organisers haven’t opened the participation form yet.',
        participantId: null,
        paperId: 'APME-1',
        paperTitle: 'Graph networks for protein folding',
        conferenceYear: 2026,
        startDate: '2026-12-07',
        endDate: '2026-12-09',
        prefill: {
          fullName: 'Ada Author',
          email: s.author.email,
          organization: 'Test University',
          country: 'India',
        },
        form: null,
      });

      await open(true);
      const unpaidRecord = await s
        .record(
          { name: 'Ada Author', email: s.author.email },
          {
            payment: 'not_paid',
            amount: null,
            method: null,
            paidOn: null,
            transactionRef: null,
            payerName: null,
          },
        )
        .expect(201);
      const notPaid = await as(s.author.token).get(path).expect(200);
      expect(notPaid.body).toMatchObject({
        canFill: false,
        reason:
          'The form opens once your registration fee is recorded as paid.',
      });
      const refused = await as(s.author.token)
        .form(path, answers, PNG)
        .expect(422);
      expect(refused.body.message).toMatch(/recorded as paid/);

      // Paid: the author can fill it in; someone else can't even see the paper.
      await as(s.chair.token)
        .put(`${s.records}/${unpaidRecord.body.id}`, {
          category: 'author',
          submissionId: s.first,
          name: 'Ada Author',
          email: s.author.email,
          affiliation: null,
          country: null,
          attendance: null,
          registered: true,
          payment: 'paid',
          amount: 260,
          currency: null,
          method: 'online',
          paidOn: '2026-11-18',
          transactionRef: '20262786',
          payerName: null,
          signatureId: null,
          note: null,
        })
        .expect(200);
      const ready = await as(s.author.token).get(path).expect(200);
      expect(ready.body).toMatchObject({
        open: true,
        canFill: true,
        reason: null,
        participantId: unpaidRecord.body.id,
      });
      await as(s.outsider.token).get(path).expect(404);
    });

    it('checks the answers, keeps the photo, and shows the form to the chairs', async () => {
      const s = await setup();
      await as(s.chair.token)
        .put(`/conferences/${s.conferenceId}/registration-settings`, {
          organiserName: null,
          organiserLogoId: null,
          participationFormOpen: true,
        })
        .expect(200);
      const ada = await s
        .record({ name: 'Ada Author', email: s.author.email })
        .expect(201);
      const path = `/submissions/${s.first}/participation`;

      const noPhoto = await as(s.author.token).form(path, answers).expect(400);
      expect(noPhoto.body.message).toBe('Upload your photograph.');
      await as(s.author.token).form(path, answers, PDF, 'me.pdf').expect(400);
      const outside = await as(s.author.token)
        .form(path, { ...answers, conferenceDate: '2026-12-10' }, PNG)
        .expect(400);
      expect(outside.body.message).toBe(
        'Choose one of the conference’s dates.',
      );
      const { travellingFrom: _drop, ...noTravel } = answers;
      const travel = await as(s.author.token)
        .form(path, noTravel, PNG)
        .expect(400);
      expect(travel.body.message).toBe('Enter where you are travelling from.');
      await as(s.author.token)
        .form(path, { ...answers, mode: 'hybrid' }, PNG)
        .expect(400);

      const sent = await as(s.author.token)
        .form(path, answers, PNG)
        .expect(200);
      expect(sent.body.form).toMatchObject({
        mode: 'physical',
        conferenceDate: '2026-12-08',
        receiptName: 'Dr. Ada Author',
        travellingFrom: 'Pune, India',
        photoName: 'me.png',
        photoSize: PNG.length,
      });

      // Changed to Digital without a new photo: the photo stays, Travelling From goes.
      const digital = await as(s.author.token)
        .form(path, { ...answers, mode: 'virtual' })
        .expect(200);
      expect(digital.body.form).toMatchObject({
        mode: 'virtual',
        travellingFrom: null,
        photoName: 'me.png',
      });
      const photo = await as(s.author.token).get(`${path}/photo`).expect(200);
      expect(photo.headers['content-type']).toMatch(/image\/png/);

      // The form sets the attendance and the name on the receipt.
      const receipt = await as(s.chair.token)
        .get(`${s.records}/${ada.body.id}/receipt-data`)
        .expect(200);
      expect(receipt.body.name).toBe('Dr. Ada Author');
      const list = await as(s.chair.token).get(s.records).expect(200);
      expect(list.body[0]).toMatchObject({
        attendance: 'virtual',
        participation: { mode: 'virtual', conferenceDate: '2026-12-08' },
      });
      const paper = await as(s.chair.token)
        .get(`/submissions/${s.first}`)
        .expect(200);
      expect(paper.body.participants[0].participation).toMatchObject({
        mode: 'virtual',
      });

      // The chairs read the whole form and the photo.
      const full = await as(s.chair.token)
        .get(`${s.records}/${ada.body.id}/participation`)
        .expect(200);
      expect(full.body).toMatchObject({
        fullName: 'Ada Author',
        designation: 'Associate Professor',
        contactNumber: '+91 98765 43210',
      });
      await as(s.chair.token)
        .get(`${s.records}/${ada.body.id}/participation/photo`)
        .expect(200);
      await as(s.author.token)
        .get(`${s.records}/${ada.body.id}/participation`)
        .expect(403);

      const log = await s.activity();
      expect(log.map((e) => e.description)).toEqual(
        expect.arrayContaining([
          'Ada Author confirmed their participation in APME-1 (Physical).',
          'Ada Author changed their participation form for APME-1 (Digital).',
        ]),
      );
    });
  });
});
