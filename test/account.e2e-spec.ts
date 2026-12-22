import { randomUUID } from 'node:crypto';
import request from 'supertest';
import {
  APP_ORIGIN,
  cookieFrom,
  createTestApp,
  linkToken,
  type TestApp,
  type TestUser,
} from './support/test-app.js';

describe('Account: email address and sessions', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());
  afterEach(() => t.reset());

  const http = () => request(t.app.getHttpServer());

  async function signIn(user: TestUser, userAgent = 'test-browser') {
    const res = await http()
      .post('/api/v1/auth/sign-in')
      .set('User-Agent', userAgent)
      .send({ email: user.email, password: user.password })
      .expect(200);
    return {
      bearer: `Bearer ${res.body.accessToken}`,
      refresh: cookieFrom(res.headers['set-cookie'], 'sc_refresh')!,
    };
  }

  const refresh = (cookie: string) =>
    http()
      .post('/api/v1/auth/refresh')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', cookie);

  describe('changing the email address', () => {
    it('asks an account without a password for an emailed code', async () => {
      const user = await t.createUser({ email: 'nopass@example.org' });
      const { bearer } = await signIn(user);
      await t.db.query('update users set password_hash = null where id = $1', [
        user.id,
      ]);
      const change = (body: Record<string, string>) =>
        http()
          .post('/api/v1/auth/email/change')
          .set('Authorization', bearer)
          .send({ newEmail: 'moved@example.org', ...body });

      const none = await change({}).expect(400);
      expect(none.body.code).toBe('AUTH_INVALID_CODE');
      await change({ emailCode: '000000' }).expect(400);

      await http()
        .post('/api/v1/auth/reauth/code')
        .set('Authorization', bearer)
        .expect(204);
      const mail = t.outbox().at(-1)!;
      expect(mail.to).toBe('nopass@example.org');
      const emailCode = /\b(\d{6})\b/.exec(mail.text)![1];
      await change({ emailCode }).expect(202);
      // the code works once
      await change({ emailCode }).expect(400);
    });

    it("does not take another account's code", async () => {
      const a = await t.createUser({ email: 'a-user@example.org' });
      const b = await t.createUser({ email: 'b-user@example.org' });
      const sa = await signIn(a);
      const sb = await signIn(b);
      await t.db.query(
        'update users set password_hash = null where id in ($1, $2)',
        [a.id, b.id],
      );
      await http()
        .post('/api/v1/auth/reauth/code')
        .set('Authorization', sa.bearer)
        .expect(204);
      const aCode = /\b(\d{6})\b/.exec(t.outbox().at(-1)!.text)![1];
      await http()
        .post('/api/v1/auth/email/change')
        .set('Authorization', sb.bearer)
        .send({ newEmail: 'x@example.org', emailCode: aCode })
        .expect(400);
    });

    it('changes it only once the new address is confirmed', async () => {
      const user = await t.createUser({ email: 'old@example.org' });
      const { bearer } = await signIn(user);

      await http()
        .post('/api/v1/auth/email/change')
        .set('Authorization', bearer)
        .send({ newEmail: 'New@Example.org', currentPassword: user.password })
        .expect(202);

      const [confirm, notice] = t.outbox().slice(-2);
      expect(confirm).toMatchObject({
        to: 'new@example.org',
        subject: 'Confirm your new email address',
      });
      expect(notice).toMatchObject({
        to: 'old@example.org',
        subject: 'Your email address is being changed',
      });

      // Nothing has changed yet.
      await http()
        .post('/api/v1/auth/sign-in')
        .send({ email: 'old@example.org', password: user.password })
        .expect(200);

      const token = linkToken(confirm.text);
      await http()
        .post('/api/v1/auth/email/change/confirm')
        .send({ token })
        .expect(204);
      expect(t.outbox().at(-1)).toMatchObject({
        to: 'old@example.org',
        subject: 'Your email address was changed',
      });

      await http()
        .post('/api/v1/auth/sign-in')
        .send({ email: 'new@example.org', password: user.password })
        .expect(200);
      await http()
        .post('/api/v1/auth/sign-in')
        .send({ email: 'old@example.org', password: user.password })
        .expect(401);
      await http()
        .post('/api/v1/auth/email/change/confirm')
        .send({ token })
        .expect(400);
    });

    it('ends every session when the address changes', async () => {
      const user = await t.createUser({ email: 'old2@example.org' });
      const first = await signIn(user, 'laptop');
      const second = await signIn(user, 'phone');
      await http()
        .post('/api/v1/auth/email/change')
        .set('Authorization', first.bearer)
        .send({ newEmail: 'new2@example.org', currentPassword: user.password })
        .expect(202);
      const confirm = t.outbox().find((m) => m.to === 'new2@example.org')!;
      await http()
        .post('/api/v1/auth/email/change/confirm')
        .send({ token: linkToken(confirm.text) })
        .expect(204);
      await refresh(first.refresh).expect(401);
      await refresh(second.refresh).expect(401);
      // Signing in again with the new address works.
      await http()
        .post('/api/v1/auth/sign-in')
        .send({ email: 'new2@example.org', password: user.password })
        .expect(200);
    });

    it('needs the current password', async () => {
      const user = await t.createUser();
      const { bearer } = await signIn(user);
      const res = await http()
        .post('/api/v1/auth/email/change')
        .set('Authorization', bearer)
        .send({
          newEmail: 'new@example.org',
          currentPassword: 'wrong password',
        })
        .expect(400);
      expect(res.body.code).toBe('AUTH_INVALID_CREDENTIALS');
    });

    it('answers the same for an address that belongs to another account, and warns its owner', async () => {
      await t.createUser({ email: 'taken@example.org' });
      const user = await t.createUser();
      const { bearer } = await signIn(user);
      const before = t.outbox().length;
      await http()
        .post('/api/v1/auth/email/change')
        .set('Authorization', bearer)
        .send({ newEmail: 'taken@example.org', currentPassword: user.password })
        .expect(202);
      // Same answer as for a free address; no confirmation link is made, the owner is told instead.
      const sent = t.outbox().slice(before);
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({
        to: 'taken@example.org',
        subject: 'Someone tried to use your email address',
      });
    });

    it('refuses the confirmation if the address was taken in the meantime', async () => {
      const user = await t.createUser();
      const { bearer } = await signIn(user);
      await http()
        .post('/api/v1/auth/email/change')
        .set('Authorization', bearer)
        .send({ newEmail: 'race@example.org', currentPassword: user.password })
        .expect(202);
      const token = linkToken(
        t.outbox().find((e) => e.to === 'race@example.org')!.text,
      );
      await t.createUser({ email: 'race@example.org' });
      await http()
        .post('/api/v1/auth/email/change/confirm')
        .send({ token })
        .expect(409);
    });
  });

  describe('"this wasn\'t me" after an email change', () => {
    async function changed(oldEmail: string, newEmail: string) {
      const user = await t.createUser({ email: oldEmail });
      const { bearer } = await signIn(user);
      await http()
        .post('/api/v1/auth/email/change')
        .set('Authorization', bearer)
        .send({ newEmail, currentPassword: user.password })
        .expect(202);
      const confirm = t.outbox().find((m) => m.to === newEmail)!;
      await http()
        .post('/api/v1/auth/email/change/confirm')
        .send({ token: linkToken(confirm.text) })
        .expect(204);
      const notice = t
        .outbox()
        .filter((m) => m.to === oldEmail)
        .at(-1)!;
      return { user, bearer, notice };
    }

    it('puts the old address back, ends every session and emails a link to set a new password', async () => {
      const { user, bearer, notice } = await changed(
        'mine@example.org',
        'thief@example.org',
      );
      // The email to the old address carries the link, and the old token is already dead.
      expect(notice.subject).toBe('Your email address was changed');
      expect(notice.text).toContain('/revert-email?token=');
      await http().get('/api/v1/me').set('Authorization', bearer).expect(401);
      const stolen = await http()
        .post('/api/v1/auth/sign-in')
        .send({ email: 'thief@example.org', password: user.password })
        .expect(200);
      const thiefBearer = `Bearer ${stolen.body.accessToken as string}`;
      await http()
        .get('/api/v1/me')
        .set('Authorization', thiefBearer)
        .expect(200);

      const token = linkToken(notice.text);
      await http()
        .post('/api/v1/auth/email/revert')
        .send({ token })
        .expect(204);

      // The thief's session ended, the new address no longer signs in, the old one does.
      await http()
        .get('/api/v1/me')
        .set('Authorization', thiefBearer)
        .expect(401);
      await http()
        .post('/api/v1/auth/sign-in')
        .send({ email: 'thief@example.org', password: user.password })
        .expect(401);
      await http()
        .post('/api/v1/auth/sign-in')
        .send({ email: 'mine@example.org', password: user.password })
        .expect(200);
      // A link to set a new password went to the old address, and the link works once.
      const restored = t
        .outbox()
        .filter((m) => m.to === 'mine@example.org')
        .at(-1)!;
      expect(restored.subject).toBe('Your email address was put back');
      await http()
        .post('/api/v1/auth/password/reset')
        .send({
          token: linkToken(restored.text),
          password: 'a brand new passphrase 9',
        })
        .expect(204);
      await http()
        .post('/api/v1/auth/email/revert')
        .send({ token })
        .expect(400);
      // The let-go address is free again.
      const rows = await t.db.query<{ n: number }>(
        "select count(*)::int n from users where lower(email) = 'thief@example.org'",
      );
      expect(rows.rows[0].n).toBe(0);
    });

    it('works for 7 days only, and not if the old address was taken since', async () => {
      const { notice } = await changed(
        'late@example.org',
        'late-new@example.org',
      );
      const token = linkToken(notice.text);
      await t.db.query(
        "update auth_tokens set expires_at = now() - interval '1 minute' where purpose = 'revert_email'",
      );
      await http()
        .post('/api/v1/auth/email/revert')
        .send({ token })
        .expect(400);

      const second = await changed('busy@example.org', 'busy-new@example.org');
      await t.createUser({ email: 'busy@example.org' });
      const taken = await http()
        .post('/api/v1/auth/email/revert')
        .send({ token: linkToken(second.notice.text) })
        .expect(409);
      expect(taken.body.code).toBe('AUTH_EMAIL_IN_USE');
      const ttl = await t.db.query<{ days: number }>(
        "select round(extract(epoch from (expires_at - created_at)) / 86400)::int as days from auth_tokens where purpose = 'revert_email' order by created_at desc limit 1",
      );
      expect(ttl.rows[0].days).toBe(7);
    });

    it('cancels a pending email change when the password changes', async () => {
      const user = await t.createUser({ email: 'pw@example.org' });
      const { bearer } = await signIn(user);
      await http()
        .post('/api/v1/auth/email/change')
        .set('Authorization', bearer)
        .send({
          newEmail: 'pw-new@example.org',
          currentPassword: user.password,
        })
        .expect(202);
      const link = linkToken(
        t.outbox().find((m) => m.to === 'pw-new@example.org')!.text,
      );
      await http()
        .post('/api/v1/auth/password/change')
        .set('Authorization', bearer)
        .send({
          currentPassword: user.password,
          newPassword: 'another strong passphrase 7',
        })
        .expect(204);
      await http()
        .post('/api/v1/auth/email/change/confirm')
        .send({ token: link })
        .expect(400);
    });
  });

  describe('sessions', () => {
    it('lists signed-in devices and marks the current one', async () => {
      const user = await t.createUser();
      const laptop = await signIn(user, 'Laptop Firefox');
      await signIn(user, 'Phone Safari');

      const res = await http()
        .get('/api/v1/auth/sessions')
        .set('Authorization', laptop.bearer)
        .expect(200);
      expect(res.body).toHaveLength(2);
      expect(
        res.body.find((s: { current: boolean }) => s.current),
      ).toMatchObject({
        userAgent: 'Laptop Firefox',
        mfaVerified: false,
      });
    });

    it('keeps one entry per device across refreshes', async () => {
      const user = await t.createUser();
      const laptop = await signIn(user);
      const next = cookieFrom(
        (await refresh(laptop.refresh).expect(200)).headers['set-cookie'],
        'sc_refresh',
      )!;
      await refresh(next).expect(200);
      const res = await http()
        .get('/api/v1/auth/sessions')
        .set('Authorization', laptop.bearer)
        .expect(200);
      expect(res.body).toHaveLength(1);
    });

    it('signs out another device', async () => {
      const user = await t.createUser();
      const laptop = await signIn(user, 'Laptop');
      const phone = await signIn(user, 'Phone');
      const list = await http()
        .get('/api/v1/auth/sessions')
        .set('Authorization', laptop.bearer);
      const phoneSession = list.body.find(
        (s: { userAgent: string }) => s.userAgent === 'Phone',
      );

      await http()
        .delete(`/api/v1/auth/sessions/${phoneSession.id}`)
        .set('Authorization', laptop.bearer)
        .expect(204);
      await refresh(phone.refresh).expect(401);
      await refresh(laptop.refresh).expect(200);

      const after = await http()
        .get('/api/v1/auth/sessions')
        .set('Authorization', laptop.bearer);
      expect(after.body).toHaveLength(1);
    });

    it("can't touch someone else's session", async () => {
      const alice = await t.createUser();
      const bob = await t.createUser();
      const bobSession = await signIn(bob);
      const [session] = (
        await http()
          .get('/api/v1/auth/sessions')
          .set('Authorization', bobSession.bearer)
      ).body;

      const aliceBearer = (await signIn(alice)).bearer;
      await http()
        .delete(`/api/v1/auth/sessions/${session.id}`)
        .set('Authorization', aliceBearer)
        .expect(404);
      await http()
        .delete(`/api/v1/auth/sessions/${randomUUID()}`)
        .set('Authorization', aliceBearer)
        .expect(404);
      await refresh(bobSession.refresh).expect(200);
    });
  });
});
