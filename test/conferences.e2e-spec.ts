import { TEMPLATE_FIELDS } from '../src/core/email/template-fields.js';
import request from 'supertest';
import { CfpsService } from '../src/modules/conferences/cfps.service.js';
import {
  createTestApp,
  type TestApp,
  type TestUser,
} from './support/test-app.js';

describe('Conferences, CFP and team', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());
  afterEach(() => t.reset());

  const http = () => request(t.app.getHttpServer());
  const api = (path: string) => `/api/v1${path}`;

  /** A user and a ready access token. */
  async function person(
    fields: Parameters<TestApp['createUser']>[0] = {},
  ): Promise<TestUser & { token: string }> {
    const user = await t.createUser(fields);
    return { ...user, token: await t.tokenFor(user.id) };
  }

  /** A super admin with two-step verification on, signed in with it. */
  async function superAdmin(): Promise<TestUser & { token: string }> {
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

  const as = (token: string) => ({
    get: (path: string) =>
      http().get(api(path)).set('Authorization', `Bearer ${token}`),
    post: (path: string, body?: object) =>
      http()
        .post(api(path))
        .set('Authorization', `Bearer ${token}`)
        .send(body ?? {}),
    patch: (path: string, body: object) =>
      http()
        .patch(api(path))
        .set('Authorization', `Bearer ${token}`)
        .send(body),
    put: (path: string, body: object) =>
      http().put(api(path)).set('Authorization', `Bearer ${token}`).send(body),
    delete: (path: string) =>
      http().delete(api(path)).set('Authorization', `Bearer ${token}`),
  });

  const request_ = {
    acronym: 'ISBM 2027',
    title: 'Information Systems for Business Management 2027',
    mode: 'hybrid',
    city: 'London',
    country: 'United Kingdom',
    startDate: '2027-03-15',
    endDate: '2027-03-17',
    details: { topics: ['information systems'] },
  };

  /** A conference requested by `chair` and approved by a super admin. */
  async function liveConference(
    chair: { token: string },
    acronym = request_.acronym,
  ) {
    const created = await as(chair.token)
      .post('/conferences', { ...request_, acronym })
      .expect(201);
    const admin = await superAdmin();
    await as(admin.token)
      .post(`/admin/conferences/${created.body.id}/decision`, { approve: true })
      .expect(204);
    return created.body.id as string;
  }

  const notificationsOf = async (userId: string) =>
    (
      await t.db.query<{ kind: string; title: string }>(
        'select kind, title from notifications where user_id = $1 order by created_at',
        [userId],
      )
    ).rows;

  describe('past dates', () => {
    const past = {
      acronym: 'OLD 2024',
      title: 'A Conference That Already Took Place 2024',
      startDate: '2024-03-15',
      endDate: '2024-03-17',
    };

    it('refuses a new conference for days that are over', async () => {
      const chair = await person();
      const res = await as(chair.token).post('/conferences', past).expect(400);
      expect(res.body.message).toBe('The conference dates are in the past.');
    });
  });

  describe('requesting and approving a conference', () => {
    it('creates a request with its chair, decision labels and an empty CFP', async () => {
      const chair = await person();
      const admin = await superAdmin();
      const res = await as(chair.token)
        .post('/conferences', request_)
        .expect(201);
      expect(res.body).toMatchObject({
        slug: 'isbm2027',
        acronym: 'ISBM 2027',
        status: 'pending_approval',
        cfpStatus: 'draft',
        myRoles: ['chair'],
        details: { topics: ['information systems'] },
        createdBy: chair.id,
      });

      const { rows: labels } = await t.db.query(
        'select outcome from decision_types where conference_id = $1 order by position',
        [res.body.id],
      );
      expect(labels).toHaveLength(8);
      expect(await notificationsOf(admin.id)).toEqual([
        { kind: 'conference_request', title: 'New conference request' },
      ]);

      const mine = await as(chair.token).get('/conferences').expect(200);
      expect(mine.body.conferences).toEqual([]);
      expect(mine.body.requests.map((c: { id: string }) => c.id)).toEqual([
        res.body.id,
      ]);
    });

    it("refuses an acronym another waiting, live or archived conference already has, but not a declined or deleted one's", async () => {
      const chair = await person();
      const admin = await superAdmin();
      const first = await as(chair.token)
        .post('/conferences', request_)
        .expect(201);
      // Waiting for approval: already taken, however it is typed.
      for (const acronym of ['ISBM 2027', 'isbm2027', 'ISBM-2027']) {
        const refused = await as(chair.token)
          .post('/conferences', { ...request_, acronym })
          .expect(409);
        expect(refused.body.message).toMatch(/already exists/);
      }
      // Another year of the same series is a different acronym.
      const next = await as(chair.token)
        .post('/conferences', { ...request_, acronym: 'ISBM 2028' })
        .expect(201);
      expect(next.body.slug).toBe('isbm2028');
      // Live: still taken.
      await as(admin.token)
        .post(`/admin/conferences/${first.body.id}/decision`, { approve: true })
        .expect(204);
      await as(chair.token).post('/conferences', request_).expect(409);
      // Declined: free again.
      await as(admin.token)
        .post(`/admin/conferences/${next.body.id}/decision`, { approve: false })
        .expect(204);
      await as(chair.token)
        .post('/conferences', { ...request_, acronym: 'ISBM 2028' })
        .expect(201);
    });

    it('validates the request', async () => {
      const chair = await person();
      const res = await as(chair.token)
        .post('/conferences', {
          ...request_,
          mode: 'on the moon',
          endDate: '2027-03-01',
        })
        .expect(400);
      expect(res.body.code).toBe('VALIDATION_FAILED');
      await as(chair.token)
        .post('/conferences', { ...request_, endDate: '2027-03-01' })
        .expect(400);
    });

    it('accepts only a http(s) address as the conference website', async () => {
      const chair = await person();
      for (const webPage of [
        'javascript:alert(1)',
        'ftp://example.org',
        'example.org',
        'not a url',
        'data:text/html,<script>alert(1)</script>',
      ]) {
        const res = await as(chair.token)
          .post('/conferences', { ...request_, webPage })
          .expect(400);
        expect(res.body.code).toBe('VALIDATION_FAILED');
      }
      const ok = await as(chair.token)
        .post('/conferences', {
          ...request_,
          acronym: 'WEB 2027',
          webPage: 'https://example.org/x',
        })
        .expect(201);
      expect(ok.body.webPage).toBe('https://example.org/x');
      const blank = await as(chair.token)
        .post('/conferences', {
          ...request_,
          acronym: 'WEB 2028',
          webPage: '   ',
        })
        .expect(201);
      expect(blank.body.webPage).toBeNull();
    });

    it('approval makes it live, copies the email templates and tells the chair', async () => {
      const chair = await person();
      await t.db.query(
        `insert into email_templates (key, label, subject, body) values ('welcome', 'Welcome', 'Hi', 'Hello')
         on conflict (key) do nothing`,
      );
      const id = await liveConference(chair);

      const res = await as(chair.token).get(`/conferences/${id}`).expect(200);
      expect(res.body.status).toBe('active');
      const { rows } = await t.db.query<{ key: string }>(
        'select key from conference_email_templates where conference_id = $1',
        [id],
      );
      expect(rows.map((r) => r.key)).toContain('welcome');
      expect(await notificationsOf(chair.id)).toContainEqual({
        kind: 'conference_decision',
        title: 'Conference approved',
      });

      const mine = await as(chair.token).get('/conferences').expect(200);
      expect(mine.body.conferences.map((c: { id: string }) => c.id)).toEqual([
        id,
      ]);
    });

    it('a decided request cannot be decided again', async () => {
      const chair = await person();
      const id = await liveConference(chair);
      const admin = await superAdmin();
      const res = await as(admin.token)
        .post(`/admin/conferences/${id}/decision`, { approve: false })
        .expect(422);
      expect(res.body.code).toBe('BUSINESS_RULE');
    });

    it('only a super admin in a verified session decides', async () => {
      const chair = await person();
      const created = await as(chair.token)
        .post('/conferences', request_)
        .expect(201);
      await as(chair.token)
        .post(`/admin/conferences/${created.body.id}/decision`, {
          approve: true,
        })
        .expect(403);

      const admin = await superAdmin();
      const withoutMfa = await t.tokenFor(admin.id, false);
      const res = await as(withoutMfa).get('/admin/conferences').expect(403);
      expect(res.body.code).toBe('AUTH_MFA_REQUIRED');

      const list = await as(admin.token).get('/admin/conferences').expect(200);
      expect(list.body[0].requester).toMatchObject({ id: chair.id });
    });
  });

  describe('who sees and changes a conference', () => {
    it('hides it from outsiders (404, not 403)', async () => {
      const chair = await person();
      const outsider = await person();
      const id = await liveConference(chair);
      const res = await as(outsider.token)
        .get(`/conferences/${id}`)
        .expect(404);
      expect(res.body.code).toBe('NOT_FOUND');
      await as(outsider.token)
        .patch(`/conferences/${id}`, { title: 'Hijacked title' })
        .expect(404);
    });

    it('lets chairs edit details and merges `details`', async () => {
      const chair = await person();
      const id = await liveConference(chair);
      const res = await as(chair.token)
        .patch(`/conferences/${id}`, {
          title: 'A better title',
          submissionDeadline: '2027-01-31T23:59:59Z',
          details: { organizer: 'GR Conferences' },
        })
        .expect(200);
      expect(res.body).toMatchObject({
        title: 'A better title',
        submissionDeadline: '2027-01-31T23:59:59.000Z',
        details: {
          topics: ['information systems'],
          organizer: 'GR Conferences',
        },
      });
    });

    it('shows settings to chairs only and keeps each chair’s setup progress', async () => {
      const chair = await person();
      const id = await liveConference(chair);
      await as(chair.token)
        .patch(`/conferences/${id}/settings`, {
          settings: { reviewTimeline: { days: 21 } },
        })
        .expect(200);
      await as(chair.token)
        .put(`/conferences/${id}/setup-progress`, { progress: { step: 3 } })
        .expect(204);
      const res = await as(chair.token).get(`/conferences/${id}`).expect(200);
      expect(res.body.settings).toEqual({
        reviewTimeline: { days: 21 },
        setupTour: { [chair.id]: { step: 3 } },
      });

      // A reviewer sees the conference but not its settings, and can't change them.
      const reviewer = await person();
      await t.db.query(
        `insert into conference_members (conference_id, user_id, role, status) values ($1, $2, 'reviewer', 'active')`,
        [id, reviewer.id],
      );
      const seen = await as(reviewer.token)
        .get(`/conferences/${id}`)
        .expect(200);
      expect(seen.body.settings).toBeNull();
      expect(seen.body.myRoles).toEqual(['reviewer']);
      await as(reviewer.token)
        .patch(`/conferences/${id}/settings`, { settings: { x: 1 } })
        .expect(403);
    });
  });

  describe('paper id format', () => {
    it('tells every role how the chair writes paper ids (numeric by default)', async () => {
      const chair = await person();
      const id = await liveConference(chair);
      const reviewer = await person();
      await t.db.query(
        `insert into conference_members (conference_id, user_id, role, status) values ($1, $2, 'reviewer', 'active')`,
        [id, reviewer.id],
      );
      const before = await as(reviewer.token)
        .get(`/conferences/${id}`)
        .expect(200);
      expect(before.body.paperIdFormat).toBe('numeric');
      expect(before.body.settings).toBeNull();
      await as(chair.token)
        .patch(`/conferences/${id}/settings`, {
          settings: { submissionPolicy: { idFormat: 'prefixed' } },
        })
        .expect(200);
      const after = await as(reviewer.token)
        .get(`/conferences/${id}`)
        .expect(200);
      expect(after.body.paperIdFormat).toBe('prefixed');
      expect(after.body.settings).toBeNull();
    });
  });

  describe('archiving and deletion', () => {
    it('runs archive → deletion request → super admin approval → undelete', async () => {
      const chair = await person();
      const id = await liveConference(chair);
      const admin = await superAdmin();

      // Only an archived conference can be deleted.
      await as(chair.token)
        .post(`/conferences/${id}/deletion-request`, { reason: 'Duplicate' })
        .expect(422);
      await as(chair.token).post(`/conferences/${id}/archive`).expect(200);
      await as(chair.token).post(`/conferences/${id}/archive`).expect(422);

      const asked = await as(chair.token)
        .post(`/conferences/${id}/deletion-request`, { reason: 'Duplicate' })
        .expect(200);
      expect(asked.body.deletionRequest).toMatchObject({
        status: 'pending',
        reason: 'Duplicate',
      });
      await as(chair.token)
        .post(`/conferences/${id}/deletion-request`, { reason: 'Again' })
        .expect(409);

      const requests = await as(admin.token)
        .get('/admin/deletion-requests?status=pending')
        .expect(200);
      expect(requests.body).toHaveLength(1);
      // What deleting would hide, and the filter by who asked.
      expect(requests.body[0].papers).toBe(0);
      const byAsker = await as(admin.token)
        .get(`/admin/deletion-requests?requestedBy=${chair.id}`)
        .expect(200);
      expect(byAsker.body).toHaveLength(1);
      const byOther = await as(admin.token)
        .get(`/admin/deletion-requests?requestedBy=${admin.id}`)
        .expect(200);
      expect(byOther.body).toHaveLength(0);
      // Only the requests about the asked conferences (the Conferences page asks for the rows it shows).
      const byConference = await as(admin.token)
        .get(`/admin/deletion-requests?conferenceIds=${id}`)
        .expect(200);
      expect(byConference.body).toHaveLength(1);
      const byOtherConference = await as(admin.token)
        .get(
          '/admin/deletion-requests?conferenceIds=00000000-0000-4000-8000-000000000000',
        )
        .expect(200);
      expect(byOtherConference.body).toHaveLength(0);
      await as(admin.token)
        .post(`/admin/deletion-requests/${requests.body[0].id}/decision`, {
          approve: true,
        })
        .expect(204);

      // Gone for the chair…
      await as(chair.token).get(`/conferences/${id}`).expect(404);
      const mine = await as(chair.token).get('/conferences').expect(200);
      expect(mine.body.conferences).toEqual([]);

      // …until the super admin brings it back, archived.
      await as(admin.token)
        .post(`/admin/conferences/${id}/undelete`)
        .expect(204);
      const back = await as(chair.token).get(`/conferences/${id}`).expect(200);
      expect(back.body.status).toBe('archived');
    });

    it('restoring takes back a pending deletion request', async () => {
      const chair = await person();
      const id = await liveConference(chair);
      await as(chair.token).post(`/conferences/${id}/archive`).expect(200);
      await as(chair.token)
        .post(`/conferences/${id}/deletion-request`, { reason: 'Old' })
        .expect(200);
      const res = await as(chair.token)
        .post(`/conferences/${id}/restore`)
        .expect(200);
      expect(res.body.status).toBe('active');
      const { rows } = await t.db.query(
        'select status from conference_deletion_requests where conference_id = $1',
        [id],
      );
      expect(rows).toEqual([{ status: 'cancelled' }]);
    });
  });

  describe('Call for Papers and the public pages', () => {
    it('can only be published once the conference is approved', async () => {
      const chair = await person();
      const created = await as(chair.token)
        .post('/conferences', request_)
        .expect(201);
      await as(chair.token)
        .post(`/conferences/${created.body.id}/cfp/publish`)
        .expect(422);
    });

    it('opens at once, with no Super Admin approval, when CFP_AUTO_APPROVE is on (the default outside the tests)', async () => {
      const chair = await person();
      const id = await liveConference(chair);
      const cfps = t.app.get(CfpsService) as unknown as {
        autoApprove: boolean;
      };
      cfps.autoApprove = true;
      try {
        const live = await as(chair.token)
          .post(`/conferences/${id}/cfp/publish`)
          .expect(200);
        expect(live.body.status).toBe('published');
        const page = await http()
          .get(api('/public/conferences/isbm2027'))
          .expect(200);
        expect(page.body.cfpStatus).toBe('published');
        const admin = await superAdmin();
        const waiting = await as(admin.token).get('/admin/cfps').expect(200);
        expect(waiting.body).toEqual([]);
      } finally {
        cfps.autoApprove = false;
      }
    });

    it('goes live only once a Super Admin approves it, appears in the directory, then closes and reopens', async () => {
      const chair = await person();
      const id = await liveConference(chair);

      await as(chair.token)
        .patch(`/conferences/${id}/cfp`, {
          content: { intro: 'Submit your papers' },
          theme: { color: '#2E86DE' },
        })
        .expect(200);

      // A draft CFP is not public.
      let page = await http()
        .get(api('/public/conferences/isbm2027'))
        .expect(200);
      expect(page.body.cfpStatus).toBe('draft');
      let directory = await http().get(api('/public/cfps')).expect(200);
      expect(directory.body).toEqual([]);

      // "Publish" sends it to the Super Admin: it is not live yet.
      const sent = await as(chair.token)
        .post(`/conferences/${id}/cfp/publish`)
        .expect(200);
      expect(sent.body).toMatchObject({
        status: 'in_review',
        content: { intro: 'Submit your papers' },
        adminNote: null,
      });
      expect(sent.body.submittedAt).not.toBeNull();
      // Sending it again changes nothing.
      await as(chair.token).post(`/conferences/${id}/cfp/publish`).expect(200);
      page = await http().get(api('/public/conferences/isbm2027')).expect(200);
      expect(page.body.cfpStatus).not.toBe('published');
      directory = await http().get(api('/public/cfps')).expect(200);
      expect(directory.body).toEqual([]);

      // The Super Admin sees it waiting and approves it.
      const admin = await superAdmin();
      const waiting = await as(admin.token).get('/admin/cfps').expect(200);
      expect(waiting.body.map((c: { id: string }) => c.id)).toEqual([id]);
      await as(admin.token)
        .post(`/admin/conferences/${id}/cfp/decision`, { approve: true })
        .expect(204);
      await as(admin.token)
        .post(`/admin/conferences/${id}/cfp/decision`, { approve: true })
        .expect(422); // already decided

      const live = await as(chair.token)
        .get(`/conferences/${id}/cfp`)
        .expect(200);
      expect(live.body.status).toBe('published');
      page = await http().get(api('/public/conferences/isbm2027')).expect(200);
      expect(page.body).toMatchObject({
        slug: 'isbm2027',
        cfpStatus: 'published',
      });
      expect(page.body.settings).toBeUndefined();
      directory = await http().get(api('/public/cfps')).expect(200);
      expect(directory.body.map((c: { id: string }) => c.id)).toEqual([id]);

      await as(chair.token).post(`/conferences/${id}/cfp/close`).expect(200);
      await as(chair.token).post(`/conferences/${id}/cfp/close`).expect(422);
      directory = await http().get(api('/public/cfps')).expect(200);
      expect(directory.body).toEqual([]);

      // It was approved before: opening it again needs no new approval.
      const reopened = await as(chair.token)
        .post(`/conferences/${id}/cfp/publish`)
        .expect(200);
      expect(reopened.body.status).toBe('published');
    });

    it('has a public page at the address its chair chose, once it is approved', async () => {
      const chair = await person();
      const id = await liveConference(chair);
      const admin = await superAdmin();
      await as(chair.token)
        .patch(`/conferences/${id}/cfp`, {
          content: { publicSlug: 'ISBM2027call', doc: '<p>Send us papers</p>' },
          theme: { id: 'ocean' },
        })
        .expect(200);
      await as(chair.token).post(`/conferences/${id}/cfp/publish`).expect(200);
      // Waiting for approval: no public page yet.
      await http().get(api('/public/cfp-pages/ISBM2027call')).expect(404);

      await as(admin.token)
        .post(`/admin/conferences/${id}/cfp/decision`, { approve: true })
        .expect(204);
      // Found by the chosen address, with or without the same capital letters; no login needed.
      for (const address of ['ISBM2027call', 'isbm2027CALL']) {
        const found = await http()
          .get(api(`/public/cfp-pages/${address}`))
          .expect(200);
        expect(found.body).toMatchObject({
          slug: 'isbm2027',
          status: 'published',
          doc: '<p>Send us papers</p>',
          themeId: 'ocean',
        });
        expect(found.body.settings).toBeUndefined();
      }
      // The directory (the home page's bookshelf) links to the same address.
      const listed = await http().get(api('/public/cfps')).expect(200);
      expect(listed.body).toMatchObject([{ id, cfpPage: 'ISBM2027call' }]);
      await http().get(api('/public/cfp-pages/nothing-here1')).expect(404);
      await http().get(api('/public/cfp-pages/bad.address')).expect(404);

      // Two Calls for Papers cannot share one address.
      const other = await person();
      const created = await as(other.token)
        .post('/conferences', { ...request_, acronym: 'OTHR 2027' })
        .expect(201);
      await as(admin.token)
        .post(`/admin/conferences/${created.body.id}/decision`, {
          approve: true,
        })
        .expect(204);
      const otherId = created.body.id as string;
      const clash = await as(other.token)
        .patch(`/conferences/${otherId}/cfp`, {
          content: { publicSlug: 'isbm2027CALL' },
        })
        .expect(409);
      expect(clash.body.message).toMatch(/already used/);

      // A closed Call for Papers still has its page, marked closed.
      await as(chair.token).post(`/conferences/${id}/cfp/close`).expect(200);
      const closed = await http()
        .get(api('/public/cfp-pages/ISBM2027call'))
        .expect(200);
      expect(closed.body.status).toBe('closed');
    });

    it('can be declined with a note, edited and sent again; the chairs are told each time', async () => {
      const chair = await person();
      const id = await liveConference(chair);
      const admin = await superAdmin();
      await t.sendQueuedEmails();
      t.outbox().length = 0;

      await as(chair.token).post(`/conferences/${id}/cfp/publish`).expect(200);
      // The Super Admin is told (bell and email).
      const bell = await t.db.query(
        "select title from notifications where kind = 'cfp_review' and user_id = $1",
        [admin.id],
      );
      expect(bell.rows).toEqual([
        { title: 'Call for Papers waiting for approval' },
      ]);
      await t.sendQueuedEmails();
      expect(
        t
          .outbox()
          .some(
            (m) =>
              m.to === admin.email &&
              /Call for Papers to approve/.test(m.subject),
          ),
      ).toBe(true);

      await as(admin.token)
        .post(`/admin/conferences/${id}/cfp/decision`, {
          approve: false,
          note: 'Please add the submission dates.',
        })
        .expect(204);
      const declined = await as(chair.token)
        .get(`/conferences/${id}/cfp`)
        .expect(200);
      expect(declined.body).toMatchObject({
        status: 'rejected',
        adminNote: 'Please add the submission dates.',
      });
      const told = await t.db.query(
        "select title, body from notifications where kind = 'cfp_decision' and title like 'Call for Papers%' and user_id = $1",
        [chair.id],
      );
      expect(told.rows).toEqual([
        {
          title: 'Call for Papers not approved',
          body: 'Please add the submission dates.',
        },
      ]);
      // Nobody can submit papers while it is not live.
      const author = await person();
      await as(author.token)
        .post(`/conferences/${id}/submissions`, {
          title: 'A paper',
          abstract: 'Words.',
          keywords: ['test'],
          authors: [
            {
              affiliation: 'Test University',
              city: 'Pune',
              country: 'India',
              name: 'A',
              email: author.email,
              corresponding: true,
            },
          ],
        })
        .expect(422);

      // The chair edits it and sends it again: the note is cleared and it waits again.
      await as(chair.token)
        .patch(`/conferences/${id}/cfp`, { content: { intro: 'Dates added' } })
        .expect(200);
      const again = await as(chair.token)
        .post(`/conferences/${id}/cfp/publish`)
        .expect(200);
      expect(again.body).toMatchObject({
        status: 'in_review',
        adminNote: null,
      });
      await as(admin.token)
        .post(`/admin/conferences/${id}/cfp/decision`, { approve: true })
        .expect(204);
      await as(author.token)
        .post(`/conferences/${id}/submissions`, {
          title: 'A paper',
          abstract: 'Words.',
          keywords: ['test'],
          authors: [
            {
              affiliation: 'Test University',
              city: 'Pune',
              country: 'India',
              name: 'A',
              email: author.email,
              corresponding: true,
            },
          ],
        })
        .expect(201);
    });

    it('is decided only by a Super Admin, and only while it waits', async () => {
      const chair = await person();
      const id = await liveConference(chair);
      await as(chair.token).post(`/conferences/${id}/cfp/publish`).expect(200);
      await as(chair.token)
        .post(`/admin/conferences/${id}/cfp/decision`, { approve: true })
        .expect(403);
      await as(chair.token).get('/admin/cfps').expect(403);
      const admin = await superAdmin();
      const other = await liveConference(await person(), 'OTHER 2027');
      // A CFP that was never sent cannot be decided.
      await as(admin.token)
        .post(`/admin/conferences/${other}/cfp/decision`, { approve: true })
        .expect(422);
    });

    it('answers an archived conference’s link with a notice, others with 404', async () => {
      const chair = await person();
      const id = await liveConference(chair);
      await as(chair.token).post(`/conferences/${id}/archive`).expect(200);
      const res = await http()
        .get(api('/public/conferences/isbm2027'))
        .expect(200);
      expect(res.body).toEqual({
        status: 'archived',
        acronym: 'ISBM 2027',
        title: request_.title,
      });
      await http().get(api('/public/conferences/nope')).expect(404);
    });

    it('lets a CFP manager edit and publish, but not a reviewer', async () => {
      const chair = await person();
      const id = await liveConference(chair);
      const manager = await person();
      const reviewer = await person();
      await t.db.query(
        `insert into conference_members (conference_id, user_id, role, status) values
         ($1, $2, 'cfp_manager', 'active'), ($1, $3, 'reviewer', 'active')`,
        [id, manager.id, reviewer.id],
      );
      const sent = await as(manager.token)
        .post(`/conferences/${id}/cfp/publish`)
        .expect(200);
      expect(sent.body.status).toBe('in_review');
      await as(reviewer.token)
        .patch(`/conferences/${id}/cfp`, { content: {} })
        .expect(403);
      // The team reads the CFP in any state.
      await as(reviewer.token).get(`/conferences/${id}/cfp`).expect(200);
    });
  });

  describe('the team and invitations', () => {
    it('invites someone with an account, who accepts', async () => {
      const chair = await person({ firstName: 'Chair', lastName: 'Person' });
      const id = await liveConference(chair);
      const reviewer = await person({ firstName: 'Rae', lastName: 'Viewer' });

      const invited = await as(chair.token)
        .post(`/conferences/${id}/members`, {
          email: reviewer.email.toUpperCase(),
          expertise: ['databases'],
          maxPapers: 5,
        })
        .expect(201);
      expect(invited.body).toMatchObject({
        created: true,
        member: {
          role: 'reviewer',
          status: 'invited',
          userId: reviewer.id,
          name: 'Rae Viewer',
          expertise: ['databases'],
          maxPapers: 5,
        },
      });
      expect(await notificationsOf(reviewer.id)).toContainEqual({
        kind: 'member_invited',
        title: 'You are invited as reviewer',
      });

      // Inviting again changes nothing.
      const again = await as(chair.token)
        .post(`/conferences/${id}/members`, { email: reviewer.email })
        .expect(200);
      expect(again.body.created).toBe(false);

      const mine = await as(reviewer.token).get('/invitations').expect(200);
      expect(mine.body).toHaveLength(1);
      expect(mine.body[0]).toMatchObject({
        status: 'invited',
        conference: { id, acronym: 'ISBM 2027' },
      });

      const accepted = await as(reviewer.token)
        .post(`/invitations/${mine.body[0].id}/accept`)
        .expect(200);
      expect(accepted.body.status).toBe('active');
      await as(reviewer.token)
        .post(`/invitations/${mine.body[0].id}/accept`)
        .expect(422);
      expect(await notificationsOf(chair.id)).toContainEqual({
        kind: 'invitation_answer',
        title: 'Rae Viewer accepted the reviewer invitation',
      });

      const seen = await as(reviewer.token)
        .get(`/conferences/${id}`)
        .expect(200);
      expect(seen.body.myRoles).toEqual(['reviewer']);
    });

    it('links an invitation to the account made later with that address', async () => {
      const chair = await person();
      const id = await liveConference(chair);
      const invited = await as(chair.token)
        .post(`/conferences/${id}/members`, {
          email: 'Later@Example.test',
          displayName: 'Lee Later',
        })
        .expect(201);
      expect(invited.body.member).toMatchObject({
        userId: null,
        name: 'Lee Later',
        email: 'later@example.test',
      });

      // Registering and confirming the address claims the invitation.
      await http()
        .post(api('/auth/register'))
        .send({
          email: 'later@example.test',
          password: 'correct horse battery',
          firstName: 'Lee',
          lastName: 'Later',
          termsVersion: '2026-10-01',
        })
        .expect(202);
      const link = t
        .outbox()
        .at(-1)!
        .text.match(/token=([\w-]+)/)![1];
      const verified = await http()
        .post(api('/auth/verify-email'))
        .send({ token: link })
        .expect(200);
      const mine = await as(verified.body.accessToken)
        .get('/invitations')
        .expect(200);
      expect(mine.body.map((i: { id: string }) => i.id)).toEqual([
        invited.body.member.id,
      ]);
    });

    it('declining hands back papers already given', async () => {
      const chair = await person();
      const id = await liveConference(chair);
      const reviewer = await person();
      const invited = await as(chair.token)
        .post(`/conferences/${id}/members`, { email: reviewer.email })
        .expect(201);
      const { rows } = await t.db.query<{ id: string }>(
        `insert into submissions (conference_id, submitter_id, title, paper_no) values ($1, $2, 'A paper', 1) returning id`,
        [id, chair.id],
      );
      await t.db.query(
        `insert into review_assignments (submission_id, reviewer_id) values ($1, $2)`,
        [rows[0].id, reviewer.id],
      );

      await as(reviewer.token)
        .post(`/invitations/${invited.body.member.id}/decline`, {
          reason: 'Too busy',
        })
        .expect(200);
      const { rows: assignments } = await t.db.query(
        'select status, decline_reason from review_assignments',
      );
      expect(assignments).toEqual([
        { status: 'declined', decline_reason: 'Too busy' },
      ]);

      // A fresh invitation can be sent after a decline.
      const reinvited = await as(chair.token)
        .post(`/conferences/${id}/members`, { email: reviewer.email })
        .expect(201);
      expect(reinvited.body.member).toMatchObject({
        id: invited.body.member.id,
        status: 'invited',
        declineReason: null,
      });
    });

    it('only chairs manage the team, and the last chair stays', async () => {
      const chair = await person();
      const id = await liveConference(chair);
      const reviewer = await person();
      await t.db.query(
        `insert into conference_members (conference_id, user_id, role, status) values ($1, $2, 'reviewer', 'active')`,
        [id, reviewer.id],
      );
      await as(reviewer.token).get(`/conferences/${id}/members`).expect(403);
      await as(reviewer.token)
        .post(`/conferences/${id}/members`, { email: 'x@example.test' })
        .expect(403);

      const team = await as(chair.token)
        .get(`/conferences/${id}/members`)
        .expect(200);
      const chairRow = team.body.find(
        (m: { role: string }) => m.role === 'chair',
      );
      const reviewerRow = team.body.find(
        (m: { role: string }) => m.role === 'reviewer',
      );
      const res = await as(chair.token)
        .delete(`/conferences/${id}/members/${chairRow.id}`)
        .expect(422);
      expect(res.body.code).toBe('BUSINESS_RULE');

      await as(chair.token)
        .patch(`/conferences/${id}/members/${reviewerRow.id}`, {
          expertise: ['ml'],
        })
        .expect(200);
      await as(chair.token)
        .delete(`/conferences/${id}/members/${reviewerRow.id}`)
        .expect(204);
      const after = await as(chair.token)
        .get(`/conferences/${id}/members?role=reviewer`)
        .expect(200);
      expect(after.body).toEqual([]);
      // Removed: the conference is no longer theirs to see.
      await as(reviewer.token).get(`/conferences/${id}`).expect(404);
    });
  });
  describe('emails', () => {
    const emailsTo = async (email: string) =>
      (
        await t.db.query<{ template_key: string; status: string }>(
          'select template_key, status from email_log where lower(to_email) = lower($1) order by created_at, template_key',
          [email],
        )
      ).rows.map((r) => r.template_key);

    it('emails the super admins a request and the chair the decision', async () => {
      const chair = await person({ firstName: 'Chair', lastName: 'Person' });
      const admin = await superAdmin();
      const created = await as(chair.token)
        .post('/conferences', request_)
        .expect(201);
      expect(await emailsTo(admin.email)).toEqual(['conferenceRequestAdmin']);
      await as(admin.token)
        .post(`/admin/conferences/${created.body.id}/decision`, {
          approve: true,
        })
        .expect(204);
      expect(await emailsTo(chair.email)).toEqual(['conferenceApproved']);
      await expect(t.sendQueuedEmails()).resolves.toMatchObject({ failed: 0 });
      expect(t.outbox().map((m) => m.subject)).toEqual(
        expect.arrayContaining([
          'New conference request: ISBM 2027',
          'ISBM 2027 is approved',
        ]),
      );
    });

    it('fills every merge field the decision emails offer', async () => {
      const chair = await person({ firstName: 'Chair', lastName: 'Person' });
      const admin = await superAdmin();
      const fields = TEMPLATE_FIELDS.conferenceApproved;
      for (const approve of [true, false]) {
        const created = await as(chair.token)
          .post('/conferences', {
            ...request_,
            acronym: approve ? 'YES 2027' : 'NO 2027',
          })
          .expect(201);
        await as(admin.token)
          .post(`/admin/conferences/${created.body.id}/decision`, {
            approve,
            note: 'A note.',
            emailSubject: 'Decision',
            emailBody: fields.map((f) => `${f}=[{{${f}}}]`).join('\n'),
          })
          .expect(204);
        const [mail] = (
          await t.db.query<{ body: string }>(
            'select body from email_log where template_key = $1',
            [approve ? 'conferenceApproved' : 'conferenceDeclined'],
          )
        ).rows;
        expect(mail.body).toContain('last_name=[Person]');
        expect(mail.body).toContain('full_name=[Chair Person]');
        for (const f of fields) {
          expect(mail.body).not.toContain(`${f}=[]`);
        }
      }
    });

    it('emails an invited reviewer (welcoming a newcomer) and the chairs when they join', async () => {
      const chair = await person({ firstName: 'Chair', lastName: 'Person' });
      const id = await liveConference(chair);
      await as(chair.token)
        .post(`/conferences/${id}/members`, { email: 'new@reviewer.example' })
        .expect(201);
      expect(await emailsTo('new@reviewer.example')).toEqual([
        'reviewerInvited',
        'welcome',
      ]);

      const reviewer = await person({ firstName: 'Rae', lastName: 'Viewer' });
      await as(chair.token)
        .post(`/conferences/${id}/members`, { email: reviewer.email })
        .expect(201);
      expect(await emailsTo(reviewer.email)).toEqual(['reviewerInvited']);
      const [invitation] = (
        await as(reviewer.token).get('/invitations').expect(200)
      ).body;
      await as(reviewer.token)
        .post(`/invitations/${invitation.id}/accept`)
        .expect(200);
      expect(await emailsTo(chair.email)).toContain('teamMemberJoined');
      await t.sendQueuedEmails();
      const toReviewer = t.outbox().find((m) => m.to === reviewer.email);
      expect(toReviewer?.subject).toMatch(/ISBM 2027/);
    });
  });
});
