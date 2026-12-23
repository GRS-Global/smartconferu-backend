import request from 'supertest';
import { APP_ORIGIN, createTestApp, type TestApp } from './support/test-app.js';

/** One cookie of a response, as `name=value` ('' when the response did not set it, or cleared it). */
function cookieOf(setCookie: string[] | string | undefined, name: string) {
  const list = Array.isArray(setCookie)
    ? setCookie
    : setCookie
      ? [setCookie]
      : [];
  const found = list.find(
    (c) => c.startsWith(`${name}=`) && !c.startsWith(`${name}=;`),
  );
  return found ? found.split(';')[0] : '';
}
/** The token of a `name=value` cookie. */
const val = (cookie: string) => cookie.slice(cookie.indexOf('=') + 1);
const cleared = (setCookie: string[] | string | undefined, name: string) =>
  (Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : []).some(
    (c) => c.startsWith(`${name}=;`),
  );

describe('/api/v1/auth: switch account', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());
  afterEach(() => t.reset());
  // Switching is off until a Super Admin turns it on: these tests run with it on.
  beforeEach(() =>
    t.db.exec(
      'insert into platform_settings (id, multi_account_enabled) values (1, true)',
    ),
  );

  const http = () => request(t.app.getHttpServer());
  const signIn = (user: { email: string; password: string }, cookie = '') =>
    http()
      .post('/api/v1/auth/sign-in')
      .set('Cookie', cookie)
      .send({ email: user.email, password: user.password });
  const accounts = (cookie: string) =>
    http()
      .get('/api/v1/auth/accounts')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', cookie);
  const swap = (cookie: string) =>
    http()
      .post('/api/v1/auth/switch')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', cookie);
  const refresh = (cookie: string) =>
    http()
      .post('/api/v1/auth/refresh')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', cookie);

  /** Henil signs in, then Gaurav signs in on the same browser: Gaurav is active, Henil parked. */
  async function twoAccounts() {
    const henil = await t.createUser({ firstName: 'Henil', lastName: 'Shah' });
    const gaurav = await t.createUser({ firstName: 'Gaurav', lastName: 'Rao' });
    const first = await signIn(henil).expect(200);
    const henilCookie = cookieOf(first.headers['set-cookie'], 'sc_refresh');
    const second = await signIn(gaurav, henilCookie).expect(200);
    return {
      henil,
      gaurav,
      henilCookie,
      gauravCookie: cookieOf(second.headers['set-cookie'], 'sc_refresh'),
      parked: cookieOf(second.headers['set-cookie'], 'sc_refresh_other'),
      second,
    };
  }

  it('a plain sign-in keeps one account; nothing is parked', async () => {
    const u = await t.createUser();
    const res = await signIn(u).expect(200);
    expect(cookieOf(res.headers['set-cookie'], 'sc_refresh')).not.toBe('');
    expect(cookieOf(res.headers['set-cookie'], 'sc_refresh_other')).toBe('');
    const list = await accounts(
      cookieOf(res.headers['set-cookie'], 'sc_refresh'),
    ).expect(200);
    expect(list.body.accounts).toEqual([
      expect.objectContaining({ id: u.id, email: u.email, active: true }),
    ]);
  });

  it('signing in as a second person parks the first one and keeps both sessions', async () => {
    const { henil, gaurav, henilCookie, gauravCookie, parked } =
      await twoAccounts();
    expect(val(parked)).toBe(val(henilCookie));
    expect(gauravCookie).not.toBe('');
    const list = await accounts(`${gauravCookie}; ${parked}`).expect(200);
    expect(list.body.accounts).toEqual([
      expect.objectContaining({
        id: gaurav.id,
        name: 'Gaurav Rao',
        active: true,
      }),
      expect.objectContaining({
        id: henil.id,
        name: 'Henil Shah',
        active: false,
      }),
    ]);
    // Henil's session is still good.
    await refresh(henilCookie).expect(200);
  });

  it('switches to the other account and back, each time a working token', async () => {
    const { henil, gaurav, gauravCookie, parked } = await twoAccounts();
    const toHenil = await swap(`${gauravCookie}; ${parked}`).expect(200);
    expect(toHenil.body.user.id).toBe(henil.id);
    const nowActive = cookieOf(toHenil.headers['set-cookie'], 'sc_refresh');
    const nowParked = cookieOf(
      toHenil.headers['set-cookie'],
      'sc_refresh_other',
    );
    expect(val(nowParked)).toBe(val(gauravCookie));
    await http()
      .get('/api/v1/me')
      .set('Authorization', `Bearer ${toHenil.body.accessToken}`)
      .expect(200);

    const back = await swap(`${nowActive}; ${nowParked}`).expect(200);
    expect(back.body.user.id).toBe(gaurav.id);
    expect(val(cookieOf(back.headers['set-cookie'], 'sc_refresh_other'))).toBe(
      val(nowActive),
    );
  });

  it('refuses a third account and ends its new session', async () => {
    const { gauravCookie, parked } = await twoAccounts();
    const third = await t.createUser();
    const res = await signIn(third, `${gauravCookie}; ${parked}`).expect(422);
    expect(res.body.message).toMatch(/2 accounts/);
    expect(cookieOf(res.headers['set-cookie'], 'sc_refresh')).toBe('');
  });

  it('signing in again as the parked person replaces the parked session', async () => {
    const { henil, gaurav, henilCookie, gauravCookie, parked } =
      await twoAccounts();
    const res = await signIn(henil, `${gauravCookie}; ${parked}`).expect(200);
    const nowActive = cookieOf(res.headers['set-cookie'], 'sc_refresh');
    const nowParked = cookieOf(res.headers['set-cookie'], 'sc_refresh_other');
    expect(val(nowParked)).toBe(val(gauravCookie));
    expect(val(nowActive)).not.toBe(val(henilCookie));
    // The old parked Henil session is ended.
    await refresh(henilCookie).expect(401);
    const list = await accounts(`${nowActive}; ${nowParked}`).expect(200);
    expect(list.body.accounts.map((a: { id: string }) => a.id)).toEqual([
      henil.id,
      gaurav.id,
    ]);
  });

  it('signing out the active account keeps the parked one, which can then be continued', async () => {
    const { henil, gauravCookie, parked } = await twoAccounts();
    const out = await http()
      .post('/api/v1/auth/sign-out')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', `${gauravCookie}; ${parked}`)
      .expect(204);
    expect(cleared(out.headers['set-cookie'], 'sc_refresh')).toBe(true);
    expect(cleared(out.headers['set-cookie'], 'sc_refresh_other')).toBe(false);

    const list = await accounts(parked).expect(200);
    expect(list.body.accounts).toEqual([
      expect.objectContaining({ id: henil.id, active: false }),
    ]);
    const cont = await swap(parked).expect(200);
    expect(cont.body.user.id).toBe(henil.id);
    expect(cookieOf(cont.headers['set-cookie'], 'sc_refresh')).not.toBe('');
    expect(cleared(cont.headers['set-cookie'], 'sc_refresh_other')).toBe(true);
    await refresh(gauravCookie).expect(401);
  });

  it('"sign out of all accounts" ends both sessions', async () => {
    const { gauravCookie, parked } = await twoAccounts();
    const out = await http()
      .post('/api/v1/auth/sign-out/all-accounts')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', `${gauravCookie}; ${parked}`)
      .expect(204);
    expect(cleared(out.headers['set-cookie'], 'sc_refresh')).toBe(true);
    expect(cleared(out.headers['set-cookie'], 'sc_refresh_other')).toBe(true);
    await refresh(gauravCookie).expect(401);
    await refresh(parked).expect(401);
  });

  it('switching needs another account, and only from our own site', async () => {
    const u = await t.createUser();
    const cookie = cookieOf(
      (await signIn(u).expect(200)).headers['set-cookie'],
      'sc_refresh',
    );
    await swap(cookie).expect(422);
    await http()
      .get('/api/v1/auth/accounts')
      .set('Origin', 'https://evil.example')
      .set('Cookie', cookie)
      .expect(403);
    await http()
      .post('/api/v1/auth/switch')
      .set('Origin', 'https://evil.example')
      .expect(403);
  });

  it('an ended parked session is dropped from the list and cannot be switched to', async () => {
    const { gaurav, gauravCookie, parked } = await twoAccounts();
    await http()
      .post('/api/v1/auth/sign-out')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', parked.replace('sc_refresh_other=', 'sc_refresh='))
      .expect(204);
    const list = await accounts(`${gauravCookie}; ${parked}`).expect(200);
    expect(list.body.accounts).toEqual([
      expect.objectContaining({ id: gaurav.id, active: true }),
    ]);
    await swap(`${gauravCookie}; ${parked}`).expect(422);
  });

  describe('the Super Admin switch', () => {
    async function admin() {
      const user = await t.createUser({ firstName: 'Ada', lastName: 'Admin' });
      await t.db.query('update users set is_super_admin = true where id = $1', [
        user.id,
      ]);
      return { ...user, token: await t.tokenFor(user.id, true) };
    }
    const setting = (token: string, on: boolean) =>
      http()
        .put('/api/v1/admin/platform-settings')
        .set('Authorization', `Bearer ${token}`)
        .send({ multiAccountEnabled: on });

    it('is off by default: sign-in keeps one account, accounts is empty, switching is refused', async () => {
      await t.db.exec('delete from platform_settings');
      const henil = await t.createUser();
      const gaurav = await t.createUser();
      const first = await signIn(henil).expect(200);
      const henilCookie = cookieOf(first.headers['set-cookie'], 'sc_refresh');
      const second = await signIn(gaurav, henilCookie).expect(200);
      expect(cookieOf(second.headers['set-cookie'], 'sc_refresh_other')).toBe(
        '',
      );
      const gauravCookie = cookieOf(second.headers['set-cookie'], 'sc_refresh');
      const list = await accounts(gauravCookie).expect(200);
      expect(list.body).toEqual({ enabled: false, accounts: [] });
      await swap(gauravCookie).expect(403);
    });

    it('only a Super Admin can read or change it', async () => {
      const user = await t.createUser();
      const token = await t.tokenFor(user.id, true);
      await http()
        .get('/api/v1/admin/platform-settings')
        .set('Authorization', `Bearer ${token}`)
        .expect(403);
      await setting(token, true).expect(403);
    });

    it('turning it on enables switching; turning it off signs the parked account out at once', async () => {
      const ada = await admin();
      await t.db.exec('delete from platform_settings');
      const on = await setting(ada.token, true).expect(200);
      expect(on.body.multiAccountEnabled).toBe(true);
      const { gauravCookie, parked, henilCookie } = await twoAccounts();
      expect(
        (await accounts(`${gauravCookie}; ${parked}`).expect(200)).body
          .accounts,
      ).toHaveLength(2);
      const off = await setting(ada.token, false).expect(200);
      expect(off.body.multiAccountEnabled).toBe(false);
      // The parked account's session is ended; the one in use keeps working.
      await refresh(parked.replace('sc_refresh_other=', 'sc_refresh=')).expect(
        401,
      );
      await refresh(gauravCookie).expect(200);
      expect(henilCookie).not.toBe('');
      const list = await accounts(gauravCookie).expect(200);
      expect(list.body).toEqual({ enabled: false, accounts: [] });
    });

    it('after a switch the new parked account is the one ended when it is turned off', async () => {
      const ada = await admin();
      const { gauravCookie, parked } = await twoAccounts();
      const sw = await swap(`${gauravCookie}; ${parked}`).expect(200);
      const nowActive = cookieOf(sw.headers['set-cookie'], 'sc_refresh');
      const nowParked = cookieOf(sw.headers['set-cookie'], 'sc_refresh_other');
      await setting(ada.token, false).expect(200);
      await refresh(
        nowParked.replace('sc_refresh_other=', 'sc_refresh='),
      ).expect(401);
      await refresh(nowActive).expect(200);
    });
  });
});
