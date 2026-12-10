import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import request from 'supertest';
import { SseClient } from './support/sse-client.js';
import { createTestApp, type TestApp } from './support/test-app.js';

describe('System update notice (Super Admin)', () => {
  let t: TestApp;
  let base: string;
  const clients: SseClient[] = [];

  beforeAll(async () => {
    t = await createTestApp();
    const server = t.app.getHttpServer() as Server;
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  });
  afterAll(() => t.close());
  afterEach(async () => {
    clients.splice(0).forEach((c) => c.close());
    await t.reset();
  });

  const http = () => request(t.app.getHttpServer());
  const api = (path: string) => `/api/v1${path}`;

  async function admin() {
    const user = await t.createUser({ firstName: 'Ada', lastName: 'Admin' });
    await t.db.query('update users set is_super_admin = true where id = $1', [
      user.id,
    ]);
    return { ...user, token: await t.tokenFor(user.id, true) };
  }

  async function stream(token: string) {
    const ticket = await http()
      .post(api('/me/events/ticket'))
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    const client = new SseClient();
    clients.push(client);
    await client.open(
      `${base}/me/events?ticket=${encodeURIComponent(ticket.body.ticket as string)}`,
    );
    await client.next((e) => e.event === 'ready');
    return client;
  }

  const message =
    "We'll update the system today at 6:00 PM. Please save your work before then.";

  it('shows nothing until an admin turns it on', async () => {
    const res = await http().get(api('/system-notice')).expect(200);
    expect(res.body).toEqual({ notice: null, updating: null });
    const a = await admin();
    const mine = await http()
      .get(api('/admin/system-notice'))
      .set('Authorization', `Bearer ${a.token}`)
      .expect(200);
    expect(mine.body).toEqual({ notice: null, updating: null });
  });

  it('an admin shows it: everyone reads it (signed in or not) and every open screen gets it at once', async () => {
    const a = await admin();
    const someone = await t.createUser();
    const screen = await stream(await t.tokenFor(someone.id));

    const res = await http()
      .put(api('/admin/system-notice'))
      .set('Authorization', `Bearer ${a.token}`)
      .send({ message: `  ${message}  `, tone: 'warning' })
      .expect(200);
    expect(res.body.notice).toMatchObject({
      message,
      tone: 'warning',
      active: true,
      hideAt: null,
      updatedByName: 'Ada Admin',
    });

    const live = await screen.next((e) => e.event === 'system-notice');
    expect(live.data).toMatchObject({ notice: { message, tone: 'warning' } });

    const pub = await http().get(api('/system-notice')).expect(200);
    expect(pub.body.notice).toMatchObject({ message, tone: 'warning' });
    expect(pub.body.notice.updatedAt).toEqual(expect.any(String));

    const { rows } = await t.db.query<{ action: string }>(
      `select action from audit_log where entity_type = 'system_notice'`,
    );
    expect(rows.map((r) => r.action)).toEqual(['system_notice.shown']);
  });

  it('turning it off hides it everywhere; the admin still sees the last message', async () => {
    const a = await admin();
    const auth = { Authorization: `Bearer ${a.token}` };
    await http()
      .put(api('/admin/system-notice'))
      .set(auth)
      .send({ message, tone: 'info' })
      .expect(200);
    const screen = await stream(a.token);

    const res = await http()
      .delete(api('/admin/system-notice'))
      .set(auth)
      .expect(200);
    expect(res.body.notice).toMatchObject({ message, active: false });
    const live = await screen.next((e) => e.event === 'system-notice');
    expect(live.data).toEqual({ notice: null, updating: null });
    expect((await http().get(api('/system-notice'))).body).toEqual({
      notice: null,
      updating: null,
    });
  });

  it('hides by itself once its time has passed', async () => {
    const a = await admin();
    await http()
      .put(api('/admin/system-notice'))
      .set('Authorization', `Bearer ${a.token}`)
      .send({
        message,
        tone: 'warning',
        hideAt: new Date(Date.now() + 3_600_000).toISOString(),
      })
      .expect(200);
    expect((await http().get(api('/system-notice'))).body.notice).not.toBe(
      null,
    );
    await t.db.query(
      `update system_notice set hide_at = now() - interval '1 minute'`,
    );
    expect((await http().get(api('/system-notice'))).body).toEqual({
      notice: null,
      updating: null,
    });
  });

  it('refuses a past hide time, an empty message, and anyone who is not a super admin', async () => {
    const a = await admin();
    const auth = { Authorization: `Bearer ${a.token}` };
    await http()
      .put(api('/admin/system-notice'))
      .set(auth)
      .send({
        message,
        tone: 'warning',
        hideAt: new Date(Date.now() - 60_000).toISOString(),
      })
      .expect(400);
    await http()
      .put(api('/admin/system-notice'))
      .set(auth)
      .send({ message: '   ', tone: 'warning' })
      .expect(400);
    await http()
      .put(api('/admin/system-notice'))
      .set(auth)
      .send({ message, tone: 'loud' })
      .expect(400);

    const user = await t.createUser();
    await http()
      .put(api('/admin/system-notice'))
      .set('Authorization', `Bearer ${await t.tokenFor(user.id, true)}`)
      .send({ message, tone: 'warning' })
      .expect(403);
  });

  it('shows the urgent (red) tone', async () => {
    const a = await admin();
    await http()
      .put(api('/admin/system-notice'))
      .set('Authorization', `Bearer ${a.token}`)
      .send({ message, tone: 'urgent' })
      .expect(200);
    expect((await http().get(api('/system-notice'))).body.notice).toMatchObject(
      { tone: 'urgent' },
    );
  });

  it('the "System is updating" screen: on for everyone at once, kept by screens opened later, then off', async () => {
    const a = await admin();
    const auth = { Authorization: `Bearer ${a.token}` };
    const someone = await t.createUser();
    const screen = await stream(await t.tokenFor(someone.id));

    const on = await http()
      .put(api('/admin/system-notice/updating-screen'))
      .set(auth)
      .send({ minutes: 30 })
      .expect(200);
    expect(on.body.notice).toBe(null); // no message was written: the notice stays off
    const { since, until } = on.body.updating as {
      since: string;
      until: string;
    };
    expect(new Date(until).getTime() - new Date(since).getTime()).toBe(
      30 * 60_000,
    );
    const live = await screen.next(
      (e) =>
        e.event === 'system-notice' &&
        Boolean((e.data as { updating?: unknown } | null)?.updating),
    );
    expect(live.data).toMatchObject({ notice: null, updating: { since } });

    // A screen opened later, signed in or not.
    expect((await http().get(api('/system-notice'))).body.updating).toEqual({
      since,
      until,
    });

    // On again (a longer time): the same update, so the start stays.
    const again = await http()
      .put(api('/admin/system-notice/updating-screen'))
      .set(auth)
      .send({ minutes: 60 })
      .expect(200);
    expect(again.body.updating.since).toBe(since);

    // The notice and the screen are separate switches.
    await http()
      .put(api('/admin/system-notice'))
      .set(auth)
      .send({ message, tone: 'info' })
      .expect(200);
    const both = (await http().get(api('/system-notice'))).body;
    expect(both.notice).toMatchObject({ message });
    expect(both.updating.since).toBe(since);

    const off = await http()
      .delete(api('/admin/system-notice/updating-screen'))
      .set(auth)
      .expect(200);
    expect(off.body.updating).toBe(null);
    expect(off.body.notice).toMatchObject({ message, active: true });
    expect((await http().get(api('/system-notice'))).body.updating).toBe(null);

    const { rows } = await t.db.query<{ action: string }>(
      `select action from audit_log where entity_type = 'system_notice'`,
    );
    expect(rows.map((r) => r.action).sort()).toEqual(
      [
        'system_notice.shown',
        'system_notice.updating_off',
        'system_notice.updating_on',
        'system_notice.updating_on',
      ].sort(),
    );
  });

  it('the updating screen turns off by itself when its time runs out; odd times and non-admins are refused', async () => {
    const a = await admin();
    const auth = { Authorization: `Bearer ${a.token}` };
    await http()
      .put(api('/admin/system-notice/updating-screen'))
      .set(auth)
      .send({ minutes: 15 })
      .expect(200);
    await t.db.query(
      `update system_notice set updating_until = now() - interval '1 second'`,
    );
    expect((await http().get(api('/system-notice'))).body).toEqual({
      notice: null,
      updating: null,
    });

    await http()
      .put(api('/admin/system-notice/updating-screen'))
      .set(auth)
      .send({ minutes: 5 })
      .expect(400);
    const user = await t.createUser();
    const token = await t.tokenFor(user.id, true);
    await http()
      .put(api('/admin/system-notice/updating-screen'))
      .set('Authorization', `Bearer ${token}`)
      .send({ minutes: 30 })
      .expect(403);
    await http()
      .delete(api('/admin/system-notice/updating-screen'))
      .set('Authorization', `Bearer ${token}`)
      .expect(403);
  });
});
