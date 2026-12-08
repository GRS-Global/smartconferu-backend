import request from 'supertest';
import { createTestApp, type TestApp } from './support/test-app.js';

describe('Admins: adding admins from the console', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());
  afterEach(() => t.reset());

  const http = () => request(t.app.getHttpServer());
  const api = (path: string) => `/api/v1${path}`;
  const as = (token: string) => ({
    get: (path: string) =>
      http().get(api(path)).set('Authorization', `Bearer ${token}`),
    post: (path: string, body?: object) =>
      http()
        .post(api(path))
        .set('Authorization', `Bearer ${token}`)
        .send(body ?? {}),
    del: (path: string) =>
      http().delete(api(path)).set('Authorization', `Bearer ${token}`),
  });

  async function mainAdmin() {
    const user = await t.createUser({ firstName: 'Mira', lastName: 'Main' });
    await t.db.query(
      'update users set is_super_admin = true, is_main_admin = true, admin_only = true where id = $1',
      [user.id],
    );
    return { ...user, token: await t.tokenFor(user.id, true) };
  }

  /** The token in the last invitation email sent to this address. */
  async function inviteLink(to: string): Promise<string> {
    let token = '';
    await vi.waitFor(() => {
      const mail = [...t.outbox()].reverse().find((m) => m.to === to);
      const match = mail?.text.match(/accept-invite\?token=([^\s)"&]+)/);
      expect(match).toBeTruthy();
      token = decodeURIComponent(match![1]);
    });
    return token;
  }

  it('adds a new person: they choose a password from the link, then sign in to the console', async () => {
    const main = await mainAdmin();
    const res = await as(main.token)
      .post('/admin/admins', {
        email: 'New.Admin@Example.org',
        firstName: 'Nina',
        lastName: 'New',
      })
      .expect(200);
    expect(res.body.canManage).toBe(true);
    expect(res.body.invites).toEqual([
      expect.objectContaining({
        email: 'new.admin@example.org',
        name: 'Nina New',
        existingUser: false,
        invitedBy: 'Mira Main',
        expired: false,
      }),
    ]);
    // Nothing exists until they accept.
    const before = await t.db.query(
      `select 1 from users where email = 'new.admin@example.org'`,
    );
    expect(before.rows).toHaveLength(0);

    const token = await inviteLink('new.admin@example.org');
    const preview = await http()
      .get(api(`/admin-invite?token=${encodeURIComponent(token)}`))
      .expect(200);
    expect(preview.body).toEqual({
      email: 'new.admin@example.org',
      name: 'Nina New',
      invitedBy: 'Mira Main',
      existingAccount: false,
      needsPassword: true,
    });
    await http().post(api('/admin-invite/accept')).send({ token }).expect(400);
    await http()
      .post(api('/admin-invite/accept'))
      .send({ token, password: 'short' })
      .expect(400);
    await http()
      .post(api('/admin-invite/accept'))
      .send({ token, password: 'a long and good password' })
      .expect(200, { email: 'new.admin@example.org' });

    const { rows } = await t.db.query<{
      id: string;
      is_super_admin: boolean;
      is_main_admin: boolean;
      admin_only: boolean;
      verified: boolean;
    }>(
      `select id, is_super_admin, is_main_admin, admin_only, email_verified_at is not null as verified from users where email = 'new.admin@example.org'`,
    );
    expect(rows[0]).toMatchObject({
      is_super_admin: true,
      is_main_admin: false,
      admin_only: true,
      verified: true,
    });
    // The link works once.
    await http()
      .get(api(`/admin-invite?token=${encodeURIComponent(token)}`))
      .expect(400);

    // Signing in with the new password asks for the emailed code, as for every admin.
    const signIn = await http()
      .post(api('/auth/sign-in'))
      .send({
        email: 'new.admin@example.org',
        password: 'a long and good password',
      })
      .expect(200);
    expect(signIn.body.mfaRequired).toBe(true);
    // Forgot password works for the new admin too.
    await http()
      .post(api('/auth/admin/password/forgot'))
      .send({ email: 'new.admin@example.org' })
      .expect(202);

    // Same data, but an added admin can't add admins.
    const added = await t.tokenFor(rows[0].id, true);
    const team = await as(added).get('/admin/admins').expect(200);
    expect(team.body.canManage).toBe(false);
    expect(
      team.body.admins.map((a: { name: string; mainAdmin: boolean }) => [
        a.name,
        a.mainAdmin,
      ]),
    ).toEqual([
      ['Mira Main', true],
      ['Nina New', false],
    ]);
    expect(team.body.admins[1]).toMatchObject({
      alsoUser: false,
      addedBy: 'Mira Main',
    });
    await as(added)
      .post('/admin/admins', { email: 'x@example.org', firstName: 'X' })
      .expect(403);
    await as(added).del(`/admin/admins/${main.id}`).expect(403);
    await as(added).get('/admin/users').expect(200);
  });

  it('makes an existing user admin: they accept and keep their account and the user app', async () => {
    const main = await mainAdmin();
    const chair = await t.createUser({
      firstName: 'Carla',
      lastName: 'Chair',
      email: 'carla@uni.example',
    });
    await as(main.token)
      .post('/admin/admins', { email: 'CARLA@uni.example' })
      .expect(200);
    const token = await inviteLink('carla@uni.example');
    const preview = await http()
      .get(api(`/admin-invite?token=${encodeURIComponent(token)}`))
      .expect(200);
    expect(preview.body).toMatchObject({
      name: 'Carla Chair',
      existingAccount: true,
      needsPassword: false,
    });
    // Before accepting they are still an ordinary user.
    const users = await as(main.token).get('/admin/users').expect(200);
    expect(users.body.data.map((u: { id: string }) => u.id)).toContain(
      chair.id,
    );
    await http().post(api('/admin-invite/accept')).send({ token }).expect(200);

    const me = await http()
      .get(api('/me'))
      .set('Authorization', `Bearer ${await t.tokenFor(chair.id)}`)
      .expect(200);
    expect(me.body).toMatchObject({ isSuperAdmin: true, adminOnly: false });
    // Admins are on the Admins page, not in Users.
    const after = await as(main.token).get('/admin/users').expect(200);
    expect(after.body.data.map((u: { id: string }) => u.id)).not.toContain(
      chair.id,
    );
    const team = await as(main.token).get('/admin/admins').expect(200);
    expect(
      team.body.admins.find((a: { id: string }) => a.id === chair.id),
    ).toMatchObject({ alsoUser: true, mainAdmin: false });
    // They sign in with their usual password (and the emailed code).
    const signIn = await http()
      .post(api('/auth/sign-in'))
      .send({ email: chair.email, password: chair.password })
      .expect(200);
    expect(signIn.body.mfaRequired).toBe(true);

    // Taking the access away leaves them an ordinary user again.
    await as(main.token).del(`/admin/admins/${chair.id}`).expect(200);
    const { rows } = await t.db.query<{ is_super_admin: boolean }>(
      'select is_super_admin from users where id = $1',
      [chair.id],
    );
    expect(rows[0].is_super_admin).toBe(false);
    await as(main.token).del(`/admin/admins/${main.id}`).expect(422);
  });

  it('resends, cancels and refuses duplicates', async () => {
    const main = await mainAdmin();
    const other = await mainAdmin();
    await as(main.token)
      .post('/admin/admins', { email: 'pat@example.org', firstName: 'Pat' })
      .expect(200);
    await as(main.token)
      .post('/admin/admins', { email: 'pat@example.org', firstName: 'Pat' })
      .expect(409);
    await as(main.token)
      .post('/admin/admins', { email: 'nobody@example.org' })
      .expect(400);
    await as(main.token)
      .post('/admin/admins', { email: other.email })
      .expect(409);

    const first = await inviteLink('pat@example.org');
    const list = await as(main.token).get('/admin/admins').expect(200);
    const inviteId = list.body.invites[0].id as string;
    t.outbox().length = 0;
    await as(main.token)
      .post(`/admin/admins/invites/${inviteId}/resend`)
      .expect(200);
    const second = await inviteLink('pat@example.org');
    expect(second).not.toBe(first);
    await http()
      .get(api(`/admin-invite?token=${encodeURIComponent(first)}`))
      .expect(400);
    await http()
      .get(api(`/admin-invite?token=${encodeURIComponent(second)}`))
      .expect(200);

    const cancelled = await as(main.token)
      .del(`/admin/admins/invites/${inviteId}`)
      .expect(200);
    expect(cancelled.body.invites).toEqual([]);
    await http()
      .get(api(`/admin-invite?token=${encodeURIComponent(second)}`))
      .expect(400);
    // A main admin's access can't be taken away from here.
    await as(main.token).del(`/admin/admins/${other.id}`).expect(403);
  });
});
