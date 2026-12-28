import request from 'supertest';
import { createTestApp, type TestApp } from './support/test-app.js';

/** GET conferences/:id/chair-papers: the chair's paper list one page at a time, filtered and sorted on the server. */
describe('Chair papers (paged)', () => {
  let t: TestApp;
  let chairToken: string;
  let memberToken: string;
  let conferenceId: string;
  let chairId: string;

  const get = (path: string, token = chairToken) =>
    request(t.app.getHttpServer())
      .get(`/api/v1${path}`)
      .set('Authorization', `Bearer ${token}`);

  async function paper(
    no: number,
    status: string,
    outcome: string,
    track: string,
    title = `Paper ${no}`,
  ) {
    const { rows } = await t.db.query<{ id: string }>(
      `insert into submissions (conference_id, submitter_id, title, paper_no, status, outcome, details)
       values ($1, $2, $3, $4, $5, $6, $7::jsonb) returning id`,
      [
        conferenceId,
        chairId,
        title,
        no,
        status,
        outcome,
        JSON.stringify({ track }),
      ],
    );
    await t.db.query(
      `insert into submission_authors (submission_id, position, name, email, is_corresponding) values ($1, 0, $2, $3, true)`,
      [rows[0].id, `Author ${no}`, `author${no}@x.org`],
    );
    return rows[0].id;
  }

  beforeAll(async () => {
    t = await createTestApp();
    const chair = await t.createUser();
    const member = await t.createUser();
    chairId = chair.id;
    chairToken = await t.tokenFor(chair.id);
    memberToken = await t.tokenFor(member.id);
    const { rows } = await t.db.query<{ id: string }>(
      `insert into conferences (slug, acronym, title, country, created_by) values ('pg-2027', 'PGX 2027', 'Paging', 'India', $1) returning id`,
      [chair.id],
    );
    conferenceId = rows[0].id;
    await t.db.query(
      `insert into conference_members (conference_id, user_id, role, status) values ($1, $2, 'chair', 'active'), ($1, $3, 'reviewer', 'active')`,
      [conferenceId, chair.id, member.id],
    );
    await paper(1, 'submitted', 'no_decision', 'AI', 'Deep learning for roads');
    await paper(2, 'submitted', 'accept', 'AI');
    await paper(3, 'submitted', 'reject', 'Data');
    await paper(4, 'submitted', 'no_decision', 'Data');
    await paper(5, 'withdrawn', 'no_decision', 'AI');
  });
  afterAll(() => t.close());

  it('pages the list: first page, then the next, with the total', async () => {
    const first = await get('/conferences/pg-2027/chair-papers?limit=2').expect(
      200,
    );
    expect(first.body).toMatchObject({ total: 5, all: 5, offset: 0 });
    expect(
      first.body.papers.map((p: { paperId: string }) => p.paperId),
    ).toEqual(['PGX-4', 'PGX-3']); // newest paper first
    const next = await get(
      '/conferences/pg-2027/chair-papers?limit=2&offset=2',
    ).expect(200);
    expect(next.body.papers.map((p: { paperId: string }) => p.paperId)).toEqual(
      ['PGX-2', 'PGX-1'],
    );
    const last = await get(
      '/conferences/pg-2027/chair-papers?limit=2&offset=4',
    ).expect(200);
    expect(last.body.papers.map((p: { paperId: string }) => p.paperId)).toEqual(
      ['PGX-5'],
    );
  });

  it('filters by stage, track and search text on the server', async () => {
    const reg = await get(
      '/conferences/pg-2027/chair-papers?stage=registration',
    ).expect(200);
    expect(reg.body.papers.map((p: { paperId: string }) => p.paperId)).toEqual([
      'PGX-2',
    ]);
    const withdrawn = await get(
      '/conferences/pg-2027/chair-papers?stage=withdrawn',
    ).expect(200);
    expect(withdrawn.body.total).toBe(1);
    const track = await get(
      '/conferences/pg-2027/chair-papers?track=Data',
    ).expect(200);
    expect(
      track.body.papers.map((p: { paperId: string }) => p.paperId),
    ).toEqual(['PGX-4', 'PGX-3']);
    const search = await get(
      '/conferences/pg-2027/chair-papers?title=roads',
    ).expect(200);
    expect(
      search.body.papers.map((p: { paperId: string }) => p.paperId),
    ).toEqual(['PGX-1']);
    const byAuthor = await get(
      '/conferences/pg-2027/chair-papers?title=author4@x.org',
    ).expect(200);
    expect(
      byAuthor.body.papers.map((p: { paperId: string }) => p.paperId),
    ).toEqual(['PGX-4']);
  });

  it('sorts (withdrawn papers stay last) and lists the ids of every match', async () => {
    const desc = await get(
      '/conferences/pg-2027/chair-papers?sort=id&dir=desc',
    ).expect(200);
    expect(desc.body.papers.map((p: { paperId: string }) => p.paperId)).toEqual(
      ['PGX-4', 'PGX-3', 'PGX-2', 'PGX-1', 'PGX-5'],
    );
    const ids = await get(
      '/conferences/pg-2027/chair-papers?idsOnly=true&track=AI',
    ).expect(200);
    expect(ids.body.ids).toHaveLength(3);
    expect(ids.body.papers).toEqual([]);
  });

  it('answers the stage counts and the dropdown options with facets', async () => {
    const res = await get(
      '/conferences/pg-2027/chair-papers?limit=1&facets=true',
    ).expect(200);
    expect(res.body.facets.stages).toMatchObject({
      all: 5,
      withdrawn: 1,
      registration: 1,
      decision: 1,
    });
    expect(res.body.facets.options.track).toEqual([
      { value: 'AI', count: 3 },
      { value: 'Data', count: 2 },
    ]);
    expect(res.body.papers).toHaveLength(1);
  });

  it('is for chairs only and refuses unknown or bad query values', async () => {
    await get('/conferences/pg-2027/chair-papers', memberToken).expect(403);
    await get('/conferences/pg-2027/chair-papers?limit=500').expect(400);
    await get('/conferences/pg-2027/chair-papers?stage=nope').expect(400);
    await get('/conferences/pg-2027/chair-papers?surprise=1').expect(400);
  });

  it('the Initial Check list: its own filters, order (cleared last), counts and paging', async () => {
    await t.db.query(
      `update submissions set screening = $2::jsonb where conference_id = $1 and paper_no = 1`,
      [
        conferenceId,
        JSON.stringify({
          '1': {
            check: { decision: 'revision', editable: false, scope: true },
            correction: { deadline: 'Jan 1, 2020' },
          },
        }),
      ],
    );
    await t.db.query(
      `update submissions set screening = $2::jsonb where conference_id = $1 and paper_no = 2`,
      [
        conferenceId,
        JSON.stringify({
          '1': {
            check: { decision: 'passed', passed: true },
            outcome: { kind: 'clear' },
          },
        }),
      ],
    );
    // A paper's screening record is the one of its newest uploaded version: give paper 2 a file.
    await t.db.query(
      `insert into submission_files (submission_id, kind, version, storage_path, file_name, uploaded_by)
       select id, 'paper', 1, 'x/p2.pdf', 'p2.pdf', submitter_id from submissions where conference_id = $1 and paper_no = 2`,
      [conferenceId],
    );
    const res = await get(
      '/conferences/pg-2027/chair-papers?list=initial&facets=true',
    ).expect(200);
    // Withdrawn paper 5 is not on the list; the cleared paper 2 goes last, the newest paper first.
    expect(res.body.papers.map((p: { paperId: string }) => p.paperId)).toEqual([
      'PGX-4',
      'PGX-3',
      'PGX-1',
      'PGX-2',
    ]);
    expect(res.body.all).toBe(4);
    expect(res.body.initial).toMatchObject({
      all: 4,
      overdue: 1,
      toSend: 1,
      decisions: { revision: 1, passed: 1, pending: 2 },
    });
    const rev = await get(
      '/conferences/pg-2027/chair-papers?list=initial&icDecision=revision',
    ).expect(200);
    expect(rev.body.papers.map((p: { paperId: string }) => p.paperId)).toEqual([
      'PGX-1',
    ]);
    const notEditable = await get(
      '/conferences/pg-2027/chair-papers?list=initial&icEditable=no',
    ).expect(200);
    expect(notEditable.body.total).toBe(1);
    const overdue = await get(
      '/conferences/pg-2027/chair-papers?list=initial&icEmail=overdue',
    ).expect(200);
    expect(overdue.body.papers).toHaveLength(1);
    const idDesc = await get(
      '/conferences/pg-2027/chair-papers?list=initial&sort=id&dir=desc&limit=2',
    ).expect(200);
    expect(
      idDesc.body.papers.map((p: { paperId: string }) => p.paperId),
    ).toEqual(['PGX-4', 'PGX-3']);
    const byId = await get(
      '/conferences/pg-2027/chair-papers?list=initial&icId=pgx-3',
    ).expect(200);
    expect(byId.body.papers.map((p: { paperId: string }) => p.paperId)).toEqual(
      ['PGX-3'],
    );
  });

  it('the Plagiarism Check list: papers in the step, those the initial check has not cleared, filters and counts', async () => {
    await t.db.query(
      `update submissions set screening = $2::jsonb where conference_id = $1 and paper_no = 2`,
      [
        conferenceId,
        JSON.stringify({
          '1': {
            check: { decision: 'passed', passed: true },
            report: { similarity: 35, ai: 5, files: ['sim_a.pdf'] },
            outcome: { kind: 'revision', deadline: 'Jan 1, 2020' },
          },
        }),
      ],
    );
    const inStep = await get(
      '/conferences/pg-2027/chair-papers?list=plagiarism&facets=true',
    ).expect(200);
    // Paper 2 passed the initial check; paper 3 has a decision (so it is past both steps).
    expect(
      inStep.body.papers.map((p: { paperId: string }) => p.paperId),
    ).toEqual(['PGX-3', 'PGX-2']);
    expect(inStep.body.initial).toMatchObject({
      all: 2,
      notPassed: 2,
      overdue: 1,
      everyone: 4,
      decisions: { revision: 1, clear: 1 },
    });
    const out = await get(
      '/conferences/pg-2027/chair-papers?list=plagiarism&group=out',
    ).expect(200);
    expect(out.body.papers.map((p: { paperId: string }) => p.paperId)).toEqual([
      'PGX-4',
      'PGX-1',
    ]);
    const outFiltered = await get(
      '/conferences/pg-2027/chair-papers?list=plagiarism&group=out&plDecision=clear',
    ).expect(200);
    expect(outFiltered.body.total).toBe(0);
    const over = await get(
      '/conferences/pg-2027/chair-papers?list=plagiarism&plFigures=similarity',
    ).expect(200);
    expect(over.body.papers.map((p: { paperId: string }) => p.paperId)).toEqual(
      ['PGX-2'],
    );
    const missing = await get(
      '/conferences/pg-2027/chair-papers?list=plagiarism&plReport=missing',
    ).expect(200);
    expect(
      missing.body.papers.map((p: { paperId: string }) => p.paperId),
    ).toEqual(['PGX-3']);
    const overdue = await get(
      '/conferences/pg-2027/chair-papers?list=plagiarism&plEmail=overdue',
    ).expect(200);
    expect(
      overdue.body.papers.map((p: { paperId: string }) => p.paperId),
    ).toEqual(['PGX-2']);
  });

  it('the Peer Review list: buckets, chips, filters, sort, counts and each reviewer\x27s load', async () => {
    const a = await t.createUser();
    const b = await t.createUser();
    const need = await paper(90, 'submitted', 'plagiarism_clear', 'PRT');
    const late = await paper(91, 'submitted', 'no_decision', 'PRT');
    const ready = await paper(92, 'submitted', 'no_decision', 'PRT');
    const assign = async (
      paperId: string,
      reviewer: string,
      status: string,
      due: string | null,
      score: number | null,
    ) => {
      const { rows } = await t.db.query<{ id: string }>(
        `insert into review_assignments (submission_id, reviewer_id, status, due_at) values ($1, $2, $3, $4) returning id`,
        [paperId, reviewer, status, due],
      );
      if (score !== null)
        await t.db.query(
          `insert into reviews (assignment_id, submission_id, reviewer_id, score, status, submitted_at, shared_with_author, answers)
           values ($1, $2, $3, $4, \x27submitted\x27, now(), true, $5::jsonb)`,
          [
            rows[0].id,
            paperId,
            reviewer,
            score,
            JSON.stringify({ 'f-decision': score > 3 ? 'Accept' : 'Reject' }),
          ],
        );
    };
    await assign(late, a.id, 'submitted', '2099-01-01T00:00:00Z', 4);
    await assign(late, b.id, 'accepted', '2020-01-01T00:00:00Z', null);
    await assign(ready, a.id, 'submitted', '2099-01-01T00:00:00Z', 5);
    await assign(ready, b.id, 'submitted', '2099-01-01T00:00:00Z', 2);
    const labels = (res: { body: { papers: Array<{ paperId: string }> } }) =>
      res.body.papers.map((x) => x.paperId);
    const q = (rest: string) =>
      get(`/conferences/pg-2027/chair-papers?list=peer&${rest}`).expect(200);

    expect(labels(await q('prFilter=needs'))).toEqual(['PGX-90']);
    expect(labels(await q('prFilter=waiting'))).toEqual(['PGX-91']);
    expect(labels(await q('prFilter=overdue'))).toEqual(['PGX-91']);
    expect(labels(await q('prFilter=ready'))).toEqual(['PGX-92']);
    const decided = labels(await q('prFilter=decided'));
    expect(decided).toEqual(expect.arrayContaining(['PGX-2', 'PGX-3']));
    expect(labels(await q('prFilter=unsent'))).toEqual(
      expect.arrayContaining(['PGX-2']),
    );
    // Column filters: a split pair of scores, reviewers short of the target, a due date in the past, the title/track search.
    expect(labels(await q('prTrack=PRT&prScore=split'))).toEqual(['PGX-92']);
    expect(labels(await q('prTrack=PRT&prDue=overdue'))).toEqual(['PGX-91']);
    expect(labels(await q('prTrack=PRT&prReviewers=allin'))).toEqual([
      'PGX-92',
    ]);
    expect(labels(await q('prTrack=PRT&prReviewers=none'))).toEqual(['PGX-90']);
    expect(labels(await q('prTitle=prt&prId=91'))).toEqual(['PGX-91']);
    // A paper the chair just worked on stays in the list under another bucket.
    expect(labels(await q(`prFilter=needs&prKeep=${ready}`))).toEqual([
      'PGX-92',
      'PGX-90',
    ]);
    // Sort: average score high to low, papers without scores last.
    const sorted = labels(await q('prTrack=PRT&prSort=avg&dir=desc'));
    expect(sorted).toEqual(['PGX-91', 'PGX-92', 'PGX-90']);
    // Facets.
    const f = (await q('prTrack=PRT&facets=true&limit=1')).body.initial;
    expect(f.buckets).toMatchObject({
      all: 3,
      needs: 1,
      waiting: 1,
      ready: 1,
      overdue: 1,
    });
    expect(f.tracks).toEqual(expect.arrayContaining(['PRT']));
    expect(f.ready).toEqual([{ id: ready, avg: 3.5 }]);
    expect(f.overdueReviews).toHaveLength(1);
    expect(f.overdueReviews[0]).toMatchObject({ paperId: 'PGX-91' });
    expect(f.loads[`u:${a.id}`]).toBe(2);
    expect(f.loads[`u:${b.id}`]).toBe(2);
    expect(f.target).toBeGreaterThan(0);
    // Paging.
    const page = await q('prTrack=PRT&limit=2&offset=2');
    expect(labels(page)).toEqual(['PGX-90']);
    expect(page.body.total).toBe(3);
    void need;
  });

  it('the Dashboard summary: figures and short lists that agree with the paper lists, chairs only', async () => {
    const d = await get('/conferences/pg-2027/chair-papers/dashboard').expect(
      200,
    );
    const list = await get(
      '/conferences/pg-2027/chair-papers?facets=true&limit=1',
    ).expect(200);
    const rowsAll = await get(
      '/conferences/pg-2027/chair-papers/review-rows?limit=100',
    ).expect(200);

    // The same counts the Submissions page shows on its stage cards.
    expect(d.body.submitted).toBe(list.body.all);
    for (const [stage, n] of Object.entries(d.body.stageCounts)) {
      expect(n).toBe(list.body.facets.stages[stage]);
    }
    // Each "Needs your attention" number is the count of the Peer Review bucket its link opens.
    for (const [key, n] of [
      ['needs', d.body.needs],
      ['waiting', d.body.inProgress],
      ['ready', d.body.ready],
    ] as const) {
      const page = await get(
        `/conferences/pg-2027/chair-papers?list=peer&prFilter=${key}&limit=1`,
      ).expect(200);
      expect(page.body.total, key).toBe(n);
    }
    // "Papers waiting on you" = the two buckets those links open.
    expect(d.body.queue.total).toBe(d.body.needs + d.body.ready);
    // "Registered" is a part of the accepted papers (the Registration stage), never more.
    expect(typeof d.body.registered).toBe('number');
    expect(d.body.registered).toBeLessThanOrEqual(
      d.body.stageCounts.registration,
    );
    // The committee in figures: the busiest reviewers first, and the spread the page used to work out from every reviewer.
    const pool = await get('/conferences/pg-2027/members?role=reviewer').expect(
      200,
    );
    expect(d.body.reviewers.total).toBe(pool.body.length);
    expect(d.body.reviewers.top.length).toBeLessThanOrEqual(6);
    // Only people on the committee count (the figures follow the pool, as the page did).
    const onPool = pool.body.map(
      (m: { userId: string | null; id: string }) =>
        (d.body.workload[m.userId ? `u:${m.userId}` : `m:${m.id}`]?.assigned ??
          0) as number,
    );
    expect(d.body.reviewers.heaviest).toBe(Math.max(0, ...onPool));
    expect(d.body.reviewers.withLoad).toBe(
      onPool.filter((n: number) => n > 0).length,
    );
    expect(d.body.reviewers.top[0].assigned).toBe(Math.max(0, ...onPool));
    // Every reviewer line is a row of Peer Review > Manage > Reviews; finished ones are the reviews in.
    expect(d.body.expected).toBe(rowsAll.body.all);
    expect(d.body.reviewsIn).toBe(
      rowsAll.body.rows.filter((r: { state: string }) => r.state === 'done')
        .length,
    );
    expect(d.body.received).toBe(d.body.reviewsIn);
    expect(d.body.accepted + d.body.rejected).toBeLessThanOrEqual(
      d.body.active,
    );
    expect(d.body.scoreBuckets).toHaveLength(5);
    expect(d.body.scoreBuckets.reduce((a: number, b: number) => a + b, 0)).toBe(
      d.body.scored,
    );
    expect(
      d.body.tally.Accept + d.body.tally['Re-review'] + d.body.tally.Reject,
    ).toBeLessThanOrEqual(d.body.reviewsIn);

    // Short lists keep to their size, newest update first.
    expect(d.body.queue.items.length).toBeLessThanOrEqual(6);
    expect(d.body.queue.items.length).toBeLessThanOrEqual(d.body.queue.total);
    expect(d.body.borderline.items.length).toBeLessThanOrEqual(5);
    expect(d.body.recent.length).toBeGreaterThan(0);
    expect(d.body.recent.length).toBeLessThanOrEqual(5);
    expect(d.body.recent[0]).toMatchObject({
      paperId: expect.stringMatching(/^PGX-/),
      authors: expect.any(Array),
      statusKey: expect.any(String),
    });
    expect(d.body.topics.length).toBeLessThanOrEqual(6);
    expect(
      d.body.submittedDays.reduce(
        (a: number, x: { count: number }) => a + x.count,
        0,
      ),
    ).toBe(d.body.submitted);
    // Reviewer workload is per reviewer key and adds up to the reviewer lines.
    expect(
      Object.values(
        d.body.workload as Record<string, { assigned: number }>,
      ).reduce((a, w) => a + w.assigned, 0),
    ).toBe(d.body.expected);

    await get(
      '/conferences/pg-2027/chair-papers/dashboard',
      memberToken,
    ).expect(403);
  });

  it('Peer Review Manage > Reviews: one row per reviewer, searched, filtered, sorted and paged', async () => {
    const q = (rest: string) =>
      get(`/conferences/pg-2027/chair-papers/review-rows?${rest}`).expect(200);
    const keys = (res: { body: { rows: Array<{ paperId: string }> } }) =>
      res.body.rows.map((r) => r.paperId);
    const first = await q('facets=true');
    expect(first.body.all).toBeGreaterThanOrEqual(4);
    expect(first.body.reviewers.length).toBeGreaterThanOrEqual(1);
    expect(first.body.rows[0]).toHaveProperty('state');
    expect(keys(await q('search=pgx-92'))).toEqual(['PGX-92', 'PGX-92']);
    expect(keys(await q('status=overdue'))).toEqual(['PGX-91']);
    const done = await q('status=done&search=PGX-92');
    expect(done.body.total).toBe(2);
    expect(done.body.rows[0].review.score).toBeGreaterThan(0);
    expect(done.body.rows[0].review.answers['f-decision']).toBeDefined();
    // Who wrote it, for the Excel export of the reviews.
    for (const r of done.body.rows) {
      expect(r.reviewerEmail).toContain('@');
      expect(
        `${r.reviewerFirstName ?? ''} ${r.reviewerLastName ?? ''}`.trim() ||
          r.reviewerEmail,
      ).toBe(r.reviewer);
    }
    // The chair's decision on the paper, the same on each of its reviews; none while the paper is undecided.
    const setOutcome = async (outcome: string) => {
      const { rows } = await t.db.query<{ outcome: string }>(
        `select outcome from submissions where conference_id = $1 and paper_no = 92`,
        [conferenceId],
      );
      await t.db.query(
        `update submissions set outcome = $2 where conference_id = $1 and paper_no = 92`,
        [conferenceId, outcome],
      );
      return rows[0].outcome;
    };
    const decisions = async () =>
      (await q('search=PGX-92')).body.rows.map(
        (r: { decision: string | null }) => r.decision,
      );
    const before = await setOutcome('no_decision');
    expect(await decisions()).toEqual([null, null]);
    await setOutcome('revise');
    expect(await decisions()).toEqual(['Revision', 'Revision']);
    await setOutcome(before);
    const desc = keys(await q('dir=desc&search=PGX-9'));
    expect(desc[0]).toBe('PGX-92');
    expect(desc[desc.length - 1]).toBe(
      'PGX-90' === desc[desc.length - 1] ? 'PGX-90' : 'PGX-91',
    );
    const page = await q('limit=1&offset=1&search=PGX-9');
    expect(page.body.rows).toHaveLength(1);
    expect(page.body.total).toBeGreaterThan(1);
    await get(
      '/conferences/pg-2027/chair-papers/review-rows',
      memberToken,
    ).expect(403);
  });

  it('the Reviewers page: committee members with their papers and workload, filtered, sorted and paged; the assignable papers', async () => {
    const u = await t.createUser();
    await t.db.query(
      `insert into conference_members (conference_id, user_id, role, status, expertise) values ($1, $2, 'reviewer', 'active', $3)`,
      [conferenceId, u.id, ['PRT']],
    );
    const idOf = async (no: number) =>
      (
        await t.db.query<{ id: string }>(
          `select id from submissions where conference_id = $1 and paper_no = $2`,
          [conferenceId, no],
        )
      ).rows[0].id;
    const late = await idOf(91);
    const fine = await idOf(92);
    const mk = async (paperId: string, status: string, due: string) =>
      (
        await t.db.query<{ id: string }>(
          `insert into review_assignments (submission_id, reviewer_id, status, due_at) values ($1, $2, $3, $4) returning id`,
          [paperId, u.id, status, due],
        )
      ).rows[0].id;
    const lateAssignment = await mk(late, 'accepted', '2020-01-01T00:00:00Z');
    const sent = await mk(fine, 'submitted', '2099-01-01T00:00:00Z');
    await t.db.query(
      `insert into reviews (assignment_id, submission_id, reviewer_id, score, status, submitted_at) values ($1, $2, $3, 4, 'submitted', now())`,
      [sent, fine, u.id],
    );
    const q = (rest = '') =>
      get(`/conferences/pg-2027/chair-papers/reviewer-rows?${rest}`).expect(
        200,
      );
    const mine = (res: { body: { rows: Array<{ userId: string }> } }) =>
      res.body.rows.find((r) => r.userId === u.id) as unknown as {
        assigned: number;
        done: number;
        overdueNow: number;
        reviewStatus: string;
        papers: Array<{ paperId: string; state: string; assignmentId: string }>;
        tracks: string[];
      };
    const all = await q();
    expect(all.body.all).toBeGreaterThanOrEqual(2);
    expect(all.body.canAssign).toBe(true);
    const row = mine(all);
    expect(row).toMatchObject({
      assigned: 2,
      done: 1,
      overdueNow: 1,
      reviewStatus: 'in_progress',
      tracks: ['PRT'],
    });
    expect(row.papers.map((x) => [x.paperId, x.state])).toEqual([
      ['PGX-91', 'overdue'],
      ['PGX-92', 'done'],
    ]);
    // Each paper carries its review assignment, so the page can send that reviewer a reminder.
    expect(row.papers.map((x) => x.assignmentId)).toEqual([
      lateAssignment,
      sent,
    ]);
    expect(mine(await q('ontime=overdue'))).toBeDefined();
    expect(mine(await q('load=alldone'))).toBeUndefined();
    expect(mine(await q('load=none'))).toBeUndefined();
    expect(mine(await q('status=in_progress'))).toBeDefined();
    expect(mine(await q('track=Nope'))).toBeUndefined();
    expect(mine(await q('track=PRT'))).toBeDefined();
    expect(
      (await q('track=Nope')).body.rows.every(
        (r: { tracks: string[] }) =>
          !r.tracks.length || r.tracks.includes('Nope'),
      ),
    ).toBe(true);
    const byLoad = await q('sort=assigned&dir=desc&limit=1');
    expect(byLoad.body.rows[0].userId).toBe(u.id);
    expect(byLoad.body.total).toBe(all.body.total);
    await get(
      '/conferences/pg-2027/chair-papers/reviewer-rows',
      memberToken,
    ).expect(403);
    // A paper still in the screening (its plagiarism check is not cleared) is never offered: only cleared ones can take a reviewer.
    await paper(93, 'submitted', 'no_decision', 'PRT', 'Still in screening');
    // The papers a reviewer can be given: not decided, past the upload step and through the plagiarism check; searched by id, title and track together.
    const assignable = await get(
      '/conferences/pg-2027/chair-papers?list=peer&prFilter=assignable&prQ=prt',
    ).expect(200);
    expect(
      assignable.body.papers.map((x: { paperId: string }) => x.paperId),
    ).toEqual(['PGX-90']);
    // PGX-91 and PGX-92 each have the one reviewer this conference asks for (target 1), so they take no more and are not offered.
    const none = await get(
      '/conferences/pg-2027/chair-papers?list=peer&prFilter=assignable&prQ=zzzz',
    ).expect(200);
    expect(none.body.total).toBe(0);
    const screening = await get(
      '/conferences/pg-2027/chair-papers?list=peer&prFilter=assignable&prQ=screening',
    ).expect(200);
    expect(screening.body.total).toBe(0);
  });

  it('the review board can be kept to some papers', async () => {
    const ids = await get(
      '/conferences/pg-2027/chair-papers?idsOnly=true',
    ).expect(200);
    const some = ids.body.ids.slice(0, 2).join(',');
    const res = await get(
      `/conferences/pg-2027/review-board?papers=${some}`,
    ).expect(200);
    expect(res.body.papers).toHaveLength(2);
    const all = await get('/conferences/pg-2027/review-board').expect(200);
    expect(all.body.papers.length).toBeGreaterThan(2);
  });

  it('chair-overview can leave the papers out', async () => {
    const res = await get(
      '/conferences/pg-2027/chair-overview?papers=none',
    ).expect(200);
    expect(res.body.papers).toEqual([]);
    expect(res.body).toHaveProperty('decisionTypes');
  });

  it('chair-overview can return just one paper, and the id list carries the paper ids', async () => {
    const list = await get(
      '/conferences/pg-2027/chair-papers?idsOnly=true',
    ).expect(200);
    expect(list.body.labels).toHaveLength(list.body.ids.length);
    const label = list.body.labels[1] as string;
    const one = await get(
      `/conferences/pg-2027/chair-overview?paper=${label}`,
    ).expect(200);
    expect(one.body.papers).toHaveLength(1);
    expect(one.body.papers[0].id).toBe(list.body.ids[1]);
    expect(one.body.papers[0].paperId).toBe(label);
    expect(one.body).toHaveProperty('decisionTypes');
    const none = await get(
      '/conferences/pg-2027/chair-overview?paper=NOPE-999',
    ).expect(200);
    expect(none.body.papers).toEqual([]);
  });
});
