import request from 'supertest';
import {
  createTestApp,
  type TestApp,
  type TestUser,
} from './support/test-app.js';

/** The public check of a certificate ID (no sign-in). */
describe('Certificate public check', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());
  afterEach(() => t.reset());

  const http = () => request(t.app.getHttpServer());
  const api = (path: string) => `/api/v1${path}`;

  async function person(): Promise<TestUser & { token: string }> {
    const user = await t.createUser({ firstName: 'Carla', lastName: 'Chair' });
    return { ...user, token: await t.tokenFor(user.id) };
  }

  async function superAdmin() {
    const user = await t.createUser({ firstName: 'Super', lastName: 'Admin' });
    await t.db.query('update users set is_super_admin = true where id = $1', [
      user.id,
    ]);
    await t.db.query(
      `insert into user_mfa (user_id, totp_secret, enabled_at) values ($1, 'x', now())`,
      [user.id],
    );
    return { ...user, token: await t.tokenFor(user.id, true) };
  }

  const post = (token: string, path: string, body: object) =>
    http().post(api(path)).set('Authorization', `Bearer ${token}`).send(body);

  async function issueOne() {
    const chair = await person();
    const admin = await superAdmin();
    const conf = await post(chair.token, '/conferences', {
      acronym: 'ICX 2027',
      title: 'International Conference X 2027',
    }).expect(201);
    const id = conf.body.id as string;
    await post(admin.token, `/admin/conferences/${id}/decision`, {
      approve: true,
    }).expect(204);
    const design = await post(
      chair.token,
      `/conferences/${id}/certificates/designs`,
      { name: 'Plain', typeKey: 'participation', design: {} },
    ).expect(201);
    const dist = await post(
      chair.token,
      `/conferences/${id}/certificates/distributions`,
      {
        designId: design.body.id,
        name: 'All',
        audience: { sourceKey: 'manual', conditions: [] },
        email: { subject: 'Your certificate', body: 'Thanks' },
      },
    ).expect(201);
    await post(
      chair.token,
      `/certificate-distributions/${dist.body.id}/issue`,
      { recipients: [{ name: 'Rae Viewer', email: 'rae@example.test' }] },
    ).expect(201);
    const { rows } = await t.db.query<{ serial: string }>(
      'select serial from issued_certificates',
    );
    return rows[0].serial;
  }

  it('shows a certificate in force and does not count the check', async () => {
    const serial = await issueOne();
    const found = await http()
      .get(api(`/certificates/verify/${serial}`))
      .expect(200);
    expect(found.body).toMatchObject({ revoked: false, name: 'Rae Viewer' });
    await http()
      .get(api(`/certificates/verify/${serial}`))
      .expect(200);
    const count = () =>
      t.db.query<{ verified_count: number }>(
        'select verified_count from issued_certificates where serial = $1',
        [serial],
      );
    // anyone can call this route, so a check must not move any counter
    expect((await count()).rows[0].verified_count).toBe(0);

    await t.db.query(
      'update issued_certificates set revoked_at = now() where serial = $1',
      [serial],
    );
    const gone = await http()
      .get(api(`/certificates/verify/${serial}`))
      .expect(200);
    expect(gone.body.revoked).toBe(true);
    expect((await count()).rows[0].verified_count).toBe(0);
  });

  it('gives every new ID a random part that cannot be guessed from the running number', async () => {
    const serial = await issueOne();
    expect(serial).toMatch(/^[A-Z0-9]+-[A-Z]{2,6}-\d{3}-[A-Z2-9]{6}$/);
    // the running number alone (the old, guessable form) or a wrong random part finds nothing
    const [prefix, type, number] = serial.split('-');
    await http()
      .get(api(`/certificates/verify/${prefix}-${type}-${number}`))
      .expect(404);
    await http()
      .get(api(`/certificates/verify/${prefix}-${type}-${number}-AAAAAA`))
      .expect(404);
    await http()
      .get(api(`/certificates/verify/${serial}`))
      .expect(200);
  });

  it('still opens an ID issued in the old format (running number only)', async () => {
    const serial = await issueOne();
    const old = serial.split('-').slice(0, 3).join('-');
    await t.db.query(
      'update issued_certificates set serial = $1 where serial = $2',
      [old, serial],
    );
    await http()
      .get(api(`/certificates/verify/${old}`))
      .expect(200);
  });

  it('refuses anything that cannot be an ID before it reaches the database', async () => {
    for (const bad of [
      'x',
      'abc',
      'ISBM26-AUT-',
      "ISBM26-AUT-1'%20or%20'1'='1",
      'isbm26-aut-001',
      'A'.repeat(60),
    ]) {
      await http()
        .get(api(`/certificates/verify/${bad}`))
        .expect(404);
    }
    await http().get(api('/certificates/verify/ISBM26-AUT-999')).expect(404);
  });
});
