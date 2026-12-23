import request from 'supertest';
import { vi } from 'vitest';
import {
  createTestApp,
  type TestApp,
  type TestUser,
} from './support/test-app.js';

type Sent = {
  from: string;
  to: string;
  subject: string;
  replyTo?: string | null;
};

describe("Conference Settings > Email Server (a conference's own SMTP server)", () => {
  let t: TestApp;
  let sent: Sent[];
  let failWith: string | null;
  let verified: number;

  beforeAll(async () => {
    t = await createTestApp();
    const { ConferenceSmtpStore } =
      await import('../src/core/email/conference-smtp.store.js');
    // The conferences' servers are fakes: they record what they were asked to send.
    vi.spyOn(t.app.get(ConferenceSmtpStore), 'build').mockImplementation(() => {
      const fake = {
        verify: async () => {
          verified += 1;
          if (failWith) throw new Error(failWith);
        },
        send: async (email: Sent) => {
          if (failWith) throw new Error(failWith);
          sent.push(email);
          return 'fake-id';
        },
        sendBatch: async (emails: Sent[]) => {
          const out: { id?: string; error?: string }[] = [];
          for (const e of emails) {
            try {
              out.push({ id: await fake.send(e) });
            } catch (error) {
              out.push({ error: (error as Error).message });
            }
          }
          return out;
        },
        close: () => undefined,
      };
      return fake as never;
    });
  });
  afterAll(() => t.close());
  beforeEach(async () => {
    sent = [];
    failWith = null;
    verified = 0;
    // The Email Server is off until a Super Admin switches it on (Platform settings): these tests run with it on.
    await t.db.exec(
      'insert into platform_settings (id, email_server_enabled) values (1, true)',
    );
  });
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
    delete: (path: string) =>
      http().delete(api(path)).set('Authorization', `Bearer ${token}`),
  });
  async function conference(
    chair: TestUser & { token: string },
    acronym: string,
  ) {
    const res = await as(chair.token)
      .post('/conferences', {
        acronym,
        title: `Conference ${acronym}`,
        startDate: '2027-06-01',
        endDate: '2027-06-03',
      })
      .expect(201);
    return res.body.id as string;
  }

  const form = {
    host: 'smtp.chair.test',
    port: 587,
    secure: false,
    username: 'chairs@chair.test',
    password: 'S3cret-App-Password',
    fromName: 'ICX Chairs',
    fromEmail: 'chairs@chair.test',
  };
  /** Queues one email of the conference (a committee invitation) and sends the queue. */
  async function inviteSomeone(
    token: string,
    conferenceId: string,
    email: string,
  ) {
    await as(token)
      .post(`/conferences/${conferenceId}/members`, { email })
      .expect(201);
    await t.sendQueuedEmails();
  }
  const reached = (email: string) => t.outbox().filter((m) => m.to === email);

  it('is empty at first, and never shows the platform server (.env) to a chair', async () => {
    const chair = await person();
    const id = await conference(chair, 'ICX 2027');
    const res = await as(chair.token)
      .get(`/conferences/${id}/smtp-settings`)
      .expect(200);
    expect(res.body).toMatchObject({
      configured: false,
      host: null,
      username: null,
      fromEmail: null,
      passwordSet: false,
      enabled: false,
    });
    expect(JSON.stringify(res.body)).not.toMatch(/example\.test|smtp\./i);
  });

  it('is for the chairs of that conference only', async () => {
    const chair = await person();
    const other = await person();
    const id = await conference(chair, 'ICX 2027');
    for (const res of [
      await as(other.token).get(`/conferences/${id}/smtp-settings`),
      await as(other.token).put(`/conferences/${id}/smtp-settings`, form),
      await as(other.token).post(`/conferences/${id}/smtp-settings/test`),
    ]) {
      expect([403, 404]).toContain(res.status);
    }
  });

  it('saves the server with the password sealed, and never returns it', async () => {
    const chair = await person();
    const id = await conference(chair, 'ICX 2027');
    const res = await as(chair.token)
      .put(`/conferences/${id}/smtp-settings`, form)
      .expect(200);
    expect(res.body).toMatchObject({
      configured: true,
      host: 'smtp.chair.test',
      username: 'chairs@chair.test',
      passwordSet: true,
      enabled: false,
      verifiedAt: null,
    });
    expect(JSON.stringify(res.body)).not.toContain(form.password);
    const get = await as(chair.token)
      .get(`/conferences/${id}/smtp-settings`)
      .expect(200);
    expect(JSON.stringify(get.body)).not.toContain(form.password);
    const row = await t.db.query<{ password_encrypted: string }>(
      'select password_encrypted from conference_smtp_settings where conference_id = $1',
      [id],
    );
    expect(row.rows[0].password_encrypted).not.toContain(form.password);
    expect(row.rows[0].password_encrypted.split('.')).toHaveLength(3);
    // The audit log keeps no password either.
    const audit = await t.db.query<{ data: unknown }>(
      `select data from audit_log where action = 'conference.smtp_saved'`,
    );
    expect(JSON.stringify(audit.rows)).not.toContain(form.password);
    // The first save needs a password.
    const other = await conference(chair, 'ICY 2027');
    await as(chair.token)
      .put(`/conferences/${other}/smtp-settings`, {
        ...form,
        password: undefined,
      })
      .expect(400);
  });

  it('can only be switched on after a test email got through', async () => {
    const chair = await person();
    const id = await conference(chair, 'ICX 2027');
    await as(chair.token)
      .put(`/conferences/${id}/smtp-settings`, form)
      .expect(200);
    const early = await as(chair.token)
      .patch(`/conferences/${id}/smtp-settings/enabled`, { enabled: true })
      .expect(422);
    expect(early.body.message).toMatch(/test email/i);

    failWith = 'Invalid login: 535 Authentication failed';
    const bad = await as(chair.token)
      .post(`/conferences/${id}/smtp-settings/test`)
      .expect(422);
    expect(bad.body.message).toContain('Authentication failed');
    const failed = await as(chair.token)
      .get(`/conferences/${id}/smtp-settings`)
      .expect(200);
    expect(failed.body.lastError).toContain('Authentication failed');
    expect(failed.body.verifiedAt).toBeNull();

    failWith = null;
    const ok = await as(chair.token)
      .post(`/conferences/${id}/smtp-settings/test`)
      .expect(200);
    expect(ok.body).toEqual({ ok: true, sentTo: chair.email });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      to: chair.email,
      from: '"ICX Chairs" <chairs@chair.test>',
    });
    const on = await as(chair.token)
      .patch(`/conferences/${id}/smtp-settings/enabled`, { enabled: true })
      .expect(200);
    expect(on.body).toMatchObject({ enabled: true, lastError: null });
    expect(on.body.verifiedAt).not.toBeNull();
  });

  it("sends that conference's emails through its server and every other conference's through the platform's", async () => {
    const chair = await person();
    const id = await conference(chair, 'ICX 2027');
    const plainId = await conference(chair, 'ICY 2027');
    await as(chair.token)
      .put(`/conferences/${id}/smtp-settings`, form)
      .expect(200);
    await as(chair.token)
      .post(`/conferences/${id}/smtp-settings/test`)
      .expect(200);
    await as(chair.token)
      .patch(`/conferences/${id}/smtp-settings/enabled`, { enabled: true })
      .expect(200);
    await t.sendQueuedEmails();
    t.outbox().length = 0;
    sent = [];

    const mine = await person();
    const plain = await person();
    await inviteSomeone(chair.token, id, mine.email);
    expect(sent.map((m) => m.to)).toEqual([mine.email]);
    expect(sent[0].from).toBe('"ICX Chairs" <chairs@chair.test>');
    expect(reached(mine.email)).toHaveLength(0);

    await inviteSomeone(chair.token, plainId, plain.email);
    expect(reached(plain.email)).toHaveLength(1);
    expect(sent.map((m) => m.to)).toEqual([mine.email]);

    // Switched off: back to the platform's server, as before.
    await as(chair.token)
      .patch(`/conferences/${id}/smtp-settings/enabled`, { enabled: false })
      .expect(200);
    const again = await person();
    await inviteSomeone(chair.token, id, again.email);
    expect(reached(again.email)).toHaveLength(1);
    expect(sent.map((m) => m.to)).toEqual([mine.email]);
  });

  it("does not fall back to the platform's server when the conference's own fails: the reason is on its page and in Email Logs", async () => {
    const chair = await person();
    const id = await conference(chair, 'ICX 2027');
    await as(chair.token)
      .put(`/conferences/${id}/smtp-settings`, form)
      .expect(200);
    await as(chair.token)
      .post(`/conferences/${id}/smtp-settings/test`)
      .expect(200);
    await as(chair.token)
      .patch(`/conferences/${id}/smtp-settings/enabled`, { enabled: true })
      .expect(200);
    await t.sendQueuedEmails();
    t.outbox().length = 0;

    failWith = 'Connection timeout';
    const who = await person();
    await inviteSomeone(chair.token, id, who.email);
    expect(reached(who.email)).toHaveLength(0);
    const log = await t.db.query<{ status: string; error: string }>(
      'select status, error from email_log where lower(to_email) = lower($1)',
      [who.email],
    );
    expect(log.rows[0].status).toBe('queued');
    expect(log.rows[0].error).toContain(
      'Your email server: Connection timeout',
    );
    const page = await as(chair.token)
      .get(`/conferences/${id}/smtp-settings`)
      .expect(200);
    expect(page.body.lastError).toContain('Connection timeout');

    // The server comes back: the queued email goes out and the problem is cleared.
    failWith = null;
    await t.db.query(
      `update email_log set next_attempt_at = now() where lower(to_email) = lower($1)`,
      [who.email],
    );
    await t.sendQueuedEmails();
    expect(sent.map((m) => m.to)).toContain(who.email);
    const healed = await as(chair.token)
      .get(`/conferences/${id}/smtp-settings`)
      .expect(200);
    expect(healed.body.lastError).toBeNull();
  });

  it('asks for a new test when the connection changes, but not for a display name', async () => {
    const chair = await person();
    const id = await conference(chair, 'ICX 2027');
    await as(chair.token)
      .put(`/conferences/${id}/smtp-settings`, form)
      .expect(200);
    await as(chair.token)
      .post(`/conferences/${id}/smtp-settings/test`)
      .expect(200);
    await as(chair.token)
      .patch(`/conferences/${id}/smtp-settings/enabled`, { enabled: true })
      .expect(200);

    const renamed = await as(chair.token)
      .put(`/conferences/${id}/smtp-settings`, {
        ...form,
        password: undefined,
        fromName: 'New name',
      })
      .expect(200);
    expect(renamed.body).toMatchObject({ enabled: true, fromName: 'New name' });
    expect(renamed.body.verifiedAt).not.toBeNull();

    const moved = await as(chair.token)
      .put(`/conferences/${id}/smtp-settings`, {
        ...form,
        password: undefined,
        host: 'mail.other.test',
      })
      .expect(200);
    expect(moved.body).toMatchObject({
      enabled: false,
      verifiedAt: null,
      host: 'mail.other.test',
    });
  });

  it('is removed with DELETE: the platform server is used again', async () => {
    const chair = await person();
    const id = await conference(chair, 'ICX 2027');
    await as(chair.token)
      .put(`/conferences/${id}/smtp-settings`, form)
      .expect(200);
    const res = await as(chair.token)
      .delete(`/conferences/${id}/smtp-settings`)
      .expect(200);
    expect(res.body.configured).toBe(false);
    const row = await t.db.query(
      'select 1 from conference_smtp_settings where conference_id = $1',
      [id],
    );
    expect(row.rows).toHaveLength(0);
  });

  describe('the Super Admin switch', () => {
    async function admin() {
      const user = await t.createUser({ firstName: 'Ada', lastName: 'Admin' });
      await t.db.query('update users set is_super_admin = true where id = $1', [
        user.id,
      ]);
      return { ...user, token: await t.tokenFor(user.id, true) };
    }

    it('is off by default: the chair routes answer 403 and features say so', async () => {
      await t.db.exec('delete from platform_settings');
      const chair = await person();
      const id = await conference(chair, 'ICX 2027');
      await as(chair.token).get(`/conferences/${id}/smtp-settings`).expect(403);
      await as(chair.token)
        .put(`/conferences/${id}/smtp-settings`, form)
        .expect(403);
      await as(chair.token)
        .post(`/conferences/${id}/smtp-settings/test`)
        .expect(403);
      await as(chair.token)
        .delete(`/conferences/${id}/smtp-settings`)
        .expect(403);
      const features = await as(chair.token)
        .get('/platform/features')
        .expect(200);
      expect(features.body).toEqual({ emailServer: false });
    });

    it("turning it off sends through the platform sender but keeps the chair's saved settings; on again brings them back", async () => {
      const ada = await admin();
      const chair = await person();
      const id = await conference(chair, 'ICX 2027');
      await as(chair.token)
        .put(`/conferences/${id}/smtp-settings`, form)
        .expect(200);
      await as(chair.token)
        .post(`/conferences/${id}/smtp-settings/test`)
        .expect(200);
      await as(chair.token)
        .patch(`/conferences/${id}/smtp-settings/enabled`, { enabled: true })
        .expect(200);
      await t.sendQueuedEmails();
      t.outbox().length = 0;
      sent = [];

      const off = await as(ada.token)
        .put('/admin/platform-settings', { emailServerEnabled: false })
        .expect(200);
      expect(off.body).toMatchObject({ emailServerEnabled: false });
      expect(
        (await as(chair.token).get('/platform/features').expect(200)).body,
      ).toEqual({ emailServer: false });
      const one = await person();
      await inviteSomeone(chair.token, id, one.email);
      expect(reached(one.email)).toHaveLength(1);
      expect(sent).toHaveLength(0);
      const kept = await t.db.query<{ enabled: boolean; host: string }>(
        'select enabled, host from conference_smtp_settings where conference_id = $1',
        [id],
      );
      expect(kept.rows[0]).toMatchObject({
        enabled: true,
        host: 'smtp.chair.test',
      });

      const on = await as(ada.token)
        .put('/admin/platform-settings', { emailServerEnabled: true })
        .expect(200);
      expect(on.body).toMatchObject({ emailServerEnabled: true });
      const settings = await as(chair.token)
        .get(`/conferences/${id}/smtp-settings`)
        .expect(200);
      expect(settings.body).toMatchObject({
        enabled: true,
        host: 'smtp.chair.test',
      });
      const two = await person();
      await inviteSomeone(chair.token, id, two.email);
      expect(sent.map((m) => m.to)).toEqual([two.email]);
      expect(reached(two.email)).toHaveLength(0);
    });

    it('changes one switch without touching the other', async () => {
      const ada = await admin();
      await as(ada.token)
        .put('/admin/platform-settings', { multiAccountEnabled: true })
        .expect(200);
      const res = await as(ada.token)
        .put('/admin/platform-settings', { emailServerEnabled: false })
        .expect(200);
      expect(res.body).toMatchObject({
        multiAccountEnabled: true,
        emailServerEnabled: false,
      });
    });
  });
});
