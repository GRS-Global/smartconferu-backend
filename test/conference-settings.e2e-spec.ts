import request from 'supertest';
import {
  createTestApp,
  type TestApp,
  type TestUser,
} from './support/test-app.js';

/** The settings a chair saves in Conference Settings really change what happens. */
describe('Conference settings are applied', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());
  afterEach(() => t.reset());

  const http = () => request(t.app.getHttpServer());
  const api = (path: string) => `/api/v1${path}`;
  type Person = TestUser & { token: string };

  async function person(
    fields: Parameters<TestApp['createUser']>[0] = {},
  ): Promise<Person> {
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
    upload: (path: string) =>
      http()
        .post(api(path))
        .set('Authorization', `Bearer ${token}`)
        .attach('file', Buffer.from('%PDF-1.7\n%%EOF\n'), 'paper.pdf'),
  });

  async function setup() {
    const chair = await person({ firstName: 'Carla', lastName: 'Chair' });
    const admin = await person();
    await t.db.query('update users set is_super_admin = true where id = $1', [
      admin.id,
    ]);
    await t.db.query(
      `insert into user_mfa (user_id, totp_secret, enabled_at) values ($1, 'x', now())`,
      [admin.id],
    );
    admin.token = await t.tokenFor(admin.id, true);
    const created = await as(chair.token)
      .post('/conferences', {
        acronym: 'ICX 2027',
        title: 'International Conference X 2027',
        startDate: '2027-06-01',
        endDate: '2027-06-03',
      })
      .expect(201);
    const conferenceId = created.body.id as string;
    await as(admin.token)
      .post(`/admin/conferences/${conferenceId}/decision`, { approve: true })
      .expect(204);
    await as(chair.token)
      .post(`/conferences/${conferenceId}/cfp/publish`)
      .expect(200);
    await as(admin.token)
      .post(`/admin/conferences/${conferenceId}/cfp/decision`, {
        approve: true,
      })
      .expect(204);
    const settings = (patch: Record<string, unknown>) =>
      as(chair.token)
        .patch(`/conferences/${conferenceId}/settings`, { settings: patch })
        .expect(200);
    let n = 0;
    const submit = (who: Person, title?: string) =>
      as(who.token).post(`/conferences/${conferenceId}/submissions`, {
        title: title ?? `A paper about subject number ${++n}`,
        abstract: 'We study the problem.',
        keywords: ['test'],
        authors: [
          {
            affiliation: 'Test University',
            city: 'Pune',
            country: 'India',
            name: 'Ada Author',
            email: who.email,
            corresponding: true,
          },
        ],
      });
    return { chair, admin, conferenceId, settings, submit };
  }

  describe('submitting', () => {
    it('takes submissions by default and when the portal switch is on', async () => {
      const s = await setup();
      const ada = await person();
      await s.submit(ada).expect(201);
      const form = await http()
        .get(
          api(`/public/conferences/${(await slugOf(s)).slug}/submission-form`),
        )
        .expect(200);
      expect(form.body).toMatchObject({
        closedReason: null,
        typesOn: true,
        abstractFirst: true,
      });
    });

    it('refuses authors when "New submissions allowed" is off, but not a chair adding a paper', async () => {
      const s = await setup();
      await s.settings({ submissionPolicy: { accepting: false } });
      const ada = await person();
      const res = await s.submit(ada).expect(422);
      expect(res.body.message).toContain('paused');
      const form = await http()
        .get(
          api(`/public/conferences/${(await slugOf(s)).slug}/submission-form`),
        )
        .expect(200);
      expect(form.body.closedReason).toContain('paused');
      const onBehalf = await as(s.chair.token)
        .post(`/conferences/${s.conferenceId}/submissions`, {
          title: 'Added by the chair',
          abstract: 'x',
          keywords: ['a'],
          onBehalf: true,
          authors: [
            {
              affiliation: 'Test University',
              country: 'India',
              name: 'Bo Author',
              email: ada.email,
              corresponding: true,
            },
          ],
        })
        .expect((r) => expect(r.status).toBeLessThan(300));
      expect(onBehalf.status).toBe(201);
    });

    it('waits for the opening date', async () => {
      const s = await setup();
      await s.settings({ submissionPolicy: { opensAt: '2999-01-01' } });
      const ada = await person();
      const res = await s.submit(ada).expect(422);
      expect(res.body.message).toContain('Submissions open on 1 Jan 2999');
      await s.settings({ submissionPolicy: { opensAt: '2020-01-01' } });
      await s.submit(ada).expect(201);
    });

    it('stops at the total limit and the per-author limits', async () => {
      const s = await setup();
      const ada = await person();
      const bo = await person();
      await s.settings({ submissionPolicy: { maxSubmissions: 2 } });
      await s.submit(ada).expect(201);
      await s.submit(bo).expect(201);
      const full = await s.submit(await person()).expect(422);
      expect(full.body.message).toContain('submission limit');

      await s.settings({
        submissionPolicy: { maxSubmissions: null, allowMultiple: false },
      });
      const again = await s.submit(ada).expect(422);
      expect(again.body.message).toContain('one paper per author');

      await s.settings({
        submissionPolicy: { allowMultiple: true, maxPerAuthor: 2 },
      });
      await s.submit(ada).expect(201);
      const third = await s.submit(ada).expect(422);
      expect(third.body.message).toContain('at most 2 papers');
    });
  });

  /** The conference's slug (the public form is read by it). */
  async function slugOf(s: { conferenceId: string; chair: Person }) {
    const r = await as(s.chair.token)
      .get(`/conferences/${s.conferenceId}`)
      .expect(200);
    return { slug: r.body.slug as string };
  }

  describe('updating a paper', () => {
    it('lets authors change a paper only while "Allow submission updates" is on', async () => {
      const s = await setup();
      const ada = await person();
      const paper = await s.submit(ada).expect(201);
      const id = paper.body.id as string;
      await as(ada.token).upload(`/submissions/${id}/files`).expect(201);
      await as(ada.token)
        .patch(`/submissions/${id}`, {
          title: 'A better title for it',
          abstract: 'We study the problem.',
          keywords: ['test'],
        })
        .expect(200);

      await s.settings({ submissionPolicy: { allowUpdates: false } });
      const edit = await as(ada.token)
        .patch(`/submissions/${id}`, {
          title: 'Changed again after closing',
          abstract: 'We study the problem.',
          keywords: ['test'],
        })
        .expect(422);
      expect(edit.body.message).toContain('turned off submission updates');
      const file = await as(ada.token)
        .upload(`/submissions/${id}/files`)
        .expect(422);
      expect(file.body.message).toContain('turned off submission updates');
      // The chair is not held by it.
      await as(s.chair.token).upload(`/submissions/${id}/files`).expect(201);
    });

    it('still lets the author answer a Revision, and finish a paper that has no file yet', async () => {
      const s = await setup();
      await s.settings({ submissionPolicy: { allowUpdates: false } });
      const ada = await person();
      const paper = await s.submit(ada).expect(201);
      const id = paper.body.id as string;
      // No file yet: the first upload completes the paper.
      await as(ada.token).upload(`/submissions/${id}/files`).expect(201);
      await t.db.query(
        `update submissions set outcome = 'revise' where id = $1`,
        [id],
      );
      await as(ada.token).upload(`/submissions/${id}/files`).expect(201);
    });

    it('lets authors update only until the submission deadline, even with updates on', async () => {
      const s = await setup();
      const ada = await person();
      const id = (await s.submit(ada).expect(201)).body.id as string;
      await as(ada.token).upload(`/submissions/${id}/files`).expect(201);
      await t.db.query(
        `update conferences set submission_deadline = now() - interval '2 days' where id = $1`,
        [s.conferenceId],
      );
      const late = await as(ada.token)
        .patch(`/submissions/${id}`, {
          title: 'A late change to the title',
          abstract: 'We study the problem.',
          keywords: ['test'],
        })
        .expect(422);
      expect(late.body.message).toContain('submission deadline has passed');
      await as(ada.token).upload(`/submissions/${id}/files`).expect(422);
      // A chair is not held, and an author answering a Revision is not either.
      await as(s.chair.token).upload(`/submissions/${id}/files`).expect(201);
      await t.db.query(
        `update submissions set outcome = 'revise' where id = $1`,
        [id],
      );
      await as(ada.token).upload(`/submissions/${id}/files`).expect(201);
    });

    it('locks an accepted paper unless "Allow edits after acceptance" is on', async () => {
      const s = await setup();
      const ada = await person();
      const id = (await s.submit(ada).expect(201)).body.id as string;
      await as(ada.token).upload(`/submissions/${id}/files`).expect(201);
      await t.db.query(
        `update submissions set outcome = 'accept' where id = $1`,
        [id],
      );
      const locked = await as(ada.token)
        .upload(`/submissions/${id}/files`)
        .expect(422);
      expect(locked.body.message).toContain('accepted');
      await as(ada.token)
        .patch(`/submissions/${id}`, {
          title: 'Fixing a typo in the title',
          abstract: 'We study the problem.',
          keywords: ['test'],
        })
        .expect((r) => expect(r.status).toBeGreaterThanOrEqual(400));

      await s.settings({ submissionPolicy: { editAfterAccept: true } });
      await as(ada.token).upload(`/submissions/${id}/files`).expect(201);
      await as(ada.token)
        .patch(`/submissions/${id}`, {
          title: 'Fixing a typo in the title',
          abstract: 'We study the problem.',
          keywords: ['test'],
        })
        .expect(200);
    });
  });

  describe('reviewing', () => {
    const form = (score: number, skip: string[] = []) => ({
      score,
      confidence: 'high',
      recommendation: 'revise',
      commentsToAuthor: 'Please revise.',
      commentsToChair: 'Needs work.',
      answers: Object.fromEntries(
        Object.entries({
          'f-summary': 'A clear paper.',
          'f-originality': score,
          'f-technical': score,
          'f-clarity': score,
          'f-relevance': score,
          'f-score': score,
          'f-confidence': 'High',
        }).filter(([k]) => !skip.includes(k)),
      ),
      submit: true,
    });

    async function withReviewer(s: Awaited<ReturnType<typeof setup>>) {
      const rae = await person({ firstName: 'Rae', lastName: 'Viewer' });
      const invited = await as(s.chair.token)
        .post(`/conferences/${s.conferenceId}/members`, { email: rae.email })
        .expect(201);
      const memberId = invited.body.member.id as string;
      await as(rae.token).post(`/invitations/${memberId}/accept`).expect(200);
      const ada = await person();
      const paper = async () => {
        const id = (await s.submit(ada).expect(201)).body.id as string;
        await as(ada.token).upload(`/submissions/${id}/files`).expect(201);
        return id;
      };
      const assign = (id: string) =>
        as(s.chair.token).post(`/submissions/${id}/assignments`, {
          memberIds: [memberId],
          dueDate: '2027-04-30',
        });
      return { rae, ada, paper, assign };
    }

    it('holds a reviewer to "Maximum papers per reviewer"', async () => {
      const s = await setup();
      const r = await withReviewer(s);
      await s.settings({
        reviewLimits: { reviewersPerPaper: 2, maxPapersPerReviewer: 1 },
      });
      await r.assign(await r.paper()).expect(200);
      const full = await r.assign(await r.paper()).expect(422);
      expect(full.body.message).toContain('already has 1 paper');
      await s.settings({ reviewLimits: { maxPapersPerReviewer: 2 } });
      await r.assign(await r.paper()).expect(200);
    });

    it('does not ask a reviewer the fields hidden from reviewers', async () => {
      const s = await setup();
      const r = await withReviewer(s);
      const id = await r.paper();
      await r.assign(id).expect(200);
      const mine = (
        (await as(r.rae.token).get('/me/review-assignments').expect(200))
          .body as Array<{ id: string }>
      )[0].id;
      const seen = async (token: string) =>
        (await as(token).get(`/assignments/${mine}/review-form`).expect(200))
          .body.hiddenFields;
      expect(await seen(r.rae.token)).toEqual([]);
      // Without the confidence answer the review cannot be sent ...
      await as(r.rae.token)
        .put(`/assignments/${mine}/review`, form(4, ['f-confidence']))
        .expect(400);
      await s.settings({ reviewPolicy: { hiddenFields: ['f-confidence'] } });
      expect(await seen(r.rae.token)).toEqual(['f-confidence']);
      // ... until that field is hidden from reviewers; a chair still sees the whole form.
      expect(await seen(s.chair.token)).toEqual([]);
      await as(r.rae.token)
        .put(`/assignments/${mine}/review`, form(4, ['f-confidence']))
        .expect(200);
    });

    it('shares the reviewer feedback with the authors only when "Share results to authors" is on', async () => {
      for (const sharing of [true, false]) {
        const s = await setup();
        const r = await withReviewer(s);
        const id = await r.paper();
        await r.assign(id).expect(200);
        const mine = (
          (await as(r.rae.token).get('/me/review-assignments').expect(200))
            .body as Array<{ id: string }>
        )[0].id;
        await as(r.rae.token)
          .put(`/assignments/${mine}/review`, form(3))
          .expect(200);
        await s.settings({ reviewPolicy: { shareResults: sharing } });
        const types = (
          await as(s.chair.token)
            .get(`/conferences/${s.conferenceId}/decision-types`)
            .expect(200)
        ).body as Array<{ id: string; outcome: string }>;
        await as(s.chair.token)
          .post(`/submissions/${id}/decision`, {
            decisionTypeId: types.find((x) => x.outcome === 'revise')!.id,
          })
          .expect(200);
        const reviewId = (
          (
            await as(s.chair.token)
              .get(`/submissions/${id}/reviews`)
              .expect(200)
          ).body.assignments as Array<{ review: { id: string } }>
        )[0].review.id;
        await as(s.chair.token)
          .post(`/submissions/${id}/decision/notify`, {
            shareReviewIds: [reviewId],
          })
          .expect(200);
        const seen = (
          await as(r.ada.token).get(`/submissions/${id}/reviews`).expect(200)
        ).body.authorReviews as unknown[];
        expect(seen).toHaveLength(sharing ? 1 : 0);
        await t.reset();
      }
    });

    it('lets reviewers open unassigned papers only when the conference allows it', async () => {
      const s = await setup();
      const r = await withReviewer(s);
      const id = await r.paper();
      await as(r.rae.token).get(`/submissions/${id}`).expect(404);
      await s.settings({ reviewPolicy: { unassignedAccess: true } });
      const open = await as(r.rae.token).get(`/submissions/${id}`).expect(200);
      expect(open.body.view).toBe('reviewer');
      // Still blind: no author names for someone who was not given the paper.
      expect(open.body.authors ?? []).toHaveLength(0);
    });
  });
});
