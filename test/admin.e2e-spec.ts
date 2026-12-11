import request from 'supertest';
import {
  createTestApp,
  type TestApp,
  type TestUser,
} from './support/test-app.js';

describe('The super-admin console', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());
  afterEach(() => t.reset());

  const http = () => request(t.app.getHttpServer());
  const api = (path: string) => `/api/v1${path}`;

  async function person(
    fields: Parameters<TestApp['createUser']>[0] = {},
  ): Promise<TestUser & { token: string }> {
    const user = await t.createUser(fields);
    return { ...user, token: await t.tokenFor(user.id) };
  }

  async function superAdmin() {
    const user = await t.createUser({ firstName: 'Super', lastName: 'Admin' });
    await t.db.query(
      'update users set is_super_admin = true, is_main_admin = true, admin_only = true where id = $1',
      [user.id],
    );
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
  });

  async function platform() {
    const admin = await superAdmin();
    const chair = await person({
      firstName: 'Carla',
      lastName: 'Chair',
      email: 'carla@uni.example',
    });
    const author = await person({ firstName: 'Ada', lastName: 'Author' });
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
    const paper = await as(author.token)
      .post(`/conferences/${conferenceId}/submissions`, {
        title: 'A paper',
        abstract: 'An abstract.',
        keywords: ['test'],
        authors: [
          {
            affiliation: 'Test University',
            city: 'Pune',
            country: 'India',
            name: 'Ada Author',
            email: author.email,
            corresponding: true,
          },
        ],
      })
      .expect(201);
    return {
      admin,
      chair,
      author,
      conferenceId,
      submissionId: paper.body.id as string,
    };
  }

  it('shows platform numbers', async () => {
    const { admin } = await platform();
    const res = await as(admin.token).get('/admin/stats').expect(200);
    expect(res.body).toMatchObject({
      conferences: { active: 1, pendingApproval: 0 },
      papers: { submitted: 1 },
      users: { total: 3, superAdmins: 1 },
    });
  });

  it('gives the dashboard figures for a period, fees with their taxes', async () => {
    const { admin, conferenceId } = await platform();
    await t.db.query(
      `insert into conference_participants (conference_id, category, name, email, registered, payment, amount, currency, taxes, paid_on)
       values ($1, 'standard', 'Pat Payer', 'pat@example.test', true, 'paid', 200, 'USD', '[{"name":"GST","rate":18}]', current_date),
              ($1, 'standard', 'Old Payer', 'old@example.test', true, 'paid', 50, 'USD', '[]', current_date - 400)`,
      [conferenceId],
    );
    const res = await as(admin.token).get('/admin/dashboard').expect(200);
    expect(res.body).toMatchObject({
      days: 30,
      users: {
        total: 3,
        joined: { now: 3, before: 0 },
        twoStepOn: 1,
        suspended: 0,
      },
      papers: { total: 1, submitted: { now: 1, before: 0 } },
      reviews: { total: 0, onTimePercent: null, perPaper: 0 },
      emails: { failed: 0 },
      fees: {
        byCurrency: [{ currency: 'USD', total: 236, payments: 1 }],
        conferences: 1,
        today: 1,
      },
      ai: { costUsd: 0, requests: 0, failed: 0 },
    });
    const week = await as(admin.token)
      .get('/admin/dashboard?days=7')
      .expect(200);
    expect(week.body.days).toBe(7);
    await as(admin.token).get('/admin/dashboard?days=0').expect(400);
  });

  it('lists and searches users with their roles, admins left out', async () => {
    const { admin, chair, author } = await platform();
    const all = await as(admin.token).get('/admin/users').expect(200);
    const roles = Object.fromEntries(
      all.body.data.map((u: { id: string; roles: string[] }) => [
        u.id,
        u.roles,
      ]),
    );
    expect(roles[chair.id]).toEqual(['chair']);
    expect(roles[author.id]).toEqual(['author']);
    expect(roles[admin.id]).toBeUndefined();

    const found = await as(admin.token)
      .get('/admin/users?search=uni.example')
      .expect(200);
    expect(found.body.data.map((u: { id: string }) => u.id)).toEqual([
      chair.id,
    ]);
    const paged = await as(admin.token).get('/admin/users?limit=1').expect(200);
    expect(paged.body.data).toHaveLength(1);
    const rest = await as(admin.token)
      .get(`/admin/users?limit=1&cursor=${paged.body.nextCursor}`)
      .expect(200);
    expect(rest.body.data).toHaveLength(1);
    expect(rest.body.nextCursor).toBeNull();
  });

  it('filters users and shows what each one does, with the counts above the list', async () => {
    const { admin, chair, author, conferenceId, submissionId } =
      await platform();
    await t.db.query(
      `update submissions set outcome = 'accept' where id = $1`,
      [submissionId],
    );
    await t.db.query(
      `insert into review_assignments (submission_id, reviewer_id, status, due_at) values ($1, $2, 'assigned', now() - interval '1 day')`,
      [submissionId, chair.id],
    );
    const all = await as(admin.token).get('/admin/users').expect(200);
    const byId = new Map(
      all.body.data.map((u: { id: string }) => [u.id, u] as const),
    );
    expect(byId.get(author.id)).toMatchObject({
      work: { papers: 1, accepted: 1, chairs: 0, reviews: 0, overdue: 0 },
      photoPath: null,
    });
    expect(byId.get(chair.id)).toMatchObject({
      work: { chairs: 1, papers: 0, overdue: 1 },
    });

    const ids = async (q: string) =>
      (await as(admin.token).get(`/admin/users?${q}`).expect(200)).body.data
        .map((u: { id: string }) => u.id)
        .sort();
    expect(await ids('role=chair')).toEqual([chair.id]);
    expect(await ids('role=author')).toEqual([author.id]);
    expect(await ids('joinedDays=7')).toHaveLength(2);
    // A date range on when they joined, and on when they last signed in.
    const today = new Date().toISOString().slice(0, 10);
    const long = (await ids('')).length;
    expect(await ids(`joinedFrom=${today}&joinedTo=${today}`)).toHaveLength(
      long,
    );
    expect(await ids('joinedTo=2020-01-01')).toEqual([]);
    expect(await ids('joinedFrom=2999-01-01')).toEqual([]);
    await as(admin.token).get('/admin/users?joinedFrom=yesterday').expect(400);
    await t.db.query(
      `update users set last_sign_in_at = now() - interval '40 days' where id = $1`,
      [author.id],
    );
    await t.db.query(`update users set last_sign_in_at = now() where id = $1`, [
      chair.id,
    ]);
    expect(await ids('lastSeen=week')).toEqual([chair.id]);
    expect(await ids('lastSeen=quiet30')).toContain(author.id);
    expect(await ids('lastSeen=quiet30')).not.toContain(chair.id);
    expect(await ids('lastSeen=quiet90')).not.toContain(author.id);
    await as(admin.token).get('/admin/users?lastSeen=sometimes').expect(400);
    expect(await ids('state=suspended')).toEqual([]);
    await as(admin.token)
      .post(`/admin/users/${author.id}/suspend`, { reason: 'Spam' })
      .expect(200);
    expect(await ids('state=suspended')).toEqual([author.id]);
    await as(admin.token).get('/admin/users?role=nobody').expect(400);
    await as(admin.token).get('/admin/users?role=super_admin').expect(400);

    const unverified = (await ids('state=unverified')).length;
    const summary = await as(admin.token)
      .get('/admin/users/summary')
      .expect(200);
    expect(summary.body).toEqual({
      total: 2,
      joinedWeek: 2,
      chairs: 1,
      reviewers: 0,
      activeReviewers: 0,
      authors: 1,
      unverified,
      suspended: 1,
    });

    const conferences = await as(admin.token)
      .get('/admin/conferences')
      .expect(200);
    const icx = conferences.body.find(
      (c: { id: string }) => c.id === conferenceId,
    );
    expect(icx.figures).toEqual({
      accepted: 1,
      withdrawn: 0,
      reviews: { done: 0, total: 1, overdue: 1 },
      registrations: { total: 0, paid: 0 },
      fees: [],
      chairs: 1,
    });
  });

  it('pages the Conferences list: tiles, filters, sort and figures for the page', async () => {
    const { admin, chair, conferenceId } = await platform();
    const waiting = await as(chair.token)
      .post('/conferences', {
        acronym: 'WAIT 2027',
        title: 'A conference still waiting',
        startDate: '2027-09-01',
        endDate: '2027-09-02',
        country: 'Spain',
      })
      .expect(201);
    const second = await as(chair.token)
      .post('/conferences', {
        acronym: 'BEE 2027',
        title: 'Second live conference',
        startDate: '2027-07-01',
        endDate: '2027-07-02',
        country: 'India',
      })
      .expect(201);
    await as(admin.token)
      .post(`/admin/conferences/${second.body.id}/decision`, { approve: true })
      .expect(204);

    const all = await as(admin.token).get('/admin/conference-rows').expect(200);
    expect(all.body.total).toBe(3);
    expect(all.body.counts).toMatchObject({
      all: 3,
      live: 2,
      trial: 2,
      waiting: 1,
      finished: 0,
      closed: 0,
    });
    expect(all.body.countries).toEqual(['India', 'Spain']);
    // Newest first by default; figures come with the rows.
    expect(all.body.rows[0].id).toBe(second.body.id);
    const icx = all.body.rows.find(
      (c: { id: string }) => c.id === conferenceId,
    );
    expect(icx).toMatchObject({
      papers: 1,
      figures: { accepted: 0, chairs: 1 },
    });

    const first = await as(admin.token)
      .get('/admin/conference-rows?limit=2&sort=conference&dir=asc')
      .expect(200);
    expect(first.body.rows.map((c: { acronym: string }) => c.acronym)).toEqual([
      'BEE 2027',
      'ICX 2027',
    ]);
    expect(first.body.total).toBe(3);
    const rest = await as(admin.token)
      .get('/admin/conference-rows?limit=2&offset=2&sort=conference&dir=asc')
      .expect(200);
    expect(rest.body.rows.map((c: { acronym: string }) => c.acronym)).toEqual([
      'WAIT 2027',
    ]);

    // Filters narrow the rows but not the tiles.
    const waitingOnly = await as(admin.token)
      .get('/admin/conference-rows?group=waiting')
      .expect(200);
    expect(waitingOnly.body.rows).toHaveLength(1);
    expect(waitingOnly.body.counts.all).toBe(3);
    const spain = await as(admin.token)
      .get('/admin/conference-rows?country=Spain')
      .expect(200);
    expect(spain.body.total).toBe(1);
    // By the day it was created and by the day it starts (the tiles stay).
    const today = new Date().toISOString().slice(0, 10);
    const madeToday = await as(admin.token)
      .get(`/admin/conference-rows?createdFrom=${today}&createdTo=${today}`)
      .expect(200);
    expect(madeToday.body.total).toBe(3);
    const madeLongAgo = await as(admin.token)
      .get('/admin/conference-rows?createdTo=2020-01-01')
      .expect(200);
    expect(madeLongAgo.body).toMatchObject({ total: 0, rows: [] });
    expect(madeLongAgo.body.counts.all).toBe(3);
    const startsIn2027 = await as(admin.token)
      .get('/admin/conference-rows?startFrom=2027-01-01&startTo=2027-12-31')
      .expect(200);
    expect(startsIn2027.body.total).toBeGreaterThan(0);
    await as(admin.token)
      .get('/admin/conference-rows?startFrom=may')
      .expect(400);
    const found = await as(admin.token)
      .get('/admin/conference-rows?search=carla')
      .expect(200);
    expect(found.body.total).toBe(3);
    const none = await as(admin.token)
      .get('/admin/conference-rows?search=nothing-like-this')
      .expect(200);
    expect(none.body).toMatchObject({ total: 0, rows: [] });
    const trial = await as(admin.token)
      .get('/admin/conference-rows?license=trial')
      .expect(200);
    expect(trial.body.total).toBe(2);

    // Sorted by a figure: the one with a paper first.
    const byPapers = await as(admin.token)
      .get('/admin/conference-rows?sort=papers&dir=desc&group=live')
      .expect(200);
    expect(byPapers.body.rows[0].id).toBe(conferenceId);

    // One person's requests, and one conference by itself.
    const mine = await as(admin.token)
      .get(`/admin/conference-rows?requesterId=${chair.id}`)
      .expect(200);
    expect(mine.body.total).toBe(3);
    const nobody = await as(admin.token)
      .get(`/admin/conference-rows?requesterId=${admin.id}`)
      .expect(200);
    expect(nobody.body.total).toBe(0);
    const one = await as(admin.token)
      .get(`/admin/conferences/${conferenceId}`)
      .expect(200);
    expect(one.body).toMatchObject({
      id: conferenceId,
      acronym: 'ICX 2027',
      papers: 1,
      requester: { id: chair.id },
    });
    expect(one.body.figures.chairs).toBe(1);
    await as(admin.token)
      .get('/admin/conferences/00000000-0000-4000-8000-000000000099')
      .expect(404);

    // The dashboard's figures: 2 live (trial, 2027 dates so still "setting up" / "open"), 1 waiting.
    const overview = await as(admin.token)
      .get('/admin/conference-overview')
      .expect(200);
    expect(overview.body).toMatchObject({
      live: 2,
      onTrial: 2,
      waitingApproval: 1,
      endingThisWeek: 0,
    });
    const stageTotal = Object.values(
      overview.body.stages as Record<string, number>,
    ).reduce((x, y) => x + y, 0);
    expect(stageTotal).toBe(2);
    expect(overview.body.expiring).toHaveLength(2);
    expect(overview.body.expiring[0]).toMatchObject({ onTrial: true });
    const icxRow = overview.body.expiring.find(
      (c: { id: string }) => c.id === conferenceId,
    );
    expect(icxRow.papers).toBe(1);

    await as(admin.token).get('/admin/conference-rows?sort=nope').expect(400);
    await as(admin.token).get('/admin/conference-rows?limit=999').expect(400);
  });

  it('shows recent activity and a conference’s review health', async () => {
    const { admin, conferenceId } = await platform();
    const activity = await as(admin.token)
      .get('/admin/activity?action=submission.')
      .expect(200);
    expect(activity.body.data[0]).toMatchObject({
      action: 'submission.created',
      actor: { name: 'Ada Author' },
    });
    // The Audit Log's filters: one conference, a date range, words.
    const about = await as(admin.token)
      .get(`/admin/activity?entityId=${conferenceId}`)
      .expect(200);
    expect(about.body.data.length).toBeGreaterThan(0);
    expect(
      about.body.data.every(
        (a: { entityId: string }) => a.entityId === conferenceId,
      ),
    ).toBe(true);
    const today = new Date().toISOString().slice(0, 10);
    const inRange = await as(admin.token)
      .get(`/admin/activity?from=${today}&to=${today}`)
      .expect(200);
    expect(inRange.body.data.length).toBeGreaterThan(0);
    const before = await as(admin.token)
      .get('/admin/activity?to=2000-01-01')
      .expect(200);
    expect(before.body.data).toEqual([]);
    const words = await as(admin.token)
      .get('/admin/activity?q=ada%20author')
      .expect(200);
    expect(words.body.data[0].actor.name).toBe('Ada Author');
    const odd = await as(admin.token)
      .get('/admin/activity?q=100%25_x')
      .expect(200);
    expect(odd.body.data).toEqual([]);
    await as(admin.token).get('/admin/activity?from=yesterday').expect(400);

    // The dashboard chart: this month has the paper submitted above.
    const year = new Date().getUTCFullYear();
    const chart = await as(admin.token)
      .get(`/admin/stats/activity?year=${year}`)
      .expect(200);
    expect(chart.body.year).toBe(year);
    expect(chart.body.years[0]).toBe(year);
    expect(chart.body.months).toHaveLength(12);
    const thisMonth = chart.body.months[new Date().getUTCMonth()];
    expect(thisMonth.submissions).toBeGreaterThanOrEqual(1);
    const empty = await as(admin.token)
      .get('/admin/stats/activity?year=2001')
      .expect(200);
    expect(
      empty.body.months.every(
        (m: { submissions: number; reviews: number }) =>
          m.submissions === 0 && m.reviews === 0,
      ),
    ).toBe(true);
    await as(admin.token).get('/admin/stats/activity?year=1900').expect(400);

    const papers = await as(admin.token)
      .get(`/admin/conferences/${conferenceId}/papers`)
      .expect(200);
    expect(papers.body.total).toBe(1);
    expect(papers.body.rows).toEqual([
      expect.objectContaining({
        paperId: 'ICX-1',
        stage: 'upload',
        reviewsIn: 0,
        reviewers: [],
        authors: [expect.objectContaining({ name: 'Ada Author' })],
      }),
    ]);
  });

  it('pages a conference’s papers and works out its review figures on the server', async () => {
    const { admin, chair, author, conferenceId, submissionId } =
      await platform();
    const more = [];
    for (const title of ['Second paper', 'Third paper']) {
      const made = await as(author.token)
        .post(`/conferences/${conferenceId}/submissions`, {
          title,
          abstract: 'An abstract.',
          keywords: ['test'],
          authors: [
            {
              affiliation: 'Test University',
              city: 'Pune',
              country: 'India',
              name: 'Ada Author',
              email: author.email,
              corresponding: true,
            },
          ],
        })
        .expect(201);
      more.push(made.body.id as string);
    }
    // Past the upload and plagiarism steps, so reviewers count.
    await t.db.query(
      `update submissions set outcome = 'plagiarism_clear' where conference_id = $1`,
      [conferenceId],
    );
    // A reviewer on paper 1 (accepted, overdue) and paper 2 (assigned).
    const reviewer = await person({ firstName: 'Rita', lastName: 'Reviewer' });
    await t.db.query(
      `insert into review_assignments (submission_id, reviewer_id, status, due_at) values ($1, $2, 'accepted', now() - interval '2 days')`,
      [submissionId, reviewer.id],
    );
    await t.db.query(
      `insert into review_assignments (submission_id, reviewer_id, status) values ($1, $2, 'assigned')`,
      [more[0], reviewer.id],
    );

    const base = `/admin/conferences/${conferenceId}`;
    const page1 = await as(admin.token)
      .get(`${base}/papers?limit=2&sort=paper&dir=asc`)
      .expect(200);
    expect(page1.body.total).toBe(3);
    expect(page1.body.rows.map((r: { paperId: string }) => r.paperId)).toEqual([
      'ICX-1',
      'ICX-2',
    ]);
    // The page carries its reviewers and authors.
    expect(page1.body.rows[0].reviewers).toEqual([
      expect.objectContaining({ name: 'Rita Reviewer', status: 'accepted' }),
    ]);
    expect(page1.body.rows[0].authors).toHaveLength(1);
    const page2 = await as(admin.token)
      .get(`${base}/papers?limit=2&offset=2&sort=paper&dir=asc`)
      .expect(200);
    expect(page2.body.rows.map((r: { paperId: string }) => r.paperId)).toEqual([
      'ICX-3',
    ]);
    const desc = await as(admin.token)
      .get(`${base}/papers?sort=paper&dir=desc`)
      .expect(200);
    expect(desc.body.rows[0].paperId).toBe('ICX-3');
    const byStage = await as(admin.token)
      .get(`${base}/papers?stage=awaiting_response`)
      .expect(200);
    expect(byStage.body.total).toBe(1);
    expect(byStage.body.rows[0].id).toBe(more[0]);
    await as(admin.token).get(`${base}/papers?stage=nope`).expect(400);
    await as(admin.token).get(`${base}/papers?limit=500`).expect(400);

    // The figures cover every paper, not one page.
    const health = await as(admin.token)
      .get(`${base}/paper-health`)
      .expect(200);
    expect(health.body).toMatchObject({
      papers: 3,
      drafts: 0,
      withdrawn: 0,
      fullyAssigned: 0,
      reviewable: 3,
      target: 2,
      overdueReviews: 1,
      unanswered: 1,
      reviewsIn: 0,
      reviewsExpected: 6,
    });
    expect(health.body.byStage).toMatchObject({
      overdue: 1,
      awaiting_response: 1,
      needs_reviewers: 1,
    });
    expect(health.body.reviewDue).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    // One paper by itself; a paper of another conference is not found.
    const one = await as(admin.token)
      .get(`${base}/papers/${submissionId}`)
      .expect(200);
    expect(one.body).toMatchObject({ id: submissionId, paperId: 'ICX-1' });
    expect(one.body.reviewers).toHaveLength(1);
    await as(admin.token)
      .get(`${base}/papers/00000000-0000-4000-8000-000000000099`)
      .expect(404);
    await as(chair.token).get(`${base}/papers`).expect(403);
  });

  it('pages Conference Requests and CFP Page Review on the server', async () => {
    const { admin, chair, conferenceId } = await platform();
    const waiting = await as(chair.token)
      .post('/conferences', {
        acronym: 'WAIT 2027',
        title: 'A conference still waiting',
        startDate: '2027-09-01',
        endDate: '2027-09-02',
        country: 'Spain',
      })
      .expect(201);
    const declined = await as(chair.token)
      .post('/conferences', {
        acronym: 'DECL 2027',
        title: 'A conference declined',
        startDate: '2027-07-01',
        endDate: '2027-07-02',
      })
      .expect(201);
    await as(admin.token)
      .post(`/admin/conferences/${declined.body.id}/decision`, {
        approve: false,
        note: 'No.',
      })
      .expect(204);

    const tab = (q: string) =>
      as(admin.token).get(`/admin/request-rows${q}`).expect(200);
    const pending = await tab('');
    expect(pending.body.counts).toEqual({ pending: 1, resolved: 2, all: 3 });
    expect(pending.body.rows.map((c: { id: string }) => c.id)).toEqual([
      waiting.body.id,
    ]);
    expect(pending.body.rows[0]).toMatchObject({
      papers: 0,
      status: 'pending_approval',
    });
    const resolved = await tab('?tab=resolved&sort=conference&dir=asc');
    expect(
      resolved.body.rows.map((c: { acronym: string }) => c.acronym),
    ).toEqual(['DECL 2027', 'ICX 2027']);
    expect(resolved.body.rows[1].papers).toBe(1);
    const paged = await tab('?tab=all&sort=conference&dir=desc&limit=2');
    expect(paged.body.total).toBe(3);
    expect(paged.body.rows.map((c: { acronym: string }) => c.acronym)).toEqual([
      'WAIT 2027',
      'ICX 2027',
    ]);
    expect((await tab('?tab=all&search=spain')).body.total).toBe(1);
    // By the day it was asked (the tab counts ignore the dates).
    const day = new Date().toISOString().slice(0, 10);
    expect((await tab(`?tab=all&from=${day}&to=${day}`)).body.total).toBe(3);
    const dated = await tab('?tab=all&to=2020-01-01');
    expect(dated.body.total).toBe(0);
    expect(dated.body.counts).toEqual({ pending: 1, resolved: 2, all: 3 });
    await as(admin.token).get('/admin/request-rows?from=soon').expect(400);
    await as(admin.token).get('/admin/request-rows?sort=nope').expect(400);
    await as(chair.token).get('/admin/request-rows').expect(403);

    // CFPs: ICX's was approved in platform(); sending WAIT's makes one waiting.
    await as(admin.token)
      .post(`/admin/conferences/${waiting.body.id}/decision`, { approve: true })
      .expect(204);
    await as(chair.token)
      .post(`/conferences/${waiting.body.id}/cfp/publish`)
      .expect(200);
    // The sidebar / bell / dashboard read this slim list, not whole records.
    const slim = await as(admin.token).get('/admin/pending-items').expect(200);
    expect(slim.body.cfps.map((c: { id: string }) => c.id)).toEqual([
      waiting.body.id,
    ]);
    expect(slim.body.cfps[0]).toMatchObject({ acronym: 'WAIT 2027' });
    expect(slim.body.cfps[0].since).toEqual(expect.any(String));
    expect(slim.body.cfps[0].about).toBeUndefined();
    expect(slim.body.requests).toEqual([]);
    await as(chair.token).get('/admin/pending-items').expect(403);
    const cfpWaiting = await as(admin.token).get('/admin/cfp-rows').expect(200);
    expect(cfpWaiting.body.counts).toEqual({ pending: 1, resolved: 1, all: 2 });
    expect(cfpWaiting.body.rows[0]).toMatchObject({
      id: waiting.body.id,
      cfpStatus: 'in_review',
    });
    const cfpDone = await as(admin.token)
      .get('/admin/cfp-rows?tab=resolved&sort=page&dir=asc')
      .expect(200);
    expect(cfpDone.body.rows.map((c: { id: string }) => c.id)).toEqual([
      conferenceId,
    ]);
    expect(cfpDone.body.rows[0].cfpStatus).toBe('published');
    const cfpFound = await as(admin.token)
      .get('/admin/cfp-rows?tab=all&search=wait&sort=checks&dir=desc')
      .expect(200);
    expect(cfpFound.body.total).toBe(1);
    // A CFP whose About mentions a way of paying gets a check (the slim index reads it in SQL).
    await t.db.query(
      `update conferences set about = 'Pay now by PayPal' where id = $1`,
      [conferenceId],
    );
    const checked = await as(admin.token)
      .get('/admin/cfp-rows?tab=all&sort=checks&dir=desc')
      .expect(200);
    expect(checked.body.rows[0].id).toBe(conferenceId);
    expect(checked.body.rows[0].about).toBe('Pay now by PayPal');
    await as(admin.token).get('/admin/cfp-rows?sort=nope').expect(400);
    await as(chair.token).get('/admin/cfp-rows').expect(403);
  });

  it('is only for super admins in a two-step session', async () => {
    const { chair, admin } = await platform();
    await as(chair.token).get('/admin/stats').expect(403);
    const noMfa = await t.tokenFor(admin.id, false);
    await as(noMfa).get('/admin/users').expect(403);
  });
});
