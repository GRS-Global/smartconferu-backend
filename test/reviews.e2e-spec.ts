import request from 'supertest';
import {
  createTestApp,
  type TestApp,
  type TestUser,
  linkToken,
} from './support/test-app.js';

describe('Peer review and decisions', () => {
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
    delete: (path: string) =>
      http().delete(api(path)).set('Authorization', `Bearer ${token}`),
  });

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

  const emailsTo = async (email: string) =>
    (
      await t.db.query<{ template_key: string }>(
        `select template_key from email_log
          where lower(to_email) = lower($1) and event not like 'conference%'
            and event not like 'reviewer_invited' and event not like 'invitation%'
            and template_key not in ('submissionReceived', 'welcome', 'coAuthorAdded', 'newSubmissionAlert')
          order by created_at, template_key`,
        [email],
      )
    ).rows.map((r) => r.template_key);
  const bell = async (userId: string) =>
    (
      await t.db.query<{ kind: string }>(
        `select kind from notifications where user_id = $1
          and kind not in ('member_invited', 'invitation', 'new_submission', 'conference_decision', 'cfp_decision', 'invitation_answer')
          order by created_at`,
        [userId],
      )
    ).rows.map((r) => r.kind);

  /** A conference with a paper under review, an active reviewer and an invited one. */
  async function setup(acronym = 'ICX 2027') {
    const chair = await person({ firstName: 'Carla', lastName: 'Chair' });
    const author = await person({ firstName: 'Ada', lastName: 'Author' });
    const reviewer = await person({ firstName: 'Rae', lastName: 'Viewer' });
    const second = await person({ firstName: 'Sam', lastName: 'Second' });
    const created = await as(chair.token)
      .post('/conferences', {
        acronym,
        title: 'International Conference X 2027',
        startDate: '2027-06-01',
        endDate: '2027-06-03',
      })
      .expect(201);
    const conferenceId = created.body.id as string;
    // Acceptances can't be sent without the registration link.
    await as(chair.token)
      .patch(`/conferences/${conferenceId}`, {
        registrationUrl: 'https://icx.example.org/register',
        registrationDeadline: '2027-02-28',
      })
      .expect(200);
    const admin = await superAdmin();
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
        title: 'Graph networks for protein folding',
        abstract: 'We show that graph networks fold proteins.',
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
    const submissionId = paper.body.id as string;
    // Through screening: under review.
    await t.db.query(
      `update submissions set outcome = 'plagiarism_clear' where id = $1`,
      [submissionId],
    );

    const invite = async (who: TestUser & { token: string }) => {
      const res = await as(chair.token)
        .post(`/conferences/${conferenceId}/members`, { email: who.email })
        .expect(201);
      return res.body.member.id as string;
    };
    const reviewerMember = await invite(reviewer);
    await as(reviewer.token)
      .post(`/invitations/${reviewerMember}/accept`)
      .expect(200);
    const secondMember = await invite(second);

    await t.sendQueuedEmails();
    t.outbox().length = 0;
    return {
      chair,
      author,
      reviewer,
      second,
      conferenceId,
      submissionId,
      reviewerMember,
      secondMember,
    };
  }

  describe('GET /me/review-assignments/rows', () => {
    it('filters, sorts, counts and pages my reviews on the server', async () => {
      const s = await setup();
      // Five more papers; the reviewer holds six: respond, overdue, draft, todo, sent, declined.
      const ids: string[] = [s.submissionId];
      for (let i = 2; i <= 6; i++) {
        const res = await as(s.author.token)
          .post(`/conferences/${s.conferenceId}/submissions`, {
            title: `Paper number ${i}`,
            abstract: 'Abstract.',
            keywords: ['kw' + i],
            authors: [
              {
                name: 'Ada Author',
                email: s.author.email,
                corresponding: true,
                affiliation: 'Test University',
                city: 'Pune',
                country: 'India',
              },
            ],
          })
          .expect(201);
        ids.push(res.body.id as string);
      }
      const states = [
        ['assigned', null, null],
        ['accepted', '2020-01-01', null],
        ['accepted', '2999-01-01', 'draft'],
        ['accepted', '2999-02-01', null],
        ['submitted', '2999-01-01', 'submitted'],
        ['declined', null, null],
      ] as const;
      for (let i = 0; i < states.length; i++) {
        const [status, due, review] = states[i];
        const row = await t.db.query<{ id: string }>(
          `insert into review_assignments (submission_id, reviewer_id, status, due_at)
           values ($1, $2, $3, $4) returning id`,
          [ids[i], s.reviewer.id, status, due],
        );
        if (review) {
          await t.db.query(
            `insert into reviews (assignment_id, submission_id, reviewer_id, status, score, confidence, recommendation, submitted_at)
             values ($1, $2, $3, $4, $5, $6, $7, $8)`,
            [
              row.rows[0].id,
              ids[i],
              s.reviewer.id,
              review,
              review === 'submitted' ? 4 : null,
              review === 'submitted' ? 'high' : null,
              review === 'submitted' ? 'accept' : null,
              review === 'submitted' ? new Date() : null,
            ],
          );
        }
      }
      const rows = (q = '') =>
        as(s.reviewer.token).get(
          `/me/review-assignments/rows?conferenceId=${s.conferenceId}${q}`,
        );
      const labels = (b: { rows: { paper: { paperId: string } }[] }) =>
        b.rows.map((r) => r.paper.paperId);

      const all = (await rows().expect(200)).body;
      // what needs me first: respond (ICX-1), overdue (2), draft (3), todo (4), sent (5); the declined one is not listed
      expect(labels(all)).toEqual([
        'ICX-1',
        'ICX-2',
        'ICX-3',
        'ICX-4',
        'ICX-5',
      ]);
      expect(all.total).toBe(5);
      expect(all.facets).toMatchObject({
        total: 5,
        declined: 1,
        accepted: 4,
        sent: 1,
        averageScore: 4,
        finished: false,
        counts: {
          respond: 1,
          overdue: 1,
          draft: 1,
          todo: 1,
          sent: 1,
          closed: 0,
        },
      });
      expect(
        all.facets.calendar.map((c: { paperId: string }) => c.paperId),
      ).toEqual(['ICX-2', 'ICX-3', 'ICX-4']);
      expect(all.next.paper.paperId).toBe('ICX-2');

      expect(labels((await rows('&tab=respond').expect(200)).body)).toEqual([
        'ICX-1',
      ]);
      expect(labels((await rows('&tab=todo').expect(200)).body)).toEqual([
        'ICX-2',
        'ICX-3',
        'ICX-4',
      ]);
      expect(labels((await rows('&tab=sent').expect(200)).body)).toEqual([
        'ICX-5',
      ]);
      // the Dashboard list: accepted only, soonest deadline inside a status
      expect(
        labels((await rows('&accepted=true&sort=statusdue').expect(200)).body),
      ).toEqual(['ICX-2', 'ICX-3', 'ICX-4', 'ICX-5']);
      // column filters and the cards' search
      expect(labels((await rows('&status=draft').expect(200)).body)).toEqual([
        'ICX-3',
      ]);
      expect(labels((await rows('&due=overdue').expect(200)).body)).toEqual([
        'ICX-2',
      ]);
      expect(labels((await rows('&score=scored').expect(200)).body)).toEqual([
        'ICX-5',
      ]);
      expect(labels((await rows('&score=none').expect(200)).body)).toEqual([
        'ICX-1',
        'ICX-2',
        'ICX-3',
        'ICX-4',
      ]);
      expect(labels((await rows('&search=kw4').expect(200)).body)).toEqual([
        'ICX-4',
      ]);
      expect(labels((await rows('&id=icx-3').expect(200)).body)).toEqual([
        'ICX-3',
      ]);
      expect(labels((await rows('&paperNo=3').expect(200)).body)).toEqual([
        'ICX-3',
      ]);
      // a table column sort (due ascending, the one with no date last) and paging
      expect(
        labels((await rows('&sort=due&dir=desc').expect(200)).body),
      ).toEqual(['ICX-4', 'ICX-3', 'ICX-5', 'ICX-2', 'ICX-1']);
      const p1 = (await rows('&limit=2').expect(200)).body;
      expect(labels(p1)).toEqual(['ICX-1', 'ICX-2']);
      expect(p1.total).toBe(5);
      expect(
        labels((await rows('&limit=2&offset=4').expect(200)).body),
      ).toEqual(['ICX-5']);
      // the row is the full assignment
      expect(p1.rows[0]).toMatchObject({
        status: 'assigned',
        can: { respond: true },
      });
      await rows('&sort=nope').expect(400);
      await rows('&tab=nope').expect(400);
      // someone with no papers there gets an empty list; an unknown conference is 404
      expect(
        (
          await as(s.author.token)
            .get(`/me/review-assignments/rows?conferenceId=${s.conferenceId}`)
            .expect(200)
        ).body.rows,
      ).toEqual([]);
      await as(s.reviewer.token)
        .get(
          '/me/review-assignments/rows?conferenceId=00000000-0000-4000-8000-000000000000',
        )
        .expect(404);
    });
  });

  const form = {
    score: 4,
    confidence: 'high',
    recommendation: 'accept',
    commentsToAuthor: 'Clear and convincing.',
    commentsToChair: 'Strong paper.',
    answers: {
      'f-summary': 'A clear paper.',
      'f-originality': 4,
      'f-technical': 4,
      'f-clarity': 4,
      'f-relevance': 4,
      'f-score': 4,
      'f-confidence': 'High',
    },
  };

  describe('assigning', () => {
    it('holds the email for a bulk assignment and then sends ONE email that lists every paper', async () => {
      const s = await setup();
      const ids = [s.submissionId];
      const paper = await as(s.author.token)
        .post(`/conferences/${s.conferenceId}/submissions`, {
          title: 'Second paper on quantum dots',
          abstract: 'Abstract.',
          keywords: ['qd'],
          authors: [
            {
              name: 'Ada Author',
              email: s.author.email,
              corresponding: true,
              affiliation: 'Test University',
              city: 'Pune',
              country: 'India',
            },
          ],
        })
        .expect(201);
      ids.push(paper.body.id as string);
      await t.db.query(
        `update submissions set outcome = 'plagiarism_clear' where id = $1`,
        [paper.body.id],
      );
      for (const id of ids) {
        await as(s.chair.token)
          .post(`/submissions/${id}/assignments`, {
            memberIds: [s.reviewerMember],
            dueDate: '2027-04-30',
            holdEmail: true,
          })
          .expect(200);
      }
      // The papers are assigned (and the bell rings) but no email went out yet.
      expect(await emailsTo(s.reviewer.email)).toEqual([]);
      expect(await bell(s.reviewer.id)).toEqual([
        'review_assigned',
        'review_assigned',
      ]);

      const notify = await as(s.chair.token)
        .post(`/conferences/${s.conferenceId}/review-assignments/notify`, {
          memberId: s.reviewerMember,
          submissionIds: ids,
        })
        .expect(200);
      expect(notify.body).toEqual({ queued: 1, papers: 2 });
      await t.sendQueuedEmails();
      expect(await emailsTo(s.reviewer.email)).toEqual(['reviewAssignment']);
      const mail = t.outbox().filter((m) => m.to === s.reviewer.email);
      expect(mail).toHaveLength(1);
      expect(mail[0]!.text).toContain('Graph networks for protein folding');
      expect(mail[0]!.text).toContain('Second paper on quantum dots');
      expect(mail[0]!.text).toContain('30 Apr 2027');

      // Nothing is sent for a reviewer who holds none of the papers; a non-chair is refused.
      const none = await as(s.chair.token).post(
        `/conferences/${s.conferenceId}/review-assignments/notify`,
        {
          memberId: s.secondMember,
          submissionIds: ids,
        },
      );
      expect([404, 200]).toContain(none.status);
      if (none.status === 200) {
        expect(none.body).toEqual({ queued: 0, papers: 0 });
      }
      await as(s.author.token)
        .post(`/conferences/${s.conferenceId}/review-assignments/notify`, {
          memberId: s.reviewerMember,
          submissionIds: ids,
        })
        .expect((res) => {
          if (![403, 404].includes(res.status)) {
            throw new Error(`expected 403/404, got ${res.status}`);
          }
        });
    });

    it('gives the paper to active reviewers now and queues it for invited ones', async () => {
      const s = await setup();
      const res = await as(s.chair.token)
        .post(`/submissions/${s.submissionId}/assignments`, {
          memberIds: [s.reviewerMember, s.secondMember],
          dueDate: '2027-04-30',
        })
        .expect(200);
      expect(res.body.view).toBe('chair');
      expect(res.body.assignments).toHaveLength(1);
      expect(res.body.assignments[0]).toMatchObject({
        status: 'accepted',
        byChair: false,
        reviewer: { userId: s.reviewer.id, name: 'Rae Viewer' },
        dueAt: '2027-04-30T23:59:59.000Z',
        review: null,
      });
      expect(res.body.pending).toHaveLength(1);
      expect(res.body.pending[0]).toMatchObject({
        memberId: s.secondMember,
        name: 'Sam Second',
      });
      expect(await emailsTo(s.reviewer.email)).toEqual(['reviewAssignment']);
      expect(await bell(s.reviewer.id)).toEqual(['review_assigned']);

      // The invited reviewer gets the paper when they join the committee.
      await as(s.second.token)
        .post(`/invitations/${s.secondMember}/accept`)
        .expect(200);
      const after = await as(s.chair.token)
        .get(`/submissions/${s.submissionId}/reviews`)
        .expect(200);
      expect(after.body.pending).toHaveLength(0);
      expect(
        after.body.assignments.map(
          (a: { reviewer: { userId: string } }) => a.reviewer.userId,
        ),
      ).toEqual(expect.arrayContaining([s.reviewer.id, s.second.id]));
    });

    it('refuses authors, outsiders and non-chairs', async () => {
      const s = await setup();
      await as(s.reviewer.token)
        .post(`/submissions/${s.submissionId}/assignments`, {
          memberIds: [s.reviewerMember],
        })
        .expect(404);
      await as(s.chair.token)
        .post(`/submissions/${s.submissionId}/assignments`, {
          memberIds: ['00000000-0000-4000-8000-000000000000'],
        })
        .expect(400);

      // An author can't review their own paper.
      const authorMember = await as(s.chair.token)
        .post(`/conferences/${s.conferenceId}/members`, {
          email: s.author.email,
        })
        .expect(201);
      await as(s.author.token)
        .post(`/invitations/${authorMember.body.member.id}/accept`)
        .expect(200);
      const res = await as(s.chair.token)
        .post(`/submissions/${s.submissionId}/assignments`, {
          memberIds: [authorMember.body.member.id],
        })
        .expect(422);
      expect(res.body.message).toMatch(/author of this paper/);
    });

    it('refuses a reviewer on the same email domain as an author when no institution is known, but not two webmail users', async () => {
      const s = await setup();
      const domain = s.author.email.split('@')[1];
      const colleague = await person({
        firstName: 'Cora',
        lastName: 'Colleague',
        email: `cora@${domain}`,
      });
      const member = await as(s.chair.token)
        .post(`/conferences/${s.conferenceId}/members`, {
          email: colleague.email,
        })
        .expect(201);
      await as(colleague.token)
        .post(`/invitations/${member.body.member.id}/accept`)
        .expect(200);
      const res = await as(s.chair.token)
        .post(`/submissions/${s.submissionId}/assignments`, {
          memberIds: [member.body.member.id],
        })
        .expect(422);
      expect(res.body.message).toMatch(/same email domain/);
      // The reviewer from another institution is still fine.
      await as(s.chair.token)
        .post(`/submissions/${s.submissionId}/assignments`, {
          memberIds: [s.reviewerMember],
        })
        .expect(200);
    });

    it('compares the institutions people gave: a shared company email domain is not the same institution', async () => {
      // The reported case: the paper lists two co-authors without an account on the organiser's domain,
      // each with their own institution; the reviewer is on the same domain but at another institution.
      const s = await setup();
      // Rows as in the reported database: co-authors without an account (user_id null), each with the institution typed for them.
      await t.db.query(
        `insert into submission_authors (submission_id, position, name, email, affiliation, country, is_corresponding)
         values ($1, 1, 'Jatin Gohel', 'jatin@gr-conferences.example', 'Navgujarat, Gujarat, India', 'India', false),
                ($1, 2, 'Shivam Vakil', 'shivam@gr-conferences.example', 'Delhi University, Delhi, India', 'India', false)`,
        [s.submissionId],
      );
      const reviewerAt = async (
        first: string,
        email: string,
        affiliation: string | null,
        accept: boolean,
      ) => {
        const who = await person({
          firstName: first,
          lastName: 'Reviewer',
          email,
        });
        await t.db.query('update profiles set affiliation = $2 where id = $1', [
          who.id,
          affiliation,
        ]);
        const member = await as(s.chair.token)
          .post(`/conferences/${s.conferenceId}/members`, { email })
          .expect(201);
        if (accept) {
          await as(who.token)
            .post(`/invitations/${member.body.member.id}/accept`)
            .expect(200);
        }
        return member.body.member.id as string;
      };
      const assign = (memberId: string) =>
        as(s.chair.token).post(`/submissions/${s.submissionId}/assignments`, {
          memberIds: [memberId],
        });

      // Same domain, other institution: allowed, while invited (queued) and once active.
      const gaurav = await reviewerAt(
        'Gaurav',
        'gaurav@gr-conferences.example',
        'ETH Zurich',
        false,
      );
      await assign(gaurav).expect(200);
      const active = await reviewerAt(
        'Gita',
        'gita@gr-conferences.example',
        'ETH Zurich',
        true,
      );
      await assign(active).expect(200);

      // Same institution as a co-author, typed without the place and on another domain: refused.
      const priya = await reviewerAt(
        'Priya',
        'priya@du.example',
        'Delhi University',
        true,
      );
      const same = await assign(priya).expect(422);
      expect(same.body.message).toMatch(
        /same institution as an author of this paper \(Shivam Vakil, Delhi University, Delhi, India\)/,
      );

      // No institution on the reviewer's profile: the email domain decides, and says so.
      const noAff = await reviewerAt(
        'Nina',
        'nina@gr-conferences.example',
        null,
        true,
      );
      const byDomain = await assign(noAff).expect(422);
      expect(byDomain.body.message).toMatch(
        /same email domain as an author of this paper \(Jatin Gohel/,
      );
    });

    it('takes a paper back from a reviewer, who is told', async () => {
      const s = await setup();
      const res = await as(s.chair.token)
        .post(`/submissions/${s.submissionId}/assignments`, {
          memberIds: [s.reviewerMember],
        })
        .expect(200);
      const assignmentId = res.body.assignments[0].id as string;
      const removed = await as(s.chair.token)
        .delete(`/assignments/${assignmentId}`)
        .expect(200);
      expect(removed.body.assignments[0].status).toBe('removed');
      expect(removed.body.summary).toMatchObject({ assigned: 0 });
      expect(await emailsTo(s.reviewer.email)).toEqual([
        'reviewAssignment',
        'assignmentRemoved',
      ]);
      // The reviewer no longer sees the paper.
      await as(s.reviewer.token)
        .get(`/assignments/${assignmentId}`)
        .expect(404);
      // Given again: back to assigned.
      const again = await as(s.chair.token)
        .post(`/submissions/${s.submissionId}/assignments`, {
          memberIds: [s.reviewerMember],
        })
        .expect(200);
      expect(again.body.assignments[0]).toMatchObject({
        id: assignmentId,
        status: 'accepted',
      });
    });
  });

  describe('reviewing', () => {
    async function assigned() {
      const s = await setup();
      const res = await as(s.chair.token)
        .post(`/submissions/${s.submissionId}/assignments`, {
          memberIds: [s.reviewerMember],
        })
        .expect(200);
      return { ...s, assignmentId: res.body.assignments[0].id as string };
    }

    it('gives the paper as already accepted, and a decline needs a reason', async () => {
      const s = await assigned();
      const mine = await as(s.reviewer.token)
        .get('/me/review-assignments')
        .expect(200);
      expect(mine.body[0]).toMatchObject({
        status: 'accepted',
        can: { respond: true },
      });
      await as(s.reviewer.token)
        .post(`/assignments/${s.assignmentId}/respond`, { accept: false })
        .expect(400);
      await as(s.reviewer.token)
        .post(`/assignments/${s.assignmentId}/respond`, {
          accept: false,
          reason: '   ',
        })
        .expect(400);
      // accepting again is harmless
      await as(s.reviewer.token)
        .post(`/assignments/${s.assignmentId}/respond`, { accept: true })
        .expect(200);
      const res = await as(s.reviewer.token)
        .post(`/assignments/${s.assignmentId}/respond`, {
          accept: false,
          reason: 'Outside my area',
        })
        .expect(200);
      expect(res.body).toMatchObject({
        status: 'declined',
        declineReason: 'Outside my area',
      });
      expect(await bell(s.chair.id)).toEqual(['assignment_declined']);
    });

    it('lets the reviewer decline with a reason, and tells the chairs', async () => {
      const s = await assigned();
      const res = await as(s.reviewer.token)
        .post(`/assignments/${s.assignmentId}/respond`, {
          accept: false,
          reason: 'Conflict of interest',
        })
        .expect(200);
      expect(res.body).toMatchObject({
        status: 'declined',
        declineReason: 'Conflict of interest',
        can: { respond: false, review: false },
      });
      expect(await bell(s.chair.id)).toEqual(['assignment_declined']);
      await as(s.reviewer.token)
        .post(`/assignments/${s.assignmentId}/respond`, { accept: true })
        .expect(404);
    });

    it('saves drafts, sends the review once with its emails, and allows corrections until the decision', async () => {
      const s = await assigned();
      await as(s.reviewer.token)
        .post(`/assignments/${s.assignmentId}/respond`, { accept: true })
        .expect(200);

      const queue = await as(s.reviewer.token)
        .get('/me/review-assignments')
        .expect(200);
      expect(queue.body).toHaveLength(1);
      expect(queue.body[0]).toMatchObject({
        id: s.assignmentId,
        status: 'accepted',
        can: { respond: true, review: true },
        paper: {
          paperId: 'ICX-1',
          title: 'Graph networks for protein folding',
        },
      });

      const draft = await as(s.reviewer.token)
        .put(`/assignments/${s.assignmentId}/review`, {
          ...form,
          submit: false,
        })
        .expect(200);
      expect(draft.body).toMatchObject({
        firstSubmit: false,
        status: 'accepted',
        review: { status: 'draft', score: 4 },
      });
      expect(await emailsTo(s.reviewer.email)).toEqual(['reviewAssignment']);

      const sent = await as(s.reviewer.token)
        .put(`/assignments/${s.assignmentId}/review`, { ...form, submit: true })
        .expect(200);
      expect(sent.body).toMatchObject({
        firstSubmit: true,
        status: 'submitted',
        review: { status: 'submitted', commentsToChair: 'Strong paper.' },
      });
      expect(await emailsTo(s.reviewer.email)).toEqual([
        'reviewAssignment',
        'reviewThanks',
      ]);
      expect(await emailsTo(s.chair.email)).toEqual([
        'chairDecisionReady',
        'reviewSubmittedChair',
      ]);
      expect(await bell(s.chair.id)).toEqual(['review_submitted']);

      // A draft never takes a sent review back; a correction is sent again without new emails.
      const ignored = await as(s.reviewer.token)
        .put(`/assignments/${s.assignmentId}/review`, {
          score: 1,
          submit: false,
        })
        .expect(200);
      expect(ignored.body.review).toMatchObject({
        status: 'submitted',
        score: 4,
      });
      await as(s.reviewer.token)
        .put(`/assignments/${s.assignmentId}/review`, {
          ...form,
          score: 5,
          submit: true,
        })
        .expect(200)
        .expect((r) => expect(r.body.firstSubmit).toBe(false));
      expect(await emailsTo(s.reviewer.email)).toHaveLength(2);

      // After a decision the review is locked.
      await t.db.query(
        `update submissions set outcome = 'accept' where id = $1`,
        [s.submissionId],
      );
      const locked = await as(s.reviewer.token)
        .put(`/assignments/${s.assignmentId}/review`, { ...form, submit: true })
        .expect(422);
      expect(locked.body.message).toMatch(/already has a decision/);
    });

    it('refuses to send a review that leaves required questions unanswered', async () => {
      const s = await assigned();
      const res = await as(s.reviewer.token)
        .put(`/assignments/${s.assignmentId}/review`, {
          ...form,
          answers: { 'f-summary': '  ' },
          submit: true,
        })
        .expect(400);
      expect(res.body.message).toMatch(/required question/);
      // A draft with the same gaps is fine.
      await as(s.reviewer.token)
        .put(`/assignments/${s.assignmentId}/review`, {
          ...form,
          answers: {},
          submit: false,
        })
        .expect(200);
    });

    it("gives the reviewer the conference's own review form and instructions, and the decision only once it was sent", async () => {
      const s = await assigned();
      // Standard form until the chair saves its own (kept in the chair-only settings).
      const standard = await as(s.reviewer.token)
        .get(`/assignments/${s.assignmentId}/review-form`)
        .expect(200);
      expect(standard.body).toEqual({
        form: null,
        instructions: { text: '', mode: 'html', pdf: null },
        decision: null,
        hiddenFields: [],
        lockedReason: null,
        round: 1,
        paperVersion: null,
        previousRounds: [],
      });
      await as(s.chair.token)
        .patch(`/conferences/${s.conferenceId}/settings`, {
          settings: {
            reviewForm: {
              sections: [{ id: 's1', title: 'Quality', fields: [] }],
            },
            reviewInstructions: {
              text: '<p>Be kind.</p>',
              mode: 'pdf',
              pdf: {
                path: 'conferences/x/instructions.pdf',
                name: 'How to review.pdf',
              },
            },
          },
        })
        .expect(200);
      const own = await as(s.reviewer.token)
        .get(`/assignments/${s.assignmentId}/review-form`)
        .expect(200);
      expect(own.body.form.sections).toHaveLength(1);
      expect(own.body.instructions).toEqual({
        text: '<p>Be kind.</p>',
        mode: 'pdf',
        pdf: {
          path: 'conferences/x/instructions.pdf',
          name: 'How to review.pdf',
        },
      });
      // The chair reads the same; the author and another reviewer do not.
      await as(s.chair.token)
        .get(`/assignments/${s.assignmentId}/review-form`)
        .expect(200);
      await as(s.author.token)
        .get(`/assignments/${s.assignmentId}/review-form`)
        .expect(404);
      await as(s.second.token)
        .get(`/assignments/${s.assignmentId}/review-form`)
        .expect(404);

      // A recorded decision stays hidden from the reviewer until it is sent to the authors.
      const types = await as(s.chair.token)
        .get(`/conferences/${s.conferenceId}/decision-types`)
        .expect(200);
      const accept = types.body.find(
        (d: { outcome: string }) => d.outcome === 'accept',
      );
      await as(s.chair.token)
        .post(`/submissions/${s.submissionId}/decision`, {
          decisionTypeId: accept.id,
        })
        .expect(200);
      const unsent = await as(s.reviewer.token)
        .get(`/assignments/${s.assignmentId}/review-form`)
        .expect(200);
      expect(unsent.body.decision).toBeNull();
      await as(s.chair.token)
        .post(`/submissions/${s.submissionId}/decision/notify`)
        .expect(200);
      const sent = await as(s.reviewer.token)
        .get(`/assignments/${s.assignmentId}/review-form`)
        .expect(200);
      expect(sent.body.decision).toEqual({
        outcome: 'accept',
        label: accept.label,
        color: accept.color,
      });
    });

    it('lets a reviewer ask for more time, a chair answers, and both are told', async () => {
      const s = await setup();
      // The chair gave this reviewer until 30 April 2099.
      const res = await as(s.chair.token)
        .post(`/submissions/${s.submissionId}/assignments`, {
          memberIds: [s.reviewerMember],
          dueDate: '2099-04-30',
        })
        .expect(200);
      const assignmentId = res.body.assignments[0].id as string;
      const ask = (token: string, body: object) =>
        as(token).post(`/assignments/${assignmentId}/extension-request`, body);

      // Nothing asked yet.
      const before = await as(s.reviewer.token)
        .get('/me/review-assignments')
        .expect(200);
      expect(before.body[0].extension).toBeNull();

      // The date must be after the current deadline, and not in the past.
      await ask(s.reviewer.token, { date: '2099-04-30' }).expect(422);
      await ask(s.reviewer.token, { date: '2001-01-01' }).expect(422);
      await ask(s.reviewer.token, { date: 'tomorrow' }).expect(400);
      // Only the assignment's own reviewer may ask.
      await ask(s.second.token, { date: '2099-05-10' }).expect(404);
      await ask(s.author.token, { date: '2099-05-10' }).expect(404);

      const asked = await ask(s.reviewer.token, {
        date: '2099-05-10',
        reason: 'Travelling for a week.',
      }).expect(200);
      expect(asked.body.extension).toMatchObject({
        date: '2099-05-10',
        reason: 'Travelling for a week.',
        status: 'pending',
        note: null,
        decidedAt: null,
      });
      expect(asked.body.dueAt).toMatch(/^2099-04-30/); // unchanged until a chair approves
      // One request may wait at a time.
      const again = await ask(s.reviewer.token, { date: '2099-05-12' }).expect(
        422,
      );
      expect(again.body.message).toMatch(/already have a request/);

      // The chair is told (bell and email) and sees the request on the review board.
      expect(await bell(s.chair.id)).toContain('extension_request');
      await t.sendQueuedEmails();
      expect(
        t
          .outbox()
          .some(
            (m) =>
              m.to === s.chair.email && /More time asked for/.test(m.subject),
          ),
      ).toBe(true);
      const board = await as(s.chair.token)
        .get(`/conferences/${s.conferenceId}/review-board`)
        .expect(200);
      const onBoard = board.body.papers
        .flatMap((p: { assignments: { id: string }[] }) => p.assignments)
        .find((a: { id: string }) => a.id === assignmentId);
      expect(onBoard.extension).toMatchObject({
        status: 'pending',
        date: '2099-05-10',
      });
      const extensionId = onBoard.extension.id as string;

      // Only a chair answers; the reviewer cannot approve their own request.
      const decide = (token: string, body: object) =>
        as(token).post(`/extension-requests/${extensionId}/decision`, body);
      await decide(s.reviewer.token, { approve: true }).expect(404);
      await decide(s.author.token, { approve: true }).expect(404);
      await as(s.chair.token)
        .post(
          '/extension-requests/00000000-0000-4000-8000-000000000000/decision',
          { approve: true },
        )
        .expect(404);

      // Declined: the deadline stays, the reviewer is told with the note, and may ask again.
      const declined = await decide(s.chair.token, {
        approve: false,
        note: 'The committee meets on 5 May.',
      }).expect(200);
      expect(declined.body.extension).toMatchObject({
        status: 'declined',
        note: 'The committee meets on 5 May.',
      });
      expect(declined.body.dueAt).toMatch(/^2099-04-30/);
      await decide(s.chair.token, { approve: true }).expect(422); // already answered
      expect(await bell(s.reviewer.id)).toContain('extension_decision');
      await t.sendQueuedEmails();
      expect(
        t
          .outbox()
          .some(
            (m) =>
              m.to === s.reviewer.email &&
              /More time for .* was not approved/.test(m.subject),
          ),
      ).toBe(true);

      // A second request, approved: the deadline moves to the date asked for.
      await ask(s.reviewer.token, { date: '2099-05-03' }).expect(200);
      const second = await as(s.reviewer.token)
        .get('/me/review-assignments')
        .expect(200);
      const secondId = second.body[0].extension.id as string;
      expect(second.body[0].extension.status).toBe('pending');
      const approved = await as(s.chair.token)
        .post(`/extension-requests/${secondId}/decision`, { approve: true })
        .expect(200);
      expect(approved.body.extension.status).toBe('approved');
      expect(approved.body.dueAt).toMatch(/^2099-05-03/);
      const mine = await as(s.reviewer.token)
        .get('/me/review-assignments')
        .expect(200);
      expect(mine.body[0].dueAt).toMatch(/^2099-05-03/);
      await t.sendQueuedEmails();
      expect(
        t
          .outbox()
          .some(
            (m) =>
              m.to === s.reviewer.email &&
              /Your review deadline is extended to/.test(m.subject),
          ),
      ).toBe(true);

      // The new deadline counts for the next request.
      await ask(s.reviewer.token, { date: '2099-05-03' }).expect(422);

      // Once the review is sent there is nothing left to move.
      await as(s.reviewer.token)
        .put(`/assignments/${assignmentId}/review`, { ...form, submit: true })
        .expect(200);
      await ask(s.reviewer.token, { date: '2099-06-01' }).expect(422);
    });

    it('lets a chair remind or write to a reviewer, who is told by bell and email', async () => {
      const s = await setup();
      const res = await as(s.chair.token)
        .post(`/submissions/${s.submissionId}/assignments`, {
          memberIds: [s.reviewerMember],
          dueDate: '2099-04-30',
        })
        .expect(200);
      const assignmentId = res.body.assignments[0].id as string;
      t.outbox().length = 0;

      await as(s.chair.token)
        .post(`/assignments/${assignmentId}/remind`, { note: 'Please hurry' })
        .expect(204);
      await as(s.chair.token)
        .post(`/assignments/${assignmentId}/message`, {
          message: 'Can you focus on the proofs?',
        })
        .expect(204);
      expect(await bell(s.reviewer.id)).toEqual(
        expect.arrayContaining(['review_reminder', 'reviewer_message']),
      );
      await t.sendQueuedEmails();
      const mails = t.outbox().filter((m) => m.to === s.reviewer.email);
      expect(mails.some((m) => /A note from .* about/.test(m.subject))).toBe(
        true,
      );
      expect(
        mails.some((m) => /Question from the chair about/.test(m.subject)),
      ).toBe(true);
      const logged = await t.db.query<{ template_key: string }>(
        `select template_key from email_log where lower(to_email) = lower($1)
          and template_key in ('reviewerPersonalReminder', 'chairMessageReviewer')`,
        [s.reviewer.email],
      );
      expect(logged.rows).toHaveLength(2);

      // An empty message, outsiders and authors are refused.
      await as(s.chair.token)
        .post(`/assignments/${assignmentId}/message`, { message: '  ' })
        .expect(400);
      await as(s.author.token)
        .post(`/assignments/${assignmentId}/remind`, {})
        .expect(404);
      await as(s.reviewer.token)
        .post(`/assignments/${assignmentId}/remind`, {})
        .expect(404);

      // Once the review is sent there is nothing left to remind.
      await as(s.reviewer.token)
        .put(`/assignments/${assignmentId}/review`, { ...form, submit: true })
        .expect(200);
      await as(s.chair.token)
        .post(`/assignments/${assignmentId}/remind`, {})
        .expect(422);
    });

    it('keeps reviews from authors and other reviewers', async () => {
      const s = await assigned();
      await as(s.author.token)
        .get(`/assignments/${s.assignmentId}`)
        .expect(404);
      await as(s.author.token)
        .put(`/assignments/${s.assignmentId}/review`, { ...form, submit: true })
        .expect(404);
      const authorView = await as(s.author.token)
        .get(`/submissions/${s.submissionId}/reviews`)
        .expect(200);
      expect(authorView.body).toMatchObject({
        view: 'author',
        assignments: [],
        authorReviews: [],
      });
      const reviewerView = await as(s.reviewer.token)
        .get(`/submissions/${s.submissionId}/reviews`)
        .expect(200);
      expect(reviewerView.body.view).toBe('reviewer');
      expect(reviewerView.body.assignments).toHaveLength(1);
    });
  });

  describe('chairs and reviews', () => {
    async function reviewed() {
      const s = await setup();
      const res = await as(s.chair.token)
        .post(`/submissions/${s.submissionId}/assignments`, {
          memberIds: [s.reviewerMember],
        })
        .expect(200);
      const assignmentId = res.body.assignments[0].id as string;
      const sent = await as(s.reviewer.token)
        .put(`/assignments/${assignmentId}/review`, { ...form, submit: true })
        .expect(200);
      return { ...s, assignmentId, reviewId: sent.body.review.id as string };
    }

    it('edits a sent review and tells the reviewer', async () => {
      const s = await reviewed();
      const res = await as(s.chair.token)
        .put(`/reviews/${s.reviewId}`, { ...form, score: 3 })
        .expect(200);
      expect(res.body.review).toMatchObject({ score: 3 });
      expect(res.body.review.editedByChairAt).not.toBeNull();
      expect(await bell(s.reviewer.id)).toEqual([
        'review_assigned',
        'review_edited',
      ]);
      expect(await emailsTo(s.reviewer.email)).toContain('reviewEditedByChair');
      await as(s.reviewer.token)
        .put(`/reviews/${s.reviewId}`, form)
        .expect(403);
    });

    describe('added on behalf of a reviewer', () => {
      async function waiting() {
        const s = await setup();
        const res = await as(s.chair.token)
          .post(`/submissions/${s.submissionId}/assignments`, {
            memberIds: [s.reviewerMember],
          })
          .expect(200);
        const assignmentId = res.body.assignments[0].id as string;
        const add = (token: string, body: object = {}) =>
          as(token).put(`/assignments/${assignmentId}/review-on-behalf`, {
            ...form,
            ...body,
          });
        return { ...s, assignmentId, add };
      }

      it("saves it as the reviewer's own, marked, and tells them", async () => {
        const s = await waiting();
        const res = await s.add(s.chair.token).expect(200);
        // The reviewer hadn't accepted yet: the paper no longer waits for them.
        expect(res.body).toMatchObject({
          id: s.assignmentId,
          status: 'submitted',
          byChair: false,
          reviewer: { userId: s.reviewer.id },
          review: { status: 'submitted', enteredByChair: true },
        });
        expect(res.body.respondedAt).not.toBeNull();
        const { rows } = await t.db.query(
          `select reviewer_id, entered_by from reviews where assignment_id = $1`,
          [s.assignmentId],
        );
        expect(rows).toEqual([
          { reviewer_id: s.reviewer.id, entered_by: s.chair.id },
        ]);
        // No extra reviewer on the paper.
        const all = await as(s.chair.token)
          .get(`/submissions/${s.submissionId}/reviews`)
          .expect(200);
        expect(all.body.assignments).toHaveLength(1);
        expect(await bell(s.reviewer.id)).toEqual([
          'review_assigned',
          'review_edited',
        ]);
        expect(await emailsTo(s.reviewer.email)).toContain(
          'reviewAddedByChair',
        );
        // The reviewer can correct it while the paper is undecided; the mark stays.
        const fixed = await as(s.reviewer.token)
          .put(`/assignments/${s.assignmentId}/review`, {
            ...form,
            score: 2,
            submit: true,
          })
          .expect(200);
        expect(fixed.body.review).toMatchObject({
          score: 2,
          enteredByChair: true,
        });
        // The reviewer's review is theirs now: it is edited, not added again.
        await s.add(s.chair.token).expect(409);
      });

      it("replaces the reviewer's draft only when told to", async () => {
        const s = await waiting();
        await as(s.reviewer.token)
          .post(`/assignments/${s.assignmentId}/respond`, { accept: true })
          .expect(200);
        await as(s.reviewer.token)
          .put(`/assignments/${s.assignmentId}/review`, {
            ...form,
            score: 1,
            submit: false,
          })
          .expect(200);
        const refused = await s.add(s.chair.token).expect(409);
        expect(refused.body.code).toBe('REVIEW_DRAFT_EXISTS');
        const done = await s
          .add(s.chair.token, { score: 5, replaceDraft: true })
          .expect(200);
        expect(done.body.review).toMatchObject({ score: 5 });
      });

      it('is for chairs, needs every required answer, and keeps a sent review', async () => {
        const s = await waiting();
        await s.add(s.reviewer.token).expect(403);
        await s.add(s.author.token).expect(403);
        await s.add((await person()).token).expect(404);
        await s.add(s.chair.token, { answers: {} }).expect(400);
        await as(s.reviewer.token)
          .put(`/assignments/${s.assignmentId}/review`, {
            ...form,
            submit: true,
          })
          .expect(200);
        const late = await s
          .add(s.chair.token, { replaceDraft: true })
          .expect(409);
        expect(late.body.code).toBe('CONFLICT');
      });

      it('refuses a reviewer taken off the paper and a withdrawn paper', async () => {
        const s = await waiting();
        await t.db.query(
          `update review_assignments set status = 'declined' where id = $1`,
          [s.assignmentId],
        );
        await s.add(s.chair.token).expect(422);
        await t.db.query(
          `update review_assignments set status = 'accepted' where id = $1`,
          [s.assignmentId],
        );
        await t.db.query(
          `update submissions set status = 'withdrawn' where id = $1`,
          [s.submissionId],
        );
        await s.add(s.chair.token).expect(422);
      });
    });

    describe('added for someone who is not on the paper', () => {
      const send = (
        s: Awaited<ReturnType<typeof setup>>,
        email: string,
        body: object = {},
        token = s.chair.token,
      ) =>
        as(token).post(`/submissions/${s.submissionId}/reviews-on-behalf`, {
          ...form,
          email,
          firstName: 'Nia',
          lastName: 'Newcomer',
          ...body,
        });
      const search = async (
        s: Awaited<ReturnType<typeof setup>>,
        q: string,
      ): Promise<{
        full: string | null;
        people: {
          email: string;
          name: string;
          onCommittee: boolean;
          blocked: string | null;
        }[];
      }> =>
        (
          await as(s.chair.token)
            .get(
              `/submissions/${s.submissionId}/reviewer-search?q=${encodeURIComponent(q)}`,
            )
            .expect(200)
        ).body;

      it('makes an account for a new person, assigns the paper and saves their review', async () => {
        const s = await setup();
        const res = await send(s, ' Nia.New@Example.org ').expect(200);
        expect(res.body).toMatchObject({
          status: 'submitted',
          byChair: false,
          reviewer: { name: 'Nia Newcomer', email: 'nia.new@example.org' },
          review: { status: 'submitted', enteredByChair: true },
        });
        const { rows } = await t.db.query(
          `select u.id, u.password_hash, u.email_verified_at, m.status, m.role
             from users u join conference_members m on m.user_id = u.id
            where u.email = 'nia.new@example.org'`,
        );
        expect(rows).toEqual([
          {
            id: res.body.reviewer.userId,
            password_hash: null,
            email_verified_at: null,
            status: 'invited',
            role: 'reviewer',
          },
        ]);
        expect(await emailsTo('nia.new@example.org')).toEqual([
          'reviewAddedNewAccount',
        ]);
        await t.sendQueuedEmails();
        const mail = t.outbox().at(-1)!;
        expect(mail.text).toContain('nia.new@example.org');
        expect(mail.text).toContain('/login');
        expect(mail.text).not.toContain('{{');

        // They set a password by email and can read their review.
        await http()
          .post(api('/auth/password/forgot'))
          .send({ email: 'nia.new@example.org' })
          .expect((r) => expect(r.status).toBeLessThan(300));
        const token = await t.tokenFor(res.body.reviewer.userId);
        const mine = await as(token)
          .get(`/submissions/${s.submissionId}/reviews`)
          .expect(200);
        expect(mine.body.assignments).toHaveLength(1);
        // A second review for the same person is refused.
        await send(s, 'nia.new@example.org').expect(409);
      });

      it('lets the new person claim the account by signing up, and shows the reviews of every conference', async () => {
        const one = await setup();
        const two = await setup('ICY 2027');
        const address = 'claire.claim@example.org';
        const a = await send(one, address, { firstName: 'Claire' }).expect(200);
        const b = await send(two, address, { firstName: 'Claire' }).expect(200);
        expect(b.body.reviewer.userId).toBe(a.body.reviewer.userId);

        // Signing up with the same address: no new account, a "set your password" link instead.
        await http()
          .post(api('/auth/register'))
          .send({
            email: address,
            password: 'a long secret phrase',
            firstName: 'Claire',
            lastName: 'Claim',
            affiliation: 'Claim University',
            country: 'India',
            termsVersion: '2026-10-01',
          })
          .expect(202);
        const mail = t.outbox().at(-1)!;
        expect(mail.to).toBe(address);
        expect(mail.subject).not.toMatch(/already/i);
        // The password typed on the form is not used until the address is proved.
        const early = await http()
          .post(api('/auth/sign-in'))
          .send({ email: address, password: 'a long secret phrase' });
        expect(early.status).toBeGreaterThanOrEqual(400);
        await http()
          .post(api('/auth/password/reset'))
          .send({
            token: linkToken(mail.text),
            password: 'a long secret phrase',
          })
          .expect(204);
        const { rows } = await t.db.query(
          `select count(*)::int as n from users where lower(email) = $1`,
          [address],
        );
        expect(rows).toEqual([{ n: 1 }]);
        await http()
          .post(api('/auth/sign-in'))
          .send({ email: address, password: 'a long secret phrase' })
          .expect(200);

        // The name the chair gave stays; the affiliation and country they typed are saved.
        const prof = await t.db.query(
          `select first_name, last_name, affiliation, country from profiles where id = $1`,
          [a.body.reviewer.userId],
        );
        expect(prof.rows).toEqual([
          {
            first_name: 'Claire',
            last_name: 'Newcomer',
            affiliation: 'Claim University',
            country: 'India',
          },
        ]);

        // Their own dashboard shows both conferences with their review in each.
        const token = await t.tokenFor(a.body.reviewer.userId);
        const dash = await as(token).get('/me/dashboard').expect(200);
        expect(
          dash.body.conferences
            .map((c: { conferenceId: string }) => c.conferenceId)
            .sort(),
        ).toEqual([one.conferenceId, two.conferenceId].sort());
        expect(dash.body.reviewerAssignments).toHaveLength(2);
        for (const c of [one, two]) {
          const rowsOf = await as(token)
            .get(`/me/review-assignments/rows?conferenceId=${c.conferenceId}`)
            .expect(200);
          expect(rowsOf.body.total).toBe(1);
        }
      });

      it('uses the account an address already has, and an invited reviewer', async () => {
        const s = await setup();
        const other = await person({ firstName: 'Olu', lastName: 'Outside' });
        const res = await send(s, other.email).expect(200);
        expect(res.body.reviewer).toMatchObject({
          userId: other.id,
          name: 'Olu Outside',
        });
        expect(await emailsTo(other.email)).toEqual(['reviewAddedByChair']);

        // The paper was waiting for the invited one: it doesn't any more.
        await as(s.chair.token)
          .post(`/submissions/${s.submissionId}/assignments`, {
            memberIds: [s.secondMember],
          })
          .expect(200);
        await send(s, s.second.email).expect(200);
        const all = await as(s.chair.token)
          .get(`/submissions/${s.submissionId}/reviews`)
          .expect(200);
        expect(all.body.pending).toEqual([]);
        expect(all.body.assignments).toHaveLength(2);
      });

      it("keeps a reviewer's draft unless told to replace it", async () => {
        const s = await setup();
        const given = await as(s.chair.token)
          .post(`/submissions/${s.submissionId}/assignments`, {
            memberIds: [s.reviewerMember],
          })
          .expect(200);
        await as(s.reviewer.token)
          .put(`/assignments/${given.body.assignments[0].id}/review`, {
            ...form,
            submit: false,
          })
          .expect(200);
        const refused = await send(s, s.reviewer.email).expect(409);
        expect(refused.body.code).toBe('REVIEW_DRAFT_EXISTS');
        const done = await send(s, s.reviewer.email, {
          replaceDraft: true,
        }).expect(200);
        expect(done.body.id).toBe(given.body.assignments[0].id);
      });

      it('refuses authors, the chair, other people and bad input, and leaves nothing behind', async () => {
        const s = await setup();
        await send(s, s.author.email).expect(422);
        await send(s, s.chair.email).expect(422);
        await send(s, 'not-an-email').expect(400);
        await send(s, 'fay@example.org', { firstName: ' ' }).expect(400);
        await send(s, 'fay@example.org', { answers: {} }).expect(400);
        await send(s, 'fay@example.org', {}, s.author.token).expect(403);
        await send(s, 'fay@example.org', {}, (await person()).token).expect(
          404,
        );
        const { rows } = await t.db.query(
          `select id from users where email = 'fay@example.org'`,
        );
        expect(rows).toEqual([]);
      });

      it('holds the number of reviewers per paper', async () => {
        const s = await setup();
        expect((await search(s, '')).full).toBeNull();
        let i = 0;
        while (!(await search(s, '')).full && i < 12) {
          await send(s, `filler${i++}@example.org`).expect(200);
        }
        expect(i).toBeGreaterThan(0);
        expect(i).toBeLessThan(12);
        await send(s, 'onemore@example.org').expect(422);
      });

      it('finds committee members by name, and anyone else only by the whole address', async () => {
        const s = await setup();
        const other = await person({ firstName: 'Olu', lastName: 'Outside' });
        expect((await search(s, 'rae vie')).people).toMatchObject([
          { email: s.reviewer.email, onCommittee: true, blocked: null },
        ]);
        expect((await search(s, 'olu outside')).people).toEqual([]);
        expect((await search(s, other.email.slice(0, -1))).people).toEqual([]);
        expect((await search(s, other.email)).people).toMatchObject([
          { name: 'Olu Outside', onCommittee: false, blocked: null },
        ]);
        expect((await search(s, s.author.email)).people).toMatchObject([
          { blocked: 'is an author of this paper' },
        ]);
        expect((await search(s, '%')).people).toEqual([]);
        await as(s.reviewer.token)
          .get(`/submissions/${s.submissionId}/reviewer-search?q=a`)
          .expect((r) => expect([403, 404]).toContain(r.status));
      });
    });

    it("writes the chair's own review, which counts", async () => {
      const s = await reviewed();
      const res = await as(s.chair.token)
        .put(`/submissions/${s.submissionId}/chair-review`, {
          ...form,
          score: 2,
        })
        .expect(200);
      expect(res.body).toMatchObject({
        byChair: true,
        status: 'submitted',
        review: { status: 'submitted', score: 2 },
      });
      const all = await as(s.chair.token)
        .get(`/submissions/${s.submissionId}/reviews`)
        .expect(200);
      expect(all.body.summary).toEqual({
        assigned: 2,
        submitted: 2,
        averageScore: 3,
        complete: true,
      });
    });

    it('sends the decision with the shared reviews, and "Decision changed" after a change', async () => {
      const s = await reviewed();
      // Nothing to send before a decision.
      await as(s.chair.token)
        .post(`/submissions/${s.submissionId}/decision/notify`)
        .expect(422);

      const types = await as(s.chair.token)
        .get(`/conferences/${s.conferenceId}/decision-types`)
        .expect(200);
      const accept = types.body.find(
        (d: { outcome: string }) => d.outcome === 'accept',
      );
      const reject = types.body.find(
        (d: { outcome: string }) => d.outcome === 'reject',
      );
      await as(s.chair.token)
        .post(`/submissions/${s.submissionId}/decision`, {
          decisionTypeId: accept.id,
        })
        .expect(200);
      // Authors don't see a decision until it is sent.
      const before = await as(s.author.token)
        .get(`/submissions/${s.submissionId}`)
        .expect(200);
      expect(before.body.outcome).toBe('no_decision');

      // (The registration link is optional for now: REQUIRE_REGISTRATION_LINK in decisions.service.ts.)
      const sent = await as(s.chair.token)
        .post(`/submissions/${s.submissionId}/decision/notify`, {
          note: 'Well done.',
          shareReviewIds: [s.reviewId],
        })
        .expect(200);
      expect(sent.body).toMatchObject({
        changed: false,
        submission: { notifiedOutcome: 'accept', decisionNote: 'Well done.' },
      });
      expect(sent.body.queued).toBe(2);
      expect(await emailsTo(s.author.email)).toEqual(['acceptance']);
      expect(await emailsTo(s.reviewer.email)).toContain(
        'finalDecisionReviewers',
      );
      expect(await bell(s.author.id)).toEqual(['decision']);

      const authorView = await as(s.author.token)
        .get(`/submissions/${s.submissionId}/reviews`)
        .expect(200);
      expect(authorView.body.authorReviews).toEqual([
        {
          reviewerNo: 1,
          score: 4,
          recommendation: 'accept',
          commentsToAuthor: 'Clear and convincing.',
          submittedAt: expect.any(String),
        },
      ]);
      await t.sendQueuedEmails();
      const acceptance = t.outbox().find((m) => m.to === s.author.email);
      expect(acceptance?.text).toContain('Clear and convincing.');
      expect(acceptance?.text).not.toContain('Strong paper.');
      // It tells the authors where and by when to register.
      expect(acceptance?.text).toContain(
        'Register by 28 Feb 2027: https://icx.example.org/register',
      );

      await as(s.chair.token)
        .post(`/submissions/${s.submissionId}/decision`, {
          decisionTypeId: reject.id,
        })
        .expect(200);
      const changed = await as(s.chair.token)
        .post(`/submissions/${s.submissionId}/decision/notify`)
        .expect(200);
      expect(changed.body.changed).toBe(true);
      expect(await emailsTo(s.author.email)).toEqual([
        'acceptance',
        'decisionChanged',
      ]);
    });

    it('shows the author the "Author sees" wording in the email and the bell, and the reviewers the chair label', async () => {
      const s = await reviewed();
      const types = await as(s.chair.token)
        .get(`/conferences/${s.conferenceId}/decision-types`)
        .expect(200);
      await as(s.chair.token)
        .put(`/conferences/${s.conferenceId}/decision-types`, {
          types: types.body.map(
            (d: { id: string; label: string; outcome: string }) => ({
              id: d.id,
              label: d.label,
              outcome: d.outcome,
              ...(d.outcome === 'accept'
                ? { label: 'Internal accept', authorLabel: 'Welcome aboard' }
                : d.outcome === 'reject'
                  ? { authorLabel: 'Not this time' }
                  : {}),
            }),
          ),
        })
        .expect(200);
      const accept = (
        await as(s.chair.token)
          .get(`/conferences/${s.conferenceId}/decision-types`)
          .expect(200)
      ).body.find((d: { outcome: string }) => d.outcome === 'accept');
      await as(s.chair.token)
        .post(`/submissions/${s.submissionId}/decision`, {
          decisionTypeId: accept.id,
        })
        .expect(200);
      await as(s.chair.token)
        .post(`/submissions/${s.submissionId}/decision/notify`, {})
        .expect(200);
      const title = await t.db.query<{ title: string }>(
        "select title from notifications where user_id = $1 and kind = 'decision'",
        [s.author.id],
      );
      expect(title.rows.map((r) => r.title)).toEqual([
        'Decision: Welcome aboard',
      ]);
      const reject = (
        await as(s.chair.token)
          .get(`/conferences/${s.conferenceId}/decision-types`)
          .expect(200)
      ).body.find((d: { outcome: string }) => d.outcome === 'reject');
      await as(s.chair.token)
        .post(`/submissions/${s.submissionId}/decision`, {
          decisionTypeId: reject.id,
        })
        .expect(200);
      await as(s.chair.token)
        .post(`/submissions/${s.submissionId}/decision/notify`, {})
        .expect(200);
      await t.sendQueuedEmails();
      const changed = t
        .outbox()
        .find(
          (m) => m.to === s.author.email && m.text.includes('Not this time'),
        );
      expect(changed).toBeDefined();
      expect(changed?.text).not.toContain(reject.label);
      const toReviewer = t
        .outbox()
        .find(
          (m) =>
            m.to === s.reviewer.email && m.text.includes('Internal accept'),
        );
      expect(toReviewer).toBeDefined();
    });

    it('falls back to the chair label when "Author sees" is empty', async () => {
      const s = await reviewed();
      const types = await as(s.chair.token)
        .get(`/conferences/${s.conferenceId}/decision-types`)
        .expect(200);
      const accept = types.body.find(
        (d: { outcome: string }) => d.outcome === 'accept',
      );
      await as(s.chair.token)
        .post(`/submissions/${s.submissionId}/decision`, {
          decisionTypeId: accept.id,
        })
        .expect(200);
      await as(s.chair.token)
        .post(`/submissions/${s.submissionId}/decision/notify`, {})
        .expect(200);
      const title = await t.db.query<{ title: string }>(
        "select title from notifications where user_id = $1 and kind = 'decision'",
        [s.author.id],
      );
      expect(title.rows.map((r) => r.title)).toEqual([
        `Decision: ${accept.label}`,
      ]);
    });

    it('shares and hides a review', async () => {
      const s = await reviewed();
      await as(s.chair.token)
        .patch(`/reviews/${s.reviewId}/shared`, { shared: true })
        .expect(200)
        .expect((r) => expect(r.body.sharedWithAuthor).toBe(true));
      await as(s.reviewer.token)
        .patch(`/reviews/${s.reviewId}/shared`, { shared: false })
        .expect(403);
    });
  });

  describe('decision types', () => {
    it('refuses two decision types with the same name', async () => {
      const s = await setup();
      const res = await as(s.chair.token)
        .put(`/conferences/${s.conferenceId}/decision-types`, {
          types: [
            { label: 'Accept', outcome: 'accept' },
            { label: '  accept ', outcome: 'revise' },
          ],
        })
        .expect(400);
      expect(res.body.message).toMatch(/Two decision types are called/);
    });

    it('replaces the list, but keeps types a paper uses', async () => {
      const s = await setup();
      const types = await as(s.chair.token)
        .get(`/conferences/${s.conferenceId}/decision-types`)
        .expect(200);
      const used = types.body.find(
        (d: { outcome: string }) => d.outcome === 'plagiarism_clear',
      );
      await t.db.query(
        'update submissions set decision_type_id = $2 where id = $1',
        [s.submissionId, used.id],
      );
      const others = types.body.filter((d: { id: string }) => d.id !== used.id);
      const refused = await as(s.chair.token)
        .put(`/conferences/${s.conferenceId}/decision-types`, {
          types: others.map(
            ({
              id,
              label,
              outcome,
            }: {
              id: string;
              label: string;
              outcome: string;
            }) => ({ id, label, outcome }),
          ),
        })
        .expect(422);
      expect(refused.body.message).toMatch(/used by 1 paper/);

      const res = await as(s.chair.token)
        .put(`/conferences/${s.conferenceId}/decision-types`, {
          types: [
            { id: used.id, label: 'Cleared', outcome: 'plagiarism_clear' },
            {
              label: 'Strong accept',
              outcome: 'accept',
              color: '#16A34A',
              authorLabel: '  Accepted — see you there  ',
            },
          ],
        })
        .expect(200);
      // The author's own wording is saved (trimmed) and the authors can read it.
      expect(res.body[1].authorLabel).toBe('Accepted — see you there');
      // The paper's own author reads exactly that text (it is what their status shows); a reviewer of the conference sees it too, an outsider nothing.
      const asAuthor = await as(s.author.token)
        .get(`/conferences/${s.conferenceId}/decision-types`)
        .expect(200);
      expect(
        asAuthor.body.find((d: { outcome: string }) => d.outcome === 'accept')
          .authorLabel,
      ).toBe('Accepted — see you there');
      expect(res.body[0].authorLabel).toBeNull();
      expect(
        res.body.map((d: { label: string; position: number }) => [
          d.label,
          d.position,
        ]),
      ).toEqual([
        ['Cleared', 0],
        ['Strong accept', 1],
      ]);
      await as(s.reviewer.token)
        .put(`/conferences/${s.conferenceId}/decision-types`, {
          types: [{ label: 'X', outcome: 'accept' }],
        })
        .expect(403);
    });

    it('a decision the chair adds works end to end: offered, recorded on a paper, counted in Analytics', async () => {
      const s = await setup();
      const list = async () =>
        (
          await as(s.chair.token)
            .get(`/conferences/${s.conferenceId}/decision-types`)
            .expect(200)
        ).body as Array<{ id: string; label: string; outcome: string }>;
      const keep = (await list()).map((d) => ({
        id: d.id,
        label: d.label,
        outcome: d.outcome,
      }));

      // 1. The chair adds a new decision (its meaning picked in the dropdown) and it is offered in the list.
      await as(s.chair.token)
        .put(`/conferences/${s.conferenceId}/decision-types`, {
          types: [...keep, { label: 'Accept as Poster', outcome: 'accept' }],
        })
        .expect(200);
      const added = (await list()).find((d) => d.label === 'Accept as Poster');
      expect(added).toMatchObject({ outcome: 'accept' });

      // 2. A paper is given it: the paper takes the decision's meaning.
      await as(s.chair.token)
        .post(`/submissions/${s.submissionId}/decision`, {
          decisionTypeId: added!.id,
        })
        .expect(200);
      const paper = await t.db.query<{
        outcome: string;
        decision_type_id: string;
      }>('select outcome, decision_type_id from submissions where id = $1', [
        s.submissionId,
      ]);
      expect(paper.rows[0]).toEqual({
        outcome: 'accept',
        decision_type_id: added!.id,
      });

      // 3. Analytics counts it as accepted and shows it under its own name.
      const slug = (
        await t.db.query<{ slug: string }>(
          'select slug from conferences where id = $1',
          [s.conferenceId],
        )
      ).rows[0].slug;
      const analytics = await as(s.chair.token)
        .get(`/conferences/${slug}/analytics`)
        .expect(200);
      expect(analytics.body.summary.accepted).toBe(1);
      expect(
        analytics.body.decisionBreakdown.find(
          (d: { label: string }) => d.label === 'Accept as Poster',
        ),
      ).toMatchObject({ count: 1, outcome: 'accept' });

      // 4. It cannot be removed while a paper uses it.
      const removal = await as(s.chair.token)
        .put(`/conferences/${s.conferenceId}/decision-types`, { types: keep })
        .expect(422);
      expect(removal.body.message).toMatch(/used by 1 paper/);

      // 5. Changing what it counts as does not rewrite the paper: only later decisions use the new meaning.
      await as(s.chair.token)
        .put(`/conferences/${s.conferenceId}/decision-types`, {
          types: [
            ...keep,
            { id: added!.id, label: 'Accept as Poster', outcome: 'reject' },
          ],
        })
        .expect(200);
      expect((await list()).find((d) => d.id === added!.id)).toMatchObject({
        outcome: 'reject',
      });
      const after = await t.db.query<{ outcome: string }>(
        'select outcome from submissions where id = $1',
        [s.submissionId],
      );
      expect(after.rows[0].outcome).toBe('accept');
    });
  });
});
