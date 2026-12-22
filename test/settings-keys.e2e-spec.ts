import request from 'supertest';
import { createTestApp, type TestApp } from './support/test-app.js';

/** A chair can save the settings Conference Settings has, and nothing the platform keeps for itself. */
describe('Conference settings: which keys a chair may write', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());
  afterEach(() => t.reset());

  const api = (path: string) => `/api/v1${path}`;
  const http = () => request(t.app.getHttpServer());

  async function setup() {
    const chair = await t.createUser({ firstName: 'Carla', lastName: 'Chair' });
    const auth = { Authorization: `Bearer ${await t.tokenFor(chair.id)}` };
    const created = await http()
      .post(api('/conferences'))
      .set(auth)
      .send({
        acronym: 'ICX 2027',
        title: 'International Conference X 2027',
        startDate: '2027-06-01',
        endDate: '2027-06-03',
      })
      .expect(201);
    const id = created.body.id as string;
    const patch = (settings: Record<string, unknown>) =>
      http()
        .patch(api(`/conferences/${id}/settings`))
        .set(auth)
        .send({ settings });
    const stored = async () =>
      (
        await http()
          .get(api(`/conferences/${id}`))
          .set(auth)
          .expect(200)
      ).body.settings as Record<string, unknown>;
    return { id, auth, patch, stored };
  }

  it('saves every setting Conference Settings has, one key at a time', async () => {
    const { patch, stored } = await setup();
    const all: Record<string, unknown> = {
      submissionPolicy: { accepting: true, idFormat: 'prefixed' },
      reviewPolicy: { abstractFirst: true, shareResults: true },
      reviewLimits: { reviewersPerPaper: 3, maxPapersPerReviewer: 5 },
      reviewTimeline: { days: 21, reminders: [7, 2] },
      screeningReminders: { initialCheck: { on: true, daysBefore: 3 } },
      reviewForm: { sections: [{ id: 's1', title: 'Quality', fields: [] }] },
      reviewInstructions: { text: '<p>Be kind.</p>', mode: 'html' },
      submissionForm: { extras: [{ id: 'q1', label: 'Funding?' }] },
      presentationTypes: ['Oral', 'Poster'],
      tracks: [{ id: 'a', name: 'AI', description: '' }],
    };
    for (const [key, value] of Object.entries(all)) {
      await patch({ [key]: value }).expect(200);
    }
    expect(await stored()).toMatchObject(all);
    // null removes a key
    await patch({ reviewForm: null, tracks: null }).expect(200);
    const after = await stored();
    expect(after).not.toHaveProperty('reviewForm');
    expect(after).not.toHaveProperty('tracks');
    expect(after).toHaveProperty('submissionPolicy');
  });

  it('refuses unknown keys and the keys the platform keeps, and saves nothing from that request', async () => {
    const { patch, stored } = await setup();
    await patch({ reviewTimeline: { days: 10 } }).expect(200);
    for (const bad of [
      'foo',
      'setupTour',
      'analyticsRounds',
      'screening',
      'emailAttachPaper',
    ]) {
      const res = await patch({ [bad]: { a: 1 } }).expect(400);
      expect(res.body.code).toBe('VALIDATION_FAILED');
      expect(res.body.details[0].field).toBe(`settings.${bad}`);
    }
    // one good key together with a bad one: nothing is applied
    await patch({ reviewTimeline: { days: 99 }, foo: 1 }).expect(400);
    expect((await stored()).reviewTimeline).toEqual({ days: 10 });
  });

  it('refuses a value of the wrong shape', async () => {
    const { patch } = await setup();
    await patch({ tracks: { a: 1 } }).expect(400);
    await patch({ reviewForm: ['x'] }).expect(400);
    await patch({ presentationTypes: 'Oral' }).expect(400);
  });

  it('keeps the platform’s own keys, and anything already stored, when another key is saved', async () => {
    const { id, patch, stored } = await setup();
    await t.db.query(
      `update conferences set settings = $2::jsonb where id = $1`,
      [
        id,
        JSON.stringify({
          setupTour: { u: { step: 2 } },
          analyticsRounds: [{ n: 1 }],
          legacyKey: { keep: true },
          screening: { settings: { initialCheck: true } },
        }),
      ],
    );
    await patch({ reviewTimeline: { days: 5 } }).expect(200);
    expect(await stored()).toEqual({
      setupTour: { u: { step: 2 } },
      analyticsRounds: [{ n: 1 }],
      legacyKey: { keep: true },
      screening: { settings: { initialCheck: true } },
      reviewTimeline: { days: 5 },
    });
  });

  it('answers a person who is not a chair with 403 before looking at the keys', async () => {
    const { id } = await setup();
    const other = await t.createUser();
    await http()
      .patch(api(`/conferences/${id}/settings`))
      .set({ Authorization: `Bearer ${await t.tokenFor(other.id)}` })
      .send({ settings: { foo: 1 } })
      .expect((r) => expect([403, 404]).toContain(r.status));
  });
});
