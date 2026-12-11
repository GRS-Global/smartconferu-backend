import request from 'supertest';
import { FakeAi } from './support/fake-ai.js';
import { createTestApp, type TestApp } from './support/test-app.js';

/** Waiting institutions typed many ways: grouping, the AI lookup, and approving them as one. */
describe('Institution requests: spellings, AI lookup, synonyms', () => {
  let t: TestApp;
  const fake = new FakeAi();

  beforeAll(async () => {
    const url = await fake.start();
    t = await createTestApp({
      ANTHROPIC_API_KEY: 'test-key',
      ANTHROPIC_BASE_URL: url,
    });
  });
  afterAll(async () => {
    await t.close();
    await fake.stop();
  });
  afterEach(async () => {
    await t.db.query('delete from profile_requests');
    await t.db.query('delete from institution_lookups');
    await t.db.query('delete from institutions');
    await t.reset();
    fake.calls.length = 0;
    fake.message = () => undefined;
  });

  const http = () => request(t.app.getHttpServer());
  const api = (p: string) => `/api/v1${p}`;

  async function admin() {
    const user = await t.createUser({ firstName: 'Root' });
    await t.db.query('update users set is_super_admin = true where id = $1', [
      user.id,
    ]);
    await t.db.query(
      `insert into user_mfa (user_id, totp_secret, enabled_at) values ($1, 'x', now())`,
      [user.id],
    );
    return { ...user, token: await t.tokenFor(user.id, true) };
  }

  /** A member whose profile names `institution` as a new, pending one. */
  async function typed(email: string, institution: string) {
    const user = await t.createUser({ email, firstName: 'Mia' });
    const token = await t.tokenFor(user.id);
    await http()
      .patch(api('/me'))
      .set('Authorization', `Bearer ${token}`)
      .send({
        affiliation: institution,
        details: {
          affiliations: [
            {
              id: 'aff-1',
              institution,
              institutionId: null,
              pending: true,
              primary: true,
            },
          ],
          affiliationPending: true,
          affiliationInstitutionId: null,
        },
      })
      .expect(200);
    return { ...user, token };
  }

  const queue = async (token: string) =>
    (
      await http()
        .get(api('/admin/profile-requests?kind=institution'))
        .set('Authorization', `Bearer ${token}`)
        .expect(200)
    ).body as {
      id: string;
      name: string;
      cluster: string;
      onList: { id: string; name: string } | null;
      lookup: { name: string } | null;
    }[];

  const gtuAnswer = (body: Record<string, unknown>) => {
    const tools = body.tools as { type?: string; name: string }[];
    expect(tools.map((x) => x.type ?? x.name)).toEqual([
      'web_search_20260209',
      'record_institution',
    ]);
    return {
      stop_reason: 'tool_use',
      usage: {
        input_tokens: 20000,
        output_tokens: 600,
        server_tool_use: { web_search_requests: 2 },
      },
      content: [
        {
          type: 'server_tool_use',
          id: 'srv_1',
          name: 'web_search',
          input: { query: 'GTU Gujarat university' },
        },
        {
          type: 'web_search_tool_result',
          tool_use_id: 'srv_1',
          content: [
            {
              type: 'web_search_result',
              url: 'https://en.wikipedia.org/wiki/Gujarat_Technological_University',
              title: 'Gujarat Technological University - Wikipedia',
              encrypted_content: 'x',
            },
            {
              type: 'web_search_result',
              url: 'https://www.gtu.ac.in/about',
              title: 'About GTU',
              encrypted_content: 'x',
            },
          ],
        },
        {
          type: 'tool_use',
          id: 'tu_1',
          name: 'record_institution',
          input: {
            found: true,
            name: 'Gujarat Technological University',
            city: 'Ahmedabad',
            state: 'Gujarat',
            country: 'India',
            website: 'www.gtu.ac.in',
            aliases: ['GTU', 'Gujarat Technological University'],
            typedMatches: ['GTU', 'G.T.U', 'GTU Ahmedabad', 'Somewhere else'],
            confidence: 'high',
            note: 'All three names are the same state university.',
          },
        },
      ],
    };
  };

  it('groups spellings of one place and names a listed entry that looks the same', async () => {
    await t.db.query('delete from institutions'); // not the shipped list
    const root = await admin();
    await typed('a@example.org', 'GTU');
    await typed('b@example.org', 'Gujarat Technological University, Gujarat');
    await typed('c@example.org', 'GTU Ahmedabad');
    await typed('d@example.org', 'Nirma University');
    await typed('e@example.org', 'NFIT');
    await http()
      .post(api('/admin/master-data/institutions'))
      .set('Authorization', `Bearer ${root.token}`)
      .send({
        name: 'Northfield Institute of Technology',
        aliases: ['NFIT'],
      })
      .expect(201);

    const rows = await queue(root.token);
    const by = (n: string) => rows.find((r) => r.name === n)!;
    expect(by('Gujarat Technological University, Gujarat').cluster).toBe(
      by('GTU').cluster,
    );
    expect(by('GTU Ahmedabad').cluster).toBe(by('GTU').cluster);
    expect(by('Nirma University').cluster).not.toBe(by('GTU').cluster);
    expect(by('NFIT').onList?.name).toBe('Northfield Institute of Technology');
    expect(by('GTU').onList).toBeNull();
  });

  it('looks the names up with AI once, keeps the answer, and records the cost', async () => {
    const root = await admin();
    await typed('a@example.org', 'GTU');
    await typed('b@example.org', 'G.T.U');
    await typed('c@example.org', 'GTU Ahmedabad');
    const rows = await queue(root.token);
    const gtu = rows.find((r) => r.name === 'GTU')!;
    const others = rows.filter((r) => r.id !== gtu.id).map((r) => r.id);
    fake.message = gtuAnswer;

    const res = await http()
      .post(api(`/admin/profile-requests/${gtu.id}/lookup`))
      .set('Authorization', `Bearer ${root.token}`)
      .send({ alsoIds: others })
      .expect(200);
    expect(res.body).toMatchObject({
      found: true,
      name: 'Gujarat Technological University',
      city: 'Ahmedabad',
      country: 'India',
      website: 'https://www.gtu.ac.in',
      aliases: ['GTU'],
      // "G.T.U" is the same request as "GTU"; a name not asked about is dropped.
      typedMatches: ['GTU', 'GTU Ahmedabad'],
      confidence: 'high',
    });
    // The official site comes first among the sources.
    expect(res.body.sources[0].url).toBe('https://www.gtu.ac.in/about');
    const asked = JSON.stringify(fake.calls[0].body.messages);
    expect(asked).toContain('GTU Ahmedabad');

    // Asking again (or opening the list) uses the saved answer: no second call.
    await http()
      .post(api(`/admin/profile-requests/${gtu.id}/lookup`))
      .set('Authorization', `Bearer ${root.token}`)
      .send({})
      .expect(200);
    expect(fake.calls).toHaveLength(1);
    const again = await queue(root.token);
    expect(again.find((r) => r.id === gtu.id)?.lookup?.name).toBe(
      'Gujarat Technological University',
    );

    // 20,000 in × $4 + 600 out × $20 per million, plus 2 searches × $0.01
    const usage = await t.db.query<{ feature: string; cost_usd: string }>(
      `select feature, cost_usd from ai_usage where feature = 'institution_lookup'`,
    );
    expect(Number(usage.rows[0].cost_usd)).toBeCloseTo(0.08 + 0.012 + 0.02, 6);

    // "Look up again" asks afresh.
    await http()
      .post(api(`/admin/profile-requests/${gtu.id}/lookup`))
      .set('Authorization', `Bearer ${root.token}`)
      .send({ refresh: true })
      .expect(200);
    expect(fake.calls).toHaveLength(2);
  });

  it('approves several spellings as one institution, keeping each as a name people can search', async () => {
    const root = await admin();
    const a = await typed('a@example.org', 'GTU');
    await typed('b@example.org', 'G.T.U');
    const c = await typed('c@example.org', 'GTU Ahmedabad');
    const rows = await queue(root.token);
    const gtu = rows.find((r) => r.name === 'GTU')!;

    await http()
      .post(api(`/admin/profile-requests/${gtu.id}/approve`))
      .set('Authorization', `Bearer ${root.token}`)
      .send({
        alsoIds: rows.filter((r) => r.id !== gtu.id).map((r) => r.id),
        name: 'Gujarat Technological University',
        city: 'Ahmedabad',
        country: 'India',
        website: 'https://www.gtu.ac.in',
        aliases: ['GTU', 'Gujarat Tech University'],
      })
      .expect(204);
    expect(await queue(root.token)).toHaveLength(0);

    const listed = await t.db.query<{
      name: string;
      aliases: string[];
      city: string;
      website: string;
    }>(`select name, aliases, city, website from institutions`);
    expect(listed.rows).toHaveLength(1);
    expect(listed.rows[0]).toMatchObject({
      name: 'Gujarat Technological University',
      city: 'Ahmedabad',
      website: 'https://www.gtu.ac.in',
    });
    expect(listed.rows[0].aliases.sort()).toEqual(
      ['GTU', 'GTU Ahmedabad', 'Gujarat Tech University'].sort(),
    );

    // Everyone who typed any of the spellings now has the listed one.
    for (const who of [a, c]) {
      const me = await http()
        .get(api('/me'))
        .set('Authorization', `Bearer ${who.token}`)
        .expect(200);
      expect(JSON.stringify(me.body)).toContain(
        'Gujarat Technological University',
      );
      expect(me.body.details.affiliations[0].pending).toBe(false);
    }

    // A later member searching any spelling finds it.
    const search = await http()
      .get(api('/master-data/institutions?search=gtu%20ahmed'))
      .set('Authorization', `Bearer ${a.token}`)
      .expect(200);
    expect(search.body.map((i: { name: string }) => i.name)).toEqual([
      'Gujarat Technological University',
    ]);
  });

  it('"Same as one on the list" adds the spellings to it and fills only its empty fields', async () => {
    const root = await admin();
    const made = await http()
      .post(api('/admin/master-data/institutions'))
      .set('Authorization', `Bearer ${root.token}`)
      .send({
        name: 'Gujarat Technological University',
        country: 'India',
        aliases: ['GTU'],
      })
      .expect(201);
    await typed('a@example.org', 'GTU Gujarat');
    await typed('b@example.org', 'Gujarat Technological University, Gujarat');
    const rows = await queue(root.token);
    expect(rows.every((r) => r.onList?.id === made.body.id)).toBe(true);

    await http()
      .post(api(`/admin/profile-requests/${rows[0].id}/approve`))
      .set('Authorization', `Bearer ${root.token}`)
      .send({
        intoId: made.body.id,
        alsoIds: [rows[1].id],
        country: 'Indien',
        city: 'Ahmedabad',
      })
      .expect(204);
    const row = await t.db.query<{
      aliases: string[];
      country: string;
      city: string;
    }>(`select aliases, country, city from institutions`);
    expect(row.rows[0].country).toBe('India');
    expect(row.rows[0].city).toBe('Ahmedabad');
    expect(row.rows[0].aliases.sort()).toEqual(
      [
        'GTU',
        'GTU Gujarat',
        'Gujarat Technological University, Gujarat',
      ].sort(),
    );
  });

  it('rejects ticked spellings together, telling each member what they typed', async () => {
    const root = await admin();
    const a = await typed('a@example.org', 'Fake Uni');
    await typed('b@example.org', 'FAKE UNI Online');
    const rows = await queue(root.token);
    await http()
      .post(api(`/admin/profile-requests/${rows[0].id}/reject`))
      .set('Authorization', `Bearer ${root.token}`)
      .send({ reason: 'Not a real institution.', alsoIds: [rows[1].id] })
      .expect(204);
    expect(await queue(root.token)).toHaveLength(0);
    const bell = await http()
      .get(api('/me/notifications'))
      .set('Authorization', `Bearer ${a.token}`)
      .expect(200);
    expect(JSON.stringify(bell.body)).toContain('“Fake Uni” was not accepted');
  });

  it('"Suggest with AI" on an institution of the list finds its other names, once', async () => {
    const root = await admin();
    fake.message = gtuAnswer;
    const ask = (body: object) =>
      http()
        .post(api('/admin/master-data/institutions/suggest'))
        .set('Authorization', `Bearer ${root.token}`)
        .send(body)
        .expect(200);

    const res = await ask({ name: 'Gujarat Technological University' });
    expect(res.body).toMatchObject({
      found: true,
      name: 'Gujarat Technological University',
      aliases: ['GTU'],
      city: 'Ahmedabad',
    });
    expect(JSON.stringify(fake.calls[0].body.messages)).toContain(
      'Gujarat Technological University',
    );
    // Same name again (any spacing or case): the saved answer, no new search.
    await ask({ name: '  gujarat technological university ' });
    expect(fake.calls).toHaveLength(1);
    await ask({ name: 'Gujarat Technological University', refresh: true });
    expect(fake.calls).toHaveLength(2);

    // Members can't use it.
    const mia = await typed('mia@example.org', 'GTU');
    await http()
      .post(api('/admin/master-data/institutions/suggest'))
      .set('Authorization', `Bearer ${mia.token}`)
      .send({ name: 'GTU' })
      .expect(403);
  });
});
