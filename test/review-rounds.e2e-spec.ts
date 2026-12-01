import request from 'supertest';
import {
  createTestApp,
  type TestApp,
  type TestUser,
} from './support/test-app.js';

describe('Review rounds: a revised paper goes back to its reviewers', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());
  afterEach(() => t.reset());

  const http = () => request(t.app.getHttpServer());
  const api = (path: string) => `/api/v1${path}`;
  type Person = TestUser & { token: string };
  /** The standard review form's answers (a score and the rest). */
  const answers = (score: number) => ({
    'f-summary': 'A clear paper.',
    'f-originality': score,
    'f-technical': score,
    'f-clarity': score,
    'f-relevance': score,
    'f-score': score,
    'f-confidence': 'High',
  });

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

  const bell = async (userId: string, kind: string) =>
    (
      await t.db.query<{ title: string; body: string | null }>(
        `select title, body from notifications where user_id = $1 and kind = $2 order by created_at`,
        [userId, kind],
      )
    ).rows;
  const emailsTo = async (email: string, template: string) =>
    (
      await t.db.query(
        `select 1 from email_log where lower(to_email) = lower($1) and template_key = $2`,
        [email, template],
      )
    ).rows.length;

  /** A paper through screening and under review by two active reviewers, who both sent a review. */
  async function setup(auto = true) {
    const chair = await person({ firstName: 'Carla', lastName: 'Chair' });
    const author = await person({ firstName: 'Ada', lastName: 'Author' });
    const rae = await person({ firstName: 'Rae', lastName: 'Viewer' });
    const sam = await person({ firstName: 'Sam', lastName: 'Second' });
    const admin = await person({ firstName: 'Super', lastName: 'Admin' });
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
    if (auto) {
      await as(chair.token)
        .patch(`/conferences/${conferenceId}/settings`, {
          settings: { reviewPolicy: { sameReviewersForRevision: true } },
        })
        .expect(200);
    }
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
    await as(author.token)
      .upload(`/submissions/${submissionId}/files`)
      .expect(201);
    // Screening of version 1: both checks cleared.
    await as(chair.token)
      .put(`/submissions/${submissionId}/screening/1`, {
        record: {
          check: { decision: 'passed' },
          outcome: { kind: 'clear' },
        },
      })
      .expect(200);

    const members: Record<string, string> = {};
    for (const who of [rae, sam]) {
      const res = await as(chair.token)
        .post(`/conferences/${conferenceId}/members`, { email: who.email })
        .expect(201);
      members[who.id] = res.body.member.id as string;
      await as(who.token)
        .post(`/invitations/${members[who.id]}/accept`)
        .expect(200);
    }
    await as(chair.token)
      .post(`/submissions/${submissionId}/assignments`, {
        memberIds: [members[rae.id], members[sam.id]],
        dueDate: '2027-04-30',
      })
      .expect(200);
    const mine = async (who: Person) =>
      (
        (await as(who.token).get('/me/review-assignments').expect(200))
          .body as Array<{ id: string }>
      )[0].id;
    const raeAssignment = await mine(rae);
    const samAssignment = await mine(sam);
    const send = (who: Person, assignmentId: string, score: number) =>
      as(who.token)
        .put(`/assignments/${assignmentId}/review`, {
          score,
          confidence: 'high',
          recommendation: 'revise',
          commentsToAuthor: `Round 1 comment from ${who.email}`,
          commentsToChair: 'Needs work.',
          answers: answers(score),
          submit: true,
        })
        .expect(200);
    await send(rae, raeAssignment, 4);
    await send(sam, samAssignment, 2);

    const types = (
      await as(chair.token)
        .get(`/conferences/${conferenceId}/decision-types`)
        .expect(200)
    ).body as Array<{ id: string; outcome: string }>;
    const typeOf = (outcome: string) =>
      types.find((x) => x.outcome === outcome)!.id;
    const decide = (outcome: string, note = '') =>
      as(chair.token)
        .post(`/submissions/${submissionId}/decision`, {
          decisionTypeId: typeOf(outcome),
          note,
        })
        .expect(200);
    await t.sendQueuedEmails();
    t.outbox().length = 0;
    return {
      chair,
      author,
      rae,
      sam,
      conferenceId,
      submissionId,
      members,
      raeAssignment,
      samAssignment,
      decide,
    };
  }

  type Setup = Awaited<ReturnType<typeof setup>>;
  /** The author sends version 2 after a Revision decision. */
  const uploadV2 = (s: Setup) =>
    as(s.author.token)
      .upload(`/submissions/${s.submissionId}/files`)
      .expect(201);
  const clearV2 = async (s: Setup) => {
    await as(s.chair.token)
      .put(`/submissions/${s.submissionId}/screening/2`, {
        record: {
          check: { decision: 'passed' },
        },
      })
      .expect(200);
    await as(s.chair.token)
      .put(`/submissions/${s.submissionId}/screening/2`, {
        record: {
          check: { decision: 'passed' },
          outcome: { kind: 'clear' },
        },
      })
      .expect(200);
  };
  const paperRow = async (id: string) =>
    (
      await t.db.query<{
        outcome: string;
        review_round: number;
        review_round_version: number | null;
        round_pending: boolean;
      }>(
        `select outcome, review_round, review_round_version, round_pending from submissions where id = $1`,
        [id],
      )
    ).rows[0];

  it('puts a revised version back to "No Decision" and waits for its checks', async () => {
    const s = await setup();
    expect((await paperRow(s.submissionId)).review_round_version).toBe(1);
    await s.decide('revise', 'Please address the reviews.');
    await uploadV2(s);
    expect(await paperRow(s.submissionId)).toMatchObject({
      outcome: 'no_decision',
      review_round: 1,
      round_pending: true,
    });
    // The authors are no longer told "Revision"; the decision stays in the history.
    const events = await t.db.query(
      `select 1 from decision_events where submission_id = $1 and outcome = 'revise'`,
      [s.submissionId],
    );
    expect(events.rows).toHaveLength(1);
    // The chair is told a new version is there to check.
    expect(await bell(s.chair.id, 'new_version')).toHaveLength(1);
    // The reviewers do not have it yet: the new version has to clear its checks first.
    const reviews = await as(s.chair.token)
      .get(`/submissions/${s.submissionId}/reviews`)
      .expect(200);
    expect(reviews.body).toMatchObject({
      reviewRound: 1,
      roundPending: true,
      rounds: [],
    });
  });

  it('lets a chair add the revised paper for the authors, who are told and see who added it', async () => {
    const s = await setup();
    await s.decide('revise', 'Please address the reviews.');
    await as(s.chair.token)
      .upload(`/submissions/${s.submissionId}/files`)
      .expect(201);
    // The paper goes back to its checks exactly as when the author sends it.
    expect(await paperRow(s.submissionId)).toMatchObject({
      outcome: 'no_decision',
      round_pending: true,
    });
    // The author is told, by bell and by email.
    const [note] = await bell(s.author.id, 'revised_by_chair');
    expect(note.title).toContain('The chair added your revised paper');
    await t.sendQueuedEmails();
    expect(await emailsTo(s.author.email, 'revisedByChair')).toBe(1);
    // The paper page marks the file the chair added; the author's own first upload is not marked.
    const author = await as(s.author.token)
      .get(`/submissions/${s.submissionId}`)
      .expect(200);
    // What the author sees: no longer "Revision", the paper is under review again.
    expect(author.body.outcome).toBe('no_decision');
    const files = (
      author.body.files as Array<{ version: number; addedByChair: boolean }>
    )
      .sort((a, b) => a.version - b.version)
      .map((x) => x.addedByChair);
    expect(files).toEqual([false, true]);
  });

  it('does not mark or announce a version the author sends himself', async () => {
    const again = await setup();
    await again.decide('revise');
    await uploadV2(again);
    expect(await bell(again.author.id, 'revised_by_chair')).toHaveLength(0);
    const own = await as(again.author.token)
      .get(`/submissions/${again.submissionId}`)
      .expect(200);
    expect(
      (own.body.files as Array<{ addedByChair: boolean }>).every(
        (x) => !x.addedByChair,
      ),
    ).toBe(true);
  });

  it('starts round 2 for every reviewer when the new version clears, keeping round 1 apart', async () => {
    const s = await setup();
    await s.decide('revise', 'Please address the reviews.');
    await uploadV2(s);
    await as(s.chair.token)
      .put(`/submissions/${s.submissionId}/screening/2`, {
        record: {
          check: { decision: 'passed' },
        },
      })
      .expect(200);
    // The plagiarism check is still to do: no round yet.
    expect((await paperRow(s.submissionId)).review_round).toBe(1);
    await as(s.chair.token)
      .put(`/submissions/${s.submissionId}/screening/2`, {
        record: {
          check: { decision: 'passed' },
          outcome: { kind: 'clear' },
        },
      })
      .expect(200);
    expect(await paperRow(s.submissionId)).toMatchObject({
      outcome: 'no_decision',
      review_round: 2,
      review_round_version: 2,
      round_pending: false,
    });

    // Both reviewers have the paper again, with an empty review.
    for (const [who, id] of [
      [s.rae, s.raeAssignment],
      [s.sam, s.samAssignment],
    ] as const) {
      const a = await as(who.token).get(`/assignments/${id}`).expect(200);
      expect(a.body).toMatchObject({ status: 'assigned', review: null });
      const f = await as(who.token)
        .get(`/assignments/${id}/review-form`)
        .expect(200);
      expect(f.body).toMatchObject({ round: 2, paperVersion: 2 });
      // Only their own part of round 1, with their own review.
      expect(f.body.previousRounds).toHaveLength(1);
      expect(f.body.previousRounds[0]).toMatchObject({
        round: 1,
        paperVersion: 1,
        outcome: 'revise',
        decisionNote: null,
      });
      expect(f.body.previousRounds[0].reviewers).toHaveLength(1);
      expect(f.body.previousRounds[0].reviewers[0].reviewerId).toBe(who.id);
      expect(f.body.previousRounds[0].reviewers[0].review.score).toBe(
        who === s.rae ? 4 : 2,
      );
      expect(await bell(who.id, 'review_assigned')).toHaveLength(2);
    }
    await t.sendQueuedEmails();
    expect(await emailsTo(s.rae.email, 'reviewRevisedPaper')).toBe(1);
    expect(await emailsTo(s.sam.email, 'reviewRevisedPaper')).toBe(1);
    expect((await bell(s.chair.id, 'round_started')).length).toBe(1);

    // The chair sees round 1 apart (all reviewers, the average, the decision) and round 2 as it comes in.
    const chair = await as(s.chair.token)
      .get(`/submissions/${s.submissionId}/reviews`)
      .expect(200);
    expect(chair.body).toMatchObject({
      reviewRound: 2,
      reviewRoundVersion: 2,
      roundPending: false,
      summary: { assigned: 2, submitted: 0, averageScore: null },
    });
    expect(chair.body.rounds).toHaveLength(1);
    expect(chair.body.rounds[0]).toMatchObject({
      round: 1,
      paperVersion: 1,
      outcome: 'revise',
      decisionNote: 'Please address the reviews.',
      averageScore: 3,
      submitted: 2,
    });
    expect(chair.body.rounds[0].reviewers).toHaveLength(2);

    // Round 2 reviews count on their own.
    await as(s.rae.token)
      .put(`/assignments/${s.raeAssignment}/review`, {
        score: 5,
        confidence: 'high',
        recommendation: 'accept',
        commentsToAuthor: 'Much better.',
        commentsToChair: 'Fixed.',
        answers: answers(5),
        submit: true,
      })
      .expect(200);
    const after = await as(s.chair.token)
      .get(`/submissions/${s.submissionId}/reviews`)
      .expect(200);
    expect(after.body.summary).toMatchObject({
      submitted: 1,
      averageScore: 5,
      complete: false,
    });
    expect(after.body.rounds[0].averageScore).toBe(3);

    // The board has the same history for the Peer Review list.
    const board = await as(s.chair.token)
      .get(`/conferences/${s.conferenceId}/review-board`)
      .expect(200);
    expect(board.body.papers[0]).toMatchObject({
      reviewRound: 2,
      roundPending: false,
    });
    expect(board.body.papers[0].rounds).toHaveLength(1);
  });

  it('can go round after round (a second Revision starts round 3)', async () => {
    const s = await setup();
    await s.decide('revise');
    await uploadV2(s);
    await clearV2(s);
    for (const [who, id] of [
      [s.rae, s.raeAssignment],
      [s.sam, s.samAssignment],
    ] as const) {
      await as(who.token)
        .put(`/assignments/${id}/review`, {
          score: 3,
          confidence: 'high',
          recommendation: 'revise',
          answers: answers(3),
          submit: true,
        })
        .expect(200);
    }
    await s.decide('revise');
    await uploadV2(s);
    await as(s.chair.token)
      .put(`/submissions/${s.submissionId}/screening/3`, {
        record: {
          check: { decision: 'passed' },
          outcome: { kind: 'clear' },
        },
      })
      .expect(200);
    expect(await paperRow(s.submissionId)).toMatchObject({
      review_round: 3,
      review_round_version: 3,
    });
    const chair = await as(s.chair.token)
      .get(`/submissions/${s.submissionId}/reviews`)
      .expect(200);
    expect(chair.body.rounds.map((r: { round: number }) => r.round)).toEqual([
      1, 2,
    ]);
    expect(chair.body.rounds[1].averageScore).toBe(3);
  });

  it('leaves out a reviewer who left the committee and tells the chair', async () => {
    const s = await setup();
    await s.decide('revise');
    await uploadV2(s);
    await t.db.query(
      `update conference_members set status = 'removed' where id = $1`,
      [s.members[s.sam.id]],
    );
    await clearV2(s);
    const samAssignment = await as(s.chair.token)
      .get(`/assignments/${s.samAssignment}`)
      .expect(200);
    expect(samAssignment.body.status).toBe('submitted'); // not given the new round
    const raeAssignment = await as(s.rae.token)
      .get(`/assignments/${s.raeAssignment}`)
      .expect(200);
    expect(raeAssignment.body.status).toBe('assigned');
    const [note] = await bell(s.chair.id, 'round_started');
    expect(note.body).toContain('Sam Second');
  });

  it('waits for the chair when the conference does not send revised papers back by itself', async () => {
    const s = await setup(false);
    await s.decide('revise');
    await uploadV2(s);
    await clearV2(s);
    expect(await paperRow(s.submissionId)).toMatchObject({
      review_round: 1,
      round_pending: true,
    });
    expect(await bell(s.chair.id, 'round_ready')).toHaveLength(1);
    // Saving again does not ring the bell again.
    await clearV2(s);
    expect(await bell(s.chair.id, 'round_ready')).toHaveLength(1);
    // Only a chair can start it, and only for a paper waiting for it.
    await as(s.rae.token)
      .post(`/submissions/${s.submissionId}/review-rounds`, {})
      .expect((res) => expect(res.status).toBeGreaterThanOrEqual(403));
    const started = await as(s.chair.token)
      .post(`/submissions/${s.submissionId}/review-rounds`, {
        dueDate: '2027-05-15',
      })
      .expect(200);
    expect(started.body).toMatchObject({ round: 2, paperVersion: 2 });
    expect(started.body.sent).toHaveLength(2);
    const a = await as(s.rae.token)
      .get(`/assignments/${s.raeAssignment}`)
      .expect(200);
    expect(a.body.dueAt).toBe('2027-05-15T23:59:59.000Z');
    await as(s.chair.token)
      .post(`/submissions/${s.submissionId}/review-rounds`, {})
      .expect(422);
  });

  it('does not start a round for a version that has not cleared its checks', async () => {
    const s = await setup(false);
    await s.decide('revise');
    await uploadV2(s);
    await as(s.chair.token)
      .post(`/submissions/${s.submissionId}/review-rounds`, {})
      .expect(422);
  });

  it('does not touch a paper that was rejected, or a new version while there is no Revision decision', async () => {
    const s = await setup();
    // A new version while the paper is simply under review: nothing changes about the round.
    await uploadV2(s);
    expect(await paperRow(s.submissionId)).toMatchObject({
      review_round: 1,
      round_pending: false,
    });
    await s.decide('reject');
    expect((await paperRow(s.submissionId)).outcome).toBe('reject');
  });
});
