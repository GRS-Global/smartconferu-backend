import request from 'supertest';
import { AiCoreService } from '../src/modules/ai/ai-core.service.js';
import { FakeAi, textPdf } from './support/fake-ai.js';
import {
  createTestApp,
  type TestApp,
  type TestUser,
} from './support/test-app.js';

describe('AI features (against a fake Claude and Voyage)', () => {
  let t: TestApp;
  const fake = new FakeAi();

  beforeAll(async () => {
    const url = await fake.start();
    t = await createTestApp({
      ANTHROPIC_API_KEY: 'test-key',
      ANTHROPIC_BASE_URL: url,
      VOYAGE_API_KEY: 'test-key',
      VOYAGE_BASE_URL: url,
    });
    // Retries after a 429 wait milliseconds here, not seconds.
    t.app.get(AiCoreService).retryMs = [5, 5, 5];
  });
  afterAll(async () => {
    await t.close();
    await fake.stop();
  });
  afterEach(async () => {
    await t.reset();
    fake.calls.length = 0;
    fake.refuse = false;
    fake.embedBusy = 0;
    fake.answer = () => ({});
  });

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
    upload: (submissionId: string, data: Buffer, name: string) =>
      http()
        .post(api(`/submissions/${submissionId}/files`))
        .set('Authorization', `Bearer ${token}`)
        .attach('file', data, name),
  });

  const usage = async (feature: string) =>
    (
      await t.db.query<{ status: string; input_tokens: number }>(
        'select status, input_tokens from ai_usage where feature = $1',
        [feature],
      )
    ).rows;

  const sections = [
    'Graph Networks for Protein Folding',
    'Abstract',
    ...Array(6).fill(
      'We study protein folding with graph neural networks and report accuracy on two public benchmarks.',
    ),
    '1. Introduction',
    ...Array(8).fill(
      'Protein structure prediction matters for drug design and biology, and graph models capture residue contacts well.',
    ),
    '2. Method',
    ...Array(8).fill(
      'Our model passes messages between residues for twelve rounds and is trained with a contact loss on CATH data.',
    ),
  ];

  /** A conference with one paper (a real text PDF uploaded), and its chair and author. */
  async function paperWithPdf(acronym = 'ICX 2027') {
    const chair = await person();
    const author = await person();
    const admin = await t.createUser();
    await t.db.query('update users set is_super_admin = true where id = $1', [
      admin.id,
    ]);
    await t.db.query(
      `insert into user_mfa (user_id, totp_secret, enabled_at) values ($1, 'x', now())`,
      [admin.id],
    );
    const created = await as(chair.token)
      .post('/conferences', {
        acronym,
        title: 'International Conference X 2027',
        startDate: '2027-06-01',
        endDate: '2027-06-03',
      })
      .expect(201);
    const conferenceId = created.body.id as string;
    await as(await t.tokenFor(admin.id, true))
      .post(`/admin/conferences/${conferenceId}/decision`, { approve: true })
      .expect(204);
    await as(chair.token)
      .post(`/conferences/${conferenceId}/cfp/publish`)
      .expect(200);
    await as(await t.tokenFor(admin.id, true))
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
            name: 'A',
            email: author.email,
            corresponding: true,
          },
        ],
      })
      .expect(201);
    const submissionId = paper.body.id as string;
    await as(author.token)
      .upload(submissionId, textPdf(sections), 'paper.pdf')
      .expect(201);
    return { chair, author, conferenceId, submissionId };
  }

  const digest = {
    summary: 'The paper applies graph networks to protein folding.',
    claims: ['Graph networks fold proteins'],
    methods: ['Message passing'],
    datasets: ['CATH'],
    limitations: [],
  };

  it('fills the submission form from the paper text and records the usage', async () => {
    const user = await person();
    fake.answer = () => ({
      title: 'Graph Networks',
      abstract: 'An abstract.',
      keywords: ['GNN'],
      authors: [
        {
          city: 'Pune',
          name: 'Ada',
          affiliation: 'MIT',
          country: 'United States',
          email: 'ada@mit.edu',
          corresponding: true,
        },
      ],
    });
    const res = await as(user.token)
      .post('/ai/paper-metadata', { text: 'Graph Networks\nAda, MIT' })
      .expect(200);
    expect(res.body).toMatchObject({
      title: 'Graph Networks',
      keywords: ['GNN'],
    });
    const [sent] = fake.messages();
    expect(sent.model).toBe('claude-haiku-5-5');
    expect(sent.output_config).toMatchObject({
      format: { type: 'json_schema' },
    });
    expect(await usage('paper_form_fill')).toEqual([
      { status: 'ok', input_tokens: 100 },
    ]);
  });

  it('suggests only new topics, and says when the model declines', async () => {
    const user = await person();
    fake.answer = () => ({
      topics: ['Federated Learning.', 'Edge AI', 'edge ai', 'Robotics'],
    });
    const res = await as(user.token)
      .post('/ai/topics', {
        title: 'AI Systems 2027',
        existing: ['Robotics'],
        count: 5,
      })
      .expect(200);
    expect(res.body).toEqual({ topics: ['Federated Learning', 'Edge AI'] });
    await as(user.token).post('/ai/topics', {}).expect(400);

    fake.refuse = true;
    const declined = await as(user.token)
      .post('/ai/topics', { title: 'AI Systems 2027' })
      .expect(422);
    expect(declined.body.code).toBe('AI_FAILED');
  });

  it('writes a one-line conference summary, and needs something to go on', async () => {
    const user = await person();
    fake.answer = () => ({
      summary: '  A conference on AI systems\n for researchers.  ',
    });
    const res = await as(user.token)
      .post('/ai/summary', { title: 'AI Systems 2027', topics: ['Edge AI'] })
      .expect(200);
    expect(res.body).toEqual({
      summary: 'A conference on AI systems for researchers.',
    });
    await as(user.token).post('/ai/summary', {}).expect(400);
  });

  it('writes and improves a conference email with only the merge fields that email fills, for its chair', async () => {
    const { chair, author, conferenceId } = await paperWithPdf();
    fake.answer = () => ({
      subject: '[{{conference_acronym}}] Invitation to review {{made_up}}',
      body: '<p>Dear {{first_name}},</p><script>x()</script><p onclick="a()">Please review {{paper_title}} on <a href="javascript:x()">this page</a> {{unknown_field}}.</p>',
    });
    // A new email of the chair's own: the fields of a custom email.
    const made = await as(chair.token)
      .post('/ai/email-template', {
        conferenceId,
        instruction: 'Invite a reviewer to review a paper',
        tone: 'friendly',
      })
      .expect(200);
    expect(made.body.subject).toBe(
      '[{{conference_acronym}}] Invitation to review',
    );
    expect(made.body.body).toBe(
      '<p>Dear {{first_name}},</p><p>Please review {{paper_title}} on <a>this page</a> .</p>',
    );
    expect(made.body.removedFields.sort()).toEqual([
      'made_up',
      'unknown_field',
    ]);
    const prompt = JSON.stringify(fake.calls.at(-1)?.body);
    expect(prompt).toContain('{{paper_title}}');
    expect(prompt).toContain('Write a new email.');
    expect(prompt).not.toContain('{{decision}}');
    // Improving an existing email sends it along; a platform email offers its own fields.
    await as(chair.token)
      .post('/ai/email-template', {
        conferenceId,
        emailKey: 'screeningCorrection',
        currentSubject: 'Hello',
        currentBody: '<p>Dear Author</p>',
      })
      .expect(200);
    const improving = JSON.stringify(fake.calls.at(-1)?.body);
    expect(improving).toContain('Improve this email.');
    expect(improving).toContain('{{problem_list}}');
    expect(await usage('email_template')).toHaveLength(2);
    // The page knows the conference by its slug.
    const slug = (await as(chair.token).get(`/conferences/${conferenceId}`))
      .body.slug as string;
    await as(chair.token)
      .post('/ai/email-template', { conferenceId: slug, instruction: 'Hello' })
      .expect(200);
    await as(chair.token)
      .post('/ai/email-template', {
        conferenceId: 'no-such-one',
        instruction: 'Hello',
      })
      .expect(404);
    // Nothing to go on, and not a chair.
    await as(chair.token)
      .post('/ai/email-template', { conferenceId })
      .expect(400);
    await as(author.token)
      .post('/ai/email-template', { conferenceId, instruction: 'Hi' })
      .expect(403);
  });

  it('polishes a review into three versions', async () => {
    const user = await person();
    fake.answer = () => ({
      versions: [
        { style: 'Polished', text: 'Good paper. Clear method. Accept.' },
        { style: 'Concise', text: 'Good. Clear. Accept.' },
        {
          style: 'Structured',
          text: 'Summary: good. Strengths: clear. Verdict: accept.',
        },
      ],
      improvements: ['Fixed grammar'],
      suggestions: [],
    });
    const res = await as(user.token)
      .post('/ai/review-enhance', {
        review: 'good paper. method is clear. i would accept it.',
      })
      .expect(200);
    expect(res.body).toMatchObject({
      enhancedReview: 'Good paper. Clear method. Accept.',
      context: 'none',
      usage: { calls: 1 },
    });
    expect(res.body.versions).toHaveLength(3);
  });

  it('never returns a polished version that changes a number', async () => {
    const user = await person();
    const version = (style: string, text: string) => ({ style, text });
    const answer = (...versions: { style: string; text: string }[]) => ({
      versions,
      improvements: [],
      suggestions: [],
    });
    const send = () =>
      as(user.token).post('/ai/review-enhance', {
        review: 'the accuracy are 92% in Table 2.',
      });

    // One wrong version: asked again, and only the right one is offered.
    fake.answer = () =>
      answer(
        version('Polished', 'The accuracy is 92% in Table 2.'),
        version('Concise', 'Accuracy is 95% (Table 2).'),
      );
    const res = await send().expect(200);
    expect(res.body.usage.calls).toBe(2);
    expect(res.body.versions).toEqual([
      version('Polished', 'The accuracy is 92% in Table 2.'),
    ]);

    // All wrong: nothing is offered.
    fake.answer = () => answer(version('Polished', 'The accuracy is 95%.'));
    const none = await send();
    expect(none.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(none.body)).toContain('changing its numbers');
  });

  it('never lets the model touch an equation of a review', async () => {
    const user = await person();
    const eq = '\\(\\frac{a}{b} \\\\ 95\\)';
    const send = () =>
      as(user.token).post('/ai/review-enhance', {
        review: `the loss ${eq} are wrong.`,
      });
    fake.answer = () => {
      return {
        versions: [
          { style: 'Polished', text: 'The loss ⟦EQ1⟧ is wrong.' },
          { style: 'Concise', text: 'The loss is wrong.' },
        ],
        improvements: [],
        suggestions: ['What does ⟦EQ1⟧ stand for?'],
      };
    };
    const res = await send().expect(200);
    expect(res.body.versions).toEqual([
      { style: 'Polished', text: `The loss ${eq} is wrong.` },
    ]);
    expect(res.body.suggestions).toEqual([
      'What does \\frac{a}{b} \\\\ 95 stand for?',
    ]);
  });

  it('prepares a paper and answers questions about it for its chairs', async () => {
    const { chair, author, submissionId } = await paperWithPdf();
    await as(chair.token)
      .post(`/submissions/${submissionId}/ai/chat`, { question: 'Which data?' })
      .expect(409);

    fake.answer = () => digest;
    const ingested = await as(author.token)
      .post(`/submissions/${submissionId}/ai/ingest`)
      .expect(200);
    expect(ingested.body).toMatchObject({ digest: true });
    expect(ingested.body.chunks).toBeGreaterThan(0);
    const again = await as(chair.token)
      .post(`/submissions/${submissionId}/ai/ingest`)
      .expect(200);
    expect(again.body.skipped).toBe(true);

    fake.answer = () => 'It uses CATH data [2. Method].';
    const answer = await as(chair.token)
      .post(`/submissions/${submissionId}/ai/chat`, {
        question: 'Which data is the model trained on?',
        history: [
          {
            role: 'assistant',
            content: 'dropped: history starts with the user',
          },
        ],
      })
      .expect(200);
    expect(answer.body.answer).toBe('It uses CATH data [2. Method].');
    expect(answer.body.sources[0]).toMatchObject({ section: '2. Method' });
    const chat = fake.messages().at(-1)!;
    expect(chat.messages).toHaveLength(1);
    expect(JSON.stringify(chat.system)).toContain('Message passing');

    // Authors can't ask the assistant about their own paper.
    await as(author.token)
      .post(`/submissions/${submissionId}/ai/chat`, { question: 'Is it good?' })
      .expect(403);
    expect((await usage('paper_chat')).length).toBe(2); // embedding + answer
  });

  it("writes a paper's summary when a reviewer is given the paper, for its chairs and reviewers to read", async () => {
    const { chair, author, conferenceId, submissionId } = await paperWithPdf();
    fake.answer = () => digest;
    const summaryUrl = `/submissions/${submissionId}/ai/summary`;
    const before = await as(chair.token).get(summaryUrl).expect(200);
    expect(before.body).toMatchObject({ status: 'none', summary: null });

    // A reviewer on the committee who has no paper yet cannot read it.
    const reviewer = await person();
    const member = await as(chair.token)
      .post(`/conferences/${conferenceId}/members`, {
        email: reviewer.email,
        role: 'reviewer',
      })
      .expect(201);
    await as(reviewer.token)
      .post(`/invitations/${member.body.member.id}/accept`)
      .expect(200);
    expect([403, 404]).toContain(
      (await as(reviewer.token).get(summaryUrl)).status,
    );

    // Giving the paper to the reviewer writes the summary in the background.
    await as(chair.token)
      .post(`/submissions/${submissionId}/assignments`, {
        memberIds: [member.body.member.id],
      })
      .expect(200);
    for (let i = 0; i < 50; i += 1) {
      const rows = await t.db.query(
        'select 1 from paper_digests where submission_id = $1',
        [submissionId],
      );
      if (rows.rows.length) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const read = await as(reviewer.token).get(summaryUrl).expect(200);
    expect(read.body).toMatchObject({
      status: 'ready',
      summary: digest.summary,
      claims: digest.claims,
      methods: digest.methods,
      datasets: digest.datasets,
      limitations: [],
      upToDate: true,
    });
    expect(read.body.updatedAt).not.toBeNull();
    await as(chair.token).get(summaryUrl).expect(200);
    // Authors do not read it; and it was written without the embeddings the chat needs.
    expect([403, 404]).toContain(
      (await as(author.token).get(summaryUrl)).status,
    );
    const chunks = await t.db.query(
      'select count(*)::int as n from paper_chunks where submission_id = $1',
      [submissionId],
    );
    expect(chunks.rows[0]).toEqual({ n: 0 });
    expect((await usage('paper_digest')).length).toBe(1);

    // Assigning another reviewer does not pay for it again.
    const second = await person();
    const m2 = await as(chair.token)
      .post(`/conferences/${conferenceId}/members`, {
        email: second.email,
        role: 'reviewer',
      })
      .expect(201);
    await as(second.token)
      .post(`/invitations/${m2.body.member.id}/accept`)
      .expect(200);
    await as(chair.token)
      .post(`/submissions/${submissionId}/assignments`, {
        memberIds: [m2.body.member.id],
      })
      .expect(200);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect((await usage('paper_digest')).length).toBe(1);
  });

  it('writes the summary on request, and says so when the paper cannot be read', async () => {
    const { chair, author, submissionId } = await paperWithPdf();
    fake.answer = () => digest;
    const written = await as(chair.token)
      .post(`/submissions/${submissionId}/ai/summary`)
      .expect(200);
    expect(written.body).toMatchObject({
      status: 'ready',
      summary: digest.summary,
    });
    // Asked again, it is read from the database.
    await as(chair.token)
      .post(`/submissions/${submissionId}/ai/summary`)
      .expect(200);
    expect((await usage('paper_digest')).length).toBe(1);
    await as(author.token)
      .post(`/submissions/${submissionId}/ai/summary`)
      .expect(403);

    // A scan has no text to summarise.
    const scan = await paperWithPdf('SCAN 2027');
    await t.db.query(
      "update submission_files set file_name = 'paper.docx' where submission_id = $1",
      [scan.submissionId],
    );
    await as(scan.chair.token)
      .post(`/submissions/${scan.submissionId}/ai/summary`)
      .expect(422);
  });

  it('prepares papers that were missed in the background job', async () => {
    const { submissionId } = await paperWithPdf();
    fake.answer = () => digest;
    const run = await t.runJobs();
    expect(run.paperAi).toEqual({ prepared: 1, refreshed: 0, failed: 0 });
    const rows = await t.db.query(
      'select 1 from paper_digests where submission_id = $1',
      [submissionId],
    );
    expect(rows.rows).toHaveLength(1);
    expect((await t.runJobs()).paperAi).toEqual({
      prepared: 0,
      refreshed: 0,
      failed: 0,
    });
  });

  it('embeds with voyage-4 and waits out a busy Voyage (429) before giving up', async () => {
    const { chair, submissionId } = await paperWithPdf();
    fake.answer = () => digest;
    fake.embedBusy = 2;
    await as(chair.token)
      .post(`/submissions/${submissionId}/ai/ingest`)
      .expect(200);
    const sent = fake.embeddings();
    expect(sent).toHaveLength(3); // two 429s, then the answer
    expect(sent.at(-1)).toMatchObject({
      model: 'voyage-4',
      input_type: 'document',
      output_dimension: 1024,
    });
    const models = await t.db.query<{ embedding_model: string }>(
      'select distinct embedding_model from paper_chunks where submission_id = $1',
      [submissionId],
    );
    expect(models.rows).toEqual([{ embedding_model: 'voyage-4' }]);

    // Still busy after every retry: 429 for the app to show, not a broken paper.
    fake.embedBusy = 10;
    fake.answer = () => 'unused';
    const busy = await as(chair.token)
      .post(`/submissions/${submissionId}/ai/chat`, { question: 'Which data?' })
      .expect(429);
    expect(busy.body.code).toBe('RATE_LIMITED');
  });

  it('moves papers prepared with voyage-3.5 to voyage-4 from their stored text, keeping the summary', async () => {
    const old = async (acronym: string) => {
      const p = await paperWithPdf(acronym);
      fake.answer = () => digest;
      await as(p.chair.token)
        .post(`/submissions/${p.submissionId}/ai/ingest`)
        .expect(200);
      // As it was stored before the switch.
      await t.db.query(
        "update paper_chunks set embedding_model = 'voyage-3.5', embedding = array_fill(0.5::real, array[1024])::vector where submission_id = $1",
        [p.submissionId],
      );
      return p;
    };
    const model = async (submissionId: string) =>
      (
        await t.db.query<{ embedding_model: string; n: number }>(
          'select embedding_model, count(*)::int as n from paper_chunks where submission_id = $1 group by 1',
          [submissionId],
        )
      ).rows;
    const a = await old('OLDA 2027');
    const b = await old('OLDB 2027');
    const c = await old('OLDC 2027');
    const chunksOf = (await model(a.submissionId))[0].n;
    const claudeCalls = fake.messages().length;
    fake.calls.length = 0;

    // The background job moves them: embeddings only, no PDF read again, no new summary.
    const run = await t.runJobs();
    expect(run.paperAi).toEqual({ prepared: 0, refreshed: 3, failed: 0 });
    expect(await model(a.submissionId)).toEqual([
      { embedding_model: 'voyage-4', n: chunksOf },
    ]);
    expect(fake.messages()).toHaveLength(0);
    expect(fake.embeddings().every((e) => e.model === 'voyage-4')).toBe(true);
    expect(claudeCalls).toBeGreaterThan(0);
    expect((await t.runJobs()).paperAi).toEqual({
      prepared: 0,
      refreshed: 0,
      failed: 0,
    });

    // A question on a paper not moved yet moves it first, then answers from the right chunks.
    await t.db.query(
      "update paper_chunks set embedding_model = 'voyage-3.5' where submission_id = $1",
      [b.submissionId],
    );
    fake.answer = () => 'It uses CATH data [2. Method].';
    const answer = await as(b.chair.token)
      .post(`/submissions/${b.submissionId}/ai/chat`, {
        question: 'Which data is the model trained on?',
      })
      .expect(200);
    expect(answer.body.answer).toBe('It uses CATH data [2. Method].');
    expect(answer.body.sources[0]).toMatchObject({ section: '2. Method' });
    expect((await model(b.submissionId))[0].embedding_model).toBe('voyage-4');

    // "Prepare for AI" on an old paper only embeds again; the summary stays.
    await t.db.query(
      "update paper_chunks set embedding_model = 'voyage-3.5' where submission_id = $1",
      [c.submissionId],
    );
    fake.calls.length = 0;
    const again = await as(c.chair.token)
      .post(`/submissions/${c.submissionId}/ai/ingest`)
      .expect(200);
    expect(again.body).toMatchObject({ refreshed: true });
    expect(fake.messages()).toHaveLength(0);
    expect((await model(c.submissionId))[0].embedding_model).toBe('voyage-4');
    const skipped = await as(c.chair.token)
      .post(`/submissions/${c.submissionId}/ai/ingest`)
      .expect(200);
    expect(skipped.body.skipped).toBe(true);
  });

  it('refuses to read websites on private addresses', async () => {
    const user = await person();
    const res = await as(user.token)
      .post('/ai/conference-from-website', { url: 'http://127.0.0.1:8080/' })
      .expect(422);
    expect(res.body.message).toBe("That address isn't a public website.");
    expect(fake.messages()).toHaveLength(0);
  });
});
