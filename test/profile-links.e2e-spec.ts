import request from 'supertest';
import { createTestApp, type TestApp } from './support/test-app.js';

/** Web addresses in the profile (web page, profile links): only http(s) is stored or shown, a script address never. */
describe('Profile web addresses', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());
  afterEach(() => t.reset());

  const http = () => request(t.app.getHttpServer());

  async function signedIn() {
    const user = await t.createUser({ email: 'ada@example.org' });
    const res = await http()
      .post('/api/v1/auth/sign-in')
      .send({ email: user.email, password: user.password })
      .expect(200);
    return { user, bearer: `Bearer ${res.body.accessToken}` };
  }

  const save = (bearer: string, details: Record<string, unknown>) =>
    http().patch('/api/v1/me').set('Authorization', bearer).send({ details });

  it('refuses a javascript: / data: address and saves nothing of that request', async () => {
    const { bearer } = await signedIn();
    for (const bad of [
      'javascript:alert(1)',
      'JaVaScRiPt:alert(1)',
      'data:text/html,<script>1</script>',
      'ftp://example.org/x',
      'https://exa mple.org',
    ]) {
      const res = await save(bearer, {
        city: 'Pune',
        webPage: bad,
      }).expect(400);
      expect(res.body.details[0].field).toBe('details.webPage');
    }
    const res = await save(bearer, {
      city: 'Pune',
      githubUrl: 'javascript:alert(1)',
    }).expect(400);
    expect(res.body.details[0].field).toBe('details.githubUrl');
    const me = await http().get('/api/v1/me').set('Authorization', bearer);
    expect(me.body.details.city).toBeUndefined();
  });

  it('keeps http(s) addresses, adds https:// to a bare one, and lets a field be emptied', async () => {
    const { bearer } = await signedIn();
    const res = await save(bearer, {
      webPage: 'example.org/me',
      linkedinUrl: 'https://linkedin.com/in/ada',
      githubUrl: 'http://github.com/ada',
      dblpUrl: '',
      googleScholarUrl: null,
    }).expect(200);
    expect(res.body.details).toMatchObject({
      webPage: 'https://example.org/me',
      linkedinUrl: 'https://linkedin.com/in/ada',
      githubUrl: 'http://github.com/ada',
      dblpUrl: '',
    });
  });

  it('refuses a script address at sign-up', async () => {
    const res = await http()
      .post('/api/v1/auth/register')
      .send({
        email: 'new@example.org',
        password: 'Str0ng-pass-phrase!',
        firstName: 'New',
        lastName: 'Person',
        termsVersion: '1',
        details: { webPage: 'javascript:alert(1)' },
      });
    expect(res.status).toBe(400);
  });

  it('leaves an old unsafe value out of the public profile', async () => {
    const user = await t.createUser({ firstName: 'Old', lastName: 'Data' });
    await t.db.query(
      `insert into profile_details (user_id, data) values ($1, $2::jsonb)
       on conflict (user_id) do update set data = excluded.data`,
      [
        user.id,
        JSON.stringify({
          publicProfileEnabled: true,
          webPage: 'javascript:alert(1)',
          githubUrl: 'github.com/old',
          linkedinUrl: 'https://linkedin.com/in/old',
        }),
      ],
    );
    const res = await http()
      .get('/api/v1/public/profiles/old-data')
      .expect(200);
    expect(res.body.details.webPage).toBeUndefined();
    expect(res.body.details.githubUrl).toBe('https://github.com/old');
    expect(res.body.details.linkedinUrl).toBe('https://linkedin.com/in/old');
  });
});
