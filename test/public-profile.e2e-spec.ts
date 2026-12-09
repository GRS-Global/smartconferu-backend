import request from 'supertest';
import { createTestApp, type TestApp } from './support/test-app.js';

/** GET public/profiles/:slug: a member's profile for signed-out visitors, only when "Public profile" is on, and never the private parts. */
describe('Public profile', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());
  afterEach(() => t.reset());

  const get = (slug: string) =>
    request(t.app.getHttpServer()).get(`/api/v1/public/profiles/${slug}`);

  async function member(
    first: string,
    last: string,
    data: Record<string, unknown>,
  ) {
    const user = await t.createUser({ firstName: first, lastName: last });
    await t.db.query(
      `update profiles set designation = 'Professor', affiliation = 'IIT Bombay', country = 'India' where id = $1`,
      [user.id],
    );
    await t.db.query(
      `insert into profile_details (user_id, data) values ($1, $2::jsonb)
       on conflict (user_id) do update set data = excluded.data`,
      [user.id, JSON.stringify(data)],
    );
    return user;
  }

  const PUBLIC = {
    publicProfileEnabled: true,
    bio: 'I study peer review.',
    linkedinUrl: 'https://linkedin.com/in/asha',
    city: 'Mumbai',
    // Private: never leaves the server.
    phone: '+91 99999 00000',
    addressLine1: '12 Secret Street',
    postCode: '400001',
    emails: { personal: { value: 'asha.private@example.test' } },
    primaryEmail: 'asha.private@example.test',
    timezone: 'India | GMT +05:30',
    notifyFrequency: 'daily',
    timeline: [
      {
        id: 'a',
        type: 'membership',
        title: 'Member',
        org: 'ACM',
        memberNumber: 'ACM-998877',
        verificationReason: 'internal note',
      },
    ],
  };

  it('shows a signed-out visitor the public parts of a profile that is switched on', async () => {
    await member('Asha', 'Rao', PUBLIC);
    const res = await get('asha-rao').expect(200);
    expect(res.body).toMatchObject({
      firstName: 'Asha',
      lastName: 'Rao',
      designation: 'Professor',
      affiliation: 'IIT Bombay',
      country: 'India',
    });
    expect(res.body.details).toMatchObject({
      bio: 'I study peer review.',
      linkedinUrl: 'https://linkedin.com/in/asha',
      city: 'Mumbai',
    });
    expect(res.body.details.timeline).toEqual([
      { id: 'a', type: 'membership', title: 'Member', org: 'ACM' },
    ]);
  });

  it('never returns the email, phone, address, other emails, settings or the user id', async () => {
    await member('Asha', 'Rao', PUBLIC);
    const res = await get('asha-rao').expect(200);
    const text = JSON.stringify(res.body);
    for (const secret of [
      'asha.private@example.test',
      '+91 99999 00000',
      'Secret Street',
      '400001',
      'GMT +05:30',
      'ACM-998877',
      'internal note',
      'publicProfileEnabled',
    ]) {
      expect(text).not.toContain(secret);
    }
    expect(res.body).not.toHaveProperty('id');
    expect(res.body).not.toHaveProperty('email');
  });

  it('answers 404 when the profile is private, switched off, missing or the address is not valid', async () => {
    await member('Asha', 'Rao', { ...PUBLIC, publicProfileEnabled: false });
    await member('Ravi', 'Kumar', { bio: 'no switch at all' });
    await get('asha-rao').expect(404);
    await get('ravi-kumar').expect(404);
    await get('nobody-here').expect(404);
    await get('Asha%20Rao!').expect(404);
  });

  it('reads the profile again as private once the member switches it off', async () => {
    const user = await member('Asha', 'Rao', PUBLIC);
    await get('asha-rao').expect(200);
    await t.db.query(
      `update profile_details set data = data || '{"publicProfileEnabled": false}'::jsonb where user_id = $1`,
      [user.id],
    );
    await get('asha-rao').expect(404);
  });

  it('gives the address to the oldest public profile when two members share a name, and skips private ones', async () => {
    const first = await member('Asha', 'Rao', { ...PUBLIC, bio: 'first' });
    await member('Asha', 'Rao', { ...PUBLIC, bio: 'second' });
    expect((await get('asha-rao').expect(200)).body.details.bio).toBe('first');
    await t.db.query(
      `update profile_details set data = data || '{"publicProfileEnabled": false}'::jsonb where user_id = $1`,
      [first.id],
    );
    expect((await get('asha-rao').expect(200)).body.details.bio).toBe('second');
  });

  it('never shows a Super Admin console account', async () => {
    const admin = await member('Super', 'Admin', PUBLIC);
    await t.db.query('update users set admin_only = true where id = $1', [
      admin.id,
    ]);
    await get('super-admin').expect(404);
  });
});
