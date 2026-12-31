import request from 'supertest';
import {
  createTestApp,
  type TestApp,
  type TestUser,
} from './support/test-app.js';
import { textPdf } from './support/fake-ai.js';
import {
  TEMPLATE_ALSO_FILLED,
  TEMPLATE_FIELDS,
} from '../src/core/email/template-fields.js';
import { DEFAULT_TEMPLATES } from '../src/core/email/default-templates.js';

/** Enough of a PDF for the type check (the API doesn't read papers; the app does). */
/** A real PDF of `pages` pages of English text, so the API can read it back (it checks the browser's automatic-check result against the file). */
const readablePdf = (pages = 10) =>
  textPdf(
    Array.from(
      { length: 14 },
      (_, i) =>
        `This is line ${i + 1} of the paper and it is about the methods that we used in the study of the data`,
    ),
    pages,
  );
const pdf = (tag = 'paper') => Buffer.from(`%PDF-1.7\n% ${tag}\n%%EOF\n`);
/** A .docx starts like any ZIP file. */
const docx = () =>
  Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(200, 1)]);

/** A result as the app's automatic check produces it (src/chair-plagiarism/autoCheck.js). */
function result(over: Record<string, unknown> = {}) {
  return {
    status: 'done',
    pages: 10,
    editable: true,
    english: true,
    column: 'single',
    confidence: { column: 'high', english: 'high' },
    source: { column: 'rules', english: 'rules' },
    missing: [],
    at: new Date().toISOString(),
    ...over,
  };
}

describe('Paper files, screening settings and AI mode', () => {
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
    upload: (
      submissionId: string,
      data: Buffer,
      name: string,
      fields: { supplementary?: boolean; autoCheck?: object | string } = {},
    ) => {
      let req = http()
        .post(api(`/submissions/${submissionId}/files`))
        .set('Authorization', `Bearer ${token}`)
        .attach('file', data, name);
      if (fields.supplementary) req = req.field('supplementary', 'true');
      if (fields.autoCheck) {
        req = req.field(
          'autoCheck',
          typeof fields.autoCheck === 'string'
            ? fields.autoCheck
            : JSON.stringify(fields.autoCheck),
        );
      }
      return req;
    },
  });

  /** A live conference with a published CFP, a paper by `author`, and its chair. */
  async function setup({
    aiMode = false,
    failMode = 'send_back' as 'send_back' | 'leave',
  } = {}) {
    const chair = await person({ firstName: 'Carla', lastName: 'Chair' });
    const author = await person({ firstName: 'Ada', lastName: 'Author' });
    const admin = await person();
    await t.db.query('update users set is_super_admin = true where id = $1', [
      admin.id,
    ]);
    await t.db.query(
      `insert into user_mfa (user_id, totp_secret, enabled_at) values ($1, 'x', now())`,
      [admin.id],
    );
    const created = await as(chair.token)
      .post('/conferences', {
        acronym: 'ICX 2027',
        title: 'International Conference X 2027',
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
    if (aiMode) {
      await as(chair.token)
        .put(`/conferences/${conferenceId}/screening-settings`, {
          settings: { autoInitialCheck: true, autoInitialFail: failMode },
        })
        .expect(200);
    }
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
    await t.sendQueuedEmails();
    t.outbox().length = 0;
    return {
      chair,
      author,
      conferenceId,
      submissionId: paper.body.id as string,
    };
  }

  const uploadChecked = async (
    token: string,
    submissionId: string,
    check: Record<string, unknown> = {},
  ) =>
    (
      await as(token)
        .upload(
          submissionId,
          check.editable === false
            ? textPdf([], Number(check.pages ?? 10))
            : readablePdf(Number(check.pages ?? 10)),
          'paper.pdf',
          { autoCheck: result(check) },
        )
        .expect(201)
    ).body as {
      fileId: string;
      version: number;
      autoCheck: { decision?: { outcome: string; reason?: string } } | null;
    };

  const record = async (submissionId: string, version = 1) =>
    (
      await t.db.query<{ r: Record<string, unknown> | null }>(
        `select screening -> $2::text as r from submissions where id = $1`,
        [submissionId, String(version)],
      )
    ).rows[0].r as {
      check?: Record<string, unknown>;
      correction?: { reasons?: string[] };
    } | null;

  const storedCheck = async (fileId: string) =>
    (
      await t.db.query<{ auto_check: Record<string, unknown> | null }>(
        'select auto_check from submission_files where id = $1',
        [fileId],
      )
    ).rows[0].auto_check as {
      decision?: { outcome: string; reason?: string };
      missing?: string[];
    } | null;

  describe('uploading', () => {
    it('stores each paper version, moves the paper under review and lets readers download it', async () => {
      const { author, chair, submissionId } = await setup();
      const file = pdf('first');
      const first = await as(author.token)
        .upload(submissionId, file, 'my paper.pdf')
        .expect(201);
      expect(first.body).toMatchObject({
        kind: 'paper',
        version: 1,
        fileName: 'my paper.pdf',
        autoCheck: null,
      });
      const paper = await as(author.token)
        .get(`/submissions/${submissionId}`)
        .expect(200);
      expect(paper.body.outcome).toBe('no_decision');
      expect(paper.body.files).toHaveLength(1);

      const second = await uploadChecked(author.token, submissionId);
      expect(second.version).toBe(2);
      const bell = await t.db.query<{ kind: string }>(
        'select kind from notifications where user_id = $1',
        [chair.id],
      );
      expect(bell.rows.map((r) => r.kind)).toContain('new_version');

      const download = await as(chair.token)
        .get(`/submissions/${submissionId}/files/${first.body.fileId}`)
        .buffer(true)
        .parse((res, done) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => done(null, Buffer.concat(chunks)));
        })
        .expect(200);
      expect(download.headers['content-type']).toBe('application/pdf');
      expect(Buffer.compare(download.body as Buffer, file)).toBe(0);
    });

    it('checks the type by content, not only the name, and refuses outsiders and withdrawn papers', async () => {
      const { author, submissionId } = await setup();
      const fake = await as(author.token)
        .upload(submissionId, Buffer.from('not a PDF at all'), 'paper.pdf')
        .expect(400);
      expect(fake.body.message).toBe('Only PDF or Word files can be uploaded.');
      await as(author.token)
        .upload(submissionId, pdf(), 'paper.txt')
        .expect(400);
      // A ZIP is fine as supplementary material, never as the paper.
      await as(author.token)
        .upload(submissionId, docx(), 'extra.zip')
        .expect(400);
      const extra = await as(author.token)
        .upload(submissionId, docx(), 'extra.zip', { supplementary: true })
        .expect(201);
      expect(extra.body.kind).toBe('supplementary');
      await as(author.token)
        .upload(submissionId, docx(), 'paper.docx')
        .expect(201);

      const outsider = await person();
      await as(outsider.token).upload(submissionId, pdf(), 'p.pdf').expect(404);
      await as(outsider.token)
        .get(`/submissions/${submissionId}/files/${extra.body.fileId}`)
        .expect(404);

      await as(author.token)
        .post(`/submissions/${submissionId}/withdraw`)
        .expect(200);
      const late = await as(author.token)
        .upload(submissionId, pdf(), 'p.pdf')
        .expect(422);
      expect(late.body.message).toMatch(/withdrawn/);
    });

    it('refuses a malformed check result from the app, and keeps a valid one as sent', async () => {
      const { author, submissionId } = await setup();
      const bad = await as(author.token)
        .upload(submissionId, pdf(), 'p.pdf', {
          autoCheck: { status: 'done', pages: 0, editable: 'yes' },
        })
        .expect(400);
      expect(bad.body.details.problems).toEqual([
        expect.stringMatching(/pages/),
        expect.stringMatching(/editable/),
      ]);
      await as(author.token)
        .upload(submissionId, pdf(), 'p.pdf', { autoCheck: '{oops' })
        .expect(400);
      // Nothing was stored for the refused uploads.
      expect(
        (await t.db.query('select id from submission_files')).rows,
      ).toHaveLength(0);

      const ok = await uploadChecked(author.token, submissionId, {
        decision: { outcome: 'passed' },
      });
      // The client's own "decision" is never taken; AI mode is off, so nothing is decided.
      expect(ok.autoCheck).toMatchObject({ status: 'done', pages: 10 });
      expect(ok.autoCheck).not.toHaveProperty('decision');
      expect(await record(submissionId)).toBeNull();
    });
  });

  describe('screening settings', () => {
    it('returns the defaults and saves valid changes (chairs only)', async () => {
      const { chair, author, conferenceId } = await setup();
      const url = `/conferences/${conferenceId}/screening-settings`;
      const defaults = await as(chair.token).get(url).expect(200);
      expect(defaults.body).toEqual({
        settings: {
          initialCheck: true,
          plagiarism: true,
          scopeCheck: true,
          autoInitialCheck: false,
          autoInitialFail: 'send_back',
        },
        criteria: expect.objectContaining({
          column: 'single',
          minPages: 8,
          maxPages: 30,
        }),
        aiModeAvailable: true,
      });
      // The author sees the conference, not its settings.
      await as(author.token).get(url).expect(403);

      const saved = await as(chair.token)
        .put(url, { criteria: { column: 'double', doubleMinPages: 5 } })
        .expect(200);
      expect(saved.body.criteria).toMatchObject({
        column: 'double',
        doubleMinPages: 5,
        maxPages: 30,
      });

      // The Scope column of the initial check list is a setting too (on by default).
      const withScope = await as(chair.token)
        .put(url, { settings: { scopeCheck: false } })
        .expect(200);
      expect(withScope.body.settings.scopeCheck).toBe(false);
      expect(withScope.body.settings.initialCheck).toBe(true);

      await as(chair.token)
        .put(url, { criteria: { minPages: 40 } })
        .expect(400);
      await as(chair.token)
        .put(url, { criteria: { column: 'triple' } })
        .expect(400);
      await as(chair.token)
        .put(url, { settings: { autoInitialFail: 'maybe' } })
        .expect(400);
      await as(chair.token)
        .put(url, { criteria: { similarityLimit: 120 } })
        .expect(400);
      await as(chair.token).put(url, { colour: 'blue' }).expect(400);
    });
  });

  describe('automatic reminders to authors', () => {
    const DAY = 86_400_000;
    const isoDay = (d: Date) => d.toISOString().slice(0, 10);
    /** `plusDays` from today at `utc` (default 03:00 UTC = 8:30 in India, where the test author is). */
    const at = (plusDays = 0, utc = '03:00') =>
      new Date(`${isoDay(new Date(Date.now() + plusDays * DAY))}T${utc}:00Z`);
    const keysTo = async (email: string) =>
      (
        await t.db.query<{ template_key: string }>(
          'select template_key from email_log where lower(to_email) = lower($1) order by created_at',
          [email],
        )
      ).rows.map((r) => r.template_key);

    /** A paper whose check asked for a correction, emailed, due in `days` days. */
    async function waitingForCorrection(days: number) {
      const s = await setup();
      await as(s.author.token)
        .upload(s.submissionId, pdf(), 'paper.pdf')
        .expect(201);
      await as(s.chair.token)
        .put(`/submissions/${s.submissionId}/screening/1`, {
          record: {
            check: {
              decision: 'revision',
              editable: true,
              english: true,
              column: 'double',
              pages: '10',
              emailedAt: 'Nov 30, 2026',
            },
            correction: {
              reasons: ['Please use the single column template.'],
              deadline: isoDay(new Date(Date.now() + days * DAY)),
              emailedAt: 'Nov 30, 2026',
            },
          },
        })
        .expect(200);
      await t.sendQueuedEmails();
      t.outbox().length = 0;
      await t.db.query('delete from email_log');
      return s;
    }

    it('reminds an author three days before the deadline and on its last day, once each', async () => {
      const { author } = await waitingForCorrection(3);
      // Three days left: reminder 1 (the default), once.
      const first = await t.runJobs(at());
      expect(first.screeningReminders).toMatchObject({
        remindersDue: 1,
        queued: 1,
      });
      expect(await keysTo(author.email)).toEqual([
        'screeningCorrectionReminder',
      ]);
      await t.runJobs(at());
      expect(await keysTo(author.email)).toHaveLength(1);
      // The last day: reminder 2, the "last chance" email.
      await t.runJobs(at(3));
      expect(await keysTo(author.email)).toEqual([
        'screeningCorrectionReminder',
        'screeningCorrectionLastChance',
      ]);
    });

    it("sends the author's paper with a reminder when the conference switched it on for that reminder", async () => {
      const { chair, author, conferenceId } = await waitingForCorrection(3);
      await as(chair.token)
        .put(
          `/conferences/${conferenceId}/email-templates/screeningCorrectionReminder`,
          { attachPaper: true },
        )
        .expect(200);
      await t.runJobs(at());
      await t.sendQueuedEmails();
      const mail = t.outbox().find((m) => m.to === author.email)!;
      expect(mail.attachments?.map((x) => x.filename)).toEqual(['paper.pdf']);
      // Reminder 2 has its own switch, still off.
      t.outbox().length = 0;
      await t.runJobs(at(3));
      await t.sendQueuedEmails();
      const last = t.outbox().find((m) => m.to === author.email)!;
      expect(last.attachments ?? []).toHaveLength(0);
    });

    it('follows the conference settings, and stops once the author uploaded a new version', async () => {
      const { chair, author, conferenceId, submissionId } =
        await waitingForCorrection(5);
      // Nothing is due five days out with the defaults (3 days, last day).
      expect((await t.runJobs(at())).screeningReminders).toMatchObject({
        remindersDue: 0,
      });
      // Reminder 1 moved to five days before: now it is due.
      await as(chair.token)
        .patch(`/conferences/${conferenceId}/settings`, {
          settings: {
            screeningReminders: {
              initialCheck: {
                reminder1Enabled: true,
                reminder1Days: 5,
                reminder2Enabled: false,
                reminder2Days: 0,
              },
            },
          },
        })
        .expect(200);
      const due = await t.runJobs(at());
      expect(due.screeningReminders).toMatchObject({ remindersDue: 1 });
      expect(await keysTo(author.email)).toEqual([
        'screeningCorrectionReminder',
      ]);
      // Both reminders off: nothing, even on the day.
      await t.db.query('delete from email_log');
      await as(chair.token)
        .patch(`/conferences/${conferenceId}/settings`, {
          settings: {
            screeningReminders: {
              initialCheck: {
                reminder1Enabled: false,
                reminder2Enabled: false,
              },
            },
          },
        })
        .expect(200);
      expect((await t.runJobs(at())).screeningReminders).toMatchObject({
        remindersDue: 0,
        queued: 0,
      });
      // A new version from the author ends the wait: no record for it yet, so nothing to remind about.
      await as(chair.token)
        .patch(`/conferences/${conferenceId}/settings`, {
          settings: { screeningReminders: null },
        })
        .expect(200);
      await as(author.token)
        .upload(submissionId, pdf(), 'paper-v2.pdf')
        .expect(201);
      await t.db.query('delete from email_log');
      expect((await t.runJobs(at(5))).screeningReminders).toMatchObject({
        remindersDue: 0,
      });
    });

    it("sends each author's reminder at 8:00 in their own time zone, their device's first", async () => {
      const { author, submissionId } = await waitingForCorrection(3);
      // A corresponding co-author with no account, at Stanford: Pacific time from the affiliation.
      await t.db.query(
        `insert into submission_authors (submission_id, position, name, email, affiliation, city, country, is_corresponding)
         values ($1, 5, 'Sam Stanford', 'sam@stanford.example', 'Stanford University', 'Stanford', 'United States', true)`,
        [submissionId],
      );
      const bells = async () =>
        Number(
          (
            await t.db.query<{ n: number }>(
              "select count(*)::int as n from notifications where kind = 'screening' and submission_id = $1",
              [submissionId],
            )
          ).rows[0].n,
        );
      const before = await bells();

      // 7:30 in India, the evening before in California: nobody yet.
      expect(
        (await t.runJobs(at(0, '02:00'))).screeningReminders,
      ).toMatchObject({ remindersDue: 0, queued: 0 });
      // 8:30 in India: the Indian author only.
      expect(
        (await t.runJobs(at(0, '03:00'))).screeningReminders,
      ).toMatchObject({ remindersDue: 1, queued: 1 });
      expect(await keysTo(author.email)).toEqual([
        'screeningCorrectionReminder',
      ]);
      expect(await keysTo('sam@stanford.example')).toEqual([]);
      // 9:10 in California (10:10 in summer): now Sam, and India not again.
      await t.runJobs(at(0, '17:10'));
      expect(await keysTo('sam@stanford.example')).toEqual([
        'screeningCorrectionReminder',
      ]);
      expect(await keysTo(author.email)).toHaveLength(1);
      // One bell for the reminder, however many authors it reached.
      expect((await bells()) - before).toBe(1);

      // The Indian author's affiliation says India, but their device says New York: their
      // next reminder (the last day) follows the device.
      await as(author.token)
        .put('/me/time-zone', { timeZone: 'America/New_York' })
        .expect(204);
      await as(author.token)
        .put('/me/time-zone', { timeZone: 'Mars/Base' })
        .expect(422);
      expect(
        (await t.runJobs(at(3, '03:00'))).screeningReminders,
      ).toMatchObject({ queued: 0 }); // 22:00 the day before in New York
      await t.runJobs(at(3, '14:00')); // 9:00 or 10:00 in New York
      expect(await keysTo(author.email)).toEqual([
        'screeningCorrectionReminder',
        'screeningCorrectionLastChance',
      ]);
    });

    it("never reminds a chair who submitted the paper on the authors' behalf", async () => {
      const { chair, author, submissionId } = await waitingForCorrection(3);
      await t.db.query(
        `update submissions set submitter_id = $2, details = details || '{"onBehalf": true}'::jsonb where id = $1`,
        [submissionId, chair.id],
      );
      await t.db.query(
        'update submission_authors set is_corresponding = true where submission_id = $1 and lower(email) = lower($2)',
        [submissionId, author.email],
      );
      await t.runJobs(at());
      expect(await keysTo(author.email)).toEqual([
        'screeningCorrectionReminder',
      ]);
      expect(await keysTo(chair.email)).toEqual([]);
      const chairBells = await t.db.query(
        "select 1 from notifications where kind = 'screening' and user_id = $1",
        [chair.id],
      );
      expect(chairBells.rows).toHaveLength(0);
    });
  });

  describe('screening records (manual initial check)', () => {
    it('checks a record before saving it', async () => {
      const { chair, author, submissionId } = await setup();
      const url = `/submissions/${submissionId}/screening/1`;
      const noFile = await as(chair.token)
        .put(url, { record: { check: {} } })
        .expect(400);
      expect(noFile.body.message).toBe('This paper has no file to screen yet.');

      await as(author.token)
        .upload(submissionId, pdf(), 'paper.pdf')
        .expect(201);
      await as(chair.token)
        .put(`/submissions/${submissionId}/screening/2`, { record: {} })
        .expect(400);
      const bad = await as(chair.token)
        .put(url, {
          record: {
            check: {
              decision: 'maybe',
              pages: -3,
              english: 'yes',
              scope: 'maybe',
            },
            report: { similarity: 140 },
            paths: { 'report.pdf': 'other-conference/x/report.pdf' },
          },
        })
        .expect(400);
      expect(bad.body.details.problems).toEqual(
        expect.arrayContaining([
          expect.stringMatching(/check.decision/),
          expect.stringMatching(/check.pages/),
          expect.stringMatching(/check.english/),
          expect.stringMatching(/check.scope/),
          expect.stringMatching(/report.similarity/),
          expect.stringMatching(/paths/),
          expect.stringMatching(/once the initial check has passed/),
        ]),
      );

      const saved = await as(chair.token)
        .put(url, {
          record: {
            check: {
              decision: 'passed',
              editable: true,
              english: true,
              scope: true,
              column: 'single',
              pages: '10',
            },
            at: 'Oct 9, 2026',
          },
        })
        .expect(200);
      expect(saved.body.screening['1'].check).toMatchObject({
        decision: 'passed',
        chairSet: true,
        scope: true,
      });
      // Scope may also be undecided again (null).
      const undecided = await as(chair.token)
        .put(url, {
          record: {
            check: {
              decision: 'passed',
              editable: true,
              english: true,
              scope: null,
              column: 'single',
              pages: '10',
            },
          },
        })
        .expect(200);
      expect(undecided.body.screening['1'].check.scope).toBeNull();
    });
  });

  describe('automatic reminders after a plagiarism revision', () => {
    const DAY = 86_400_000;
    const isoDay = (d: Date) => d.toISOString().slice(0, 10);
    /** `plusDays` from today at `utc` (default 03:00 UTC = 8:30 in India, where the test author is): reminders go at 8:00 in the author's own time zone. */
    const at = (plusDays = 0, utc = '03:00') =>
      new Date(`${isoDay(new Date(Date.now() + plusDays * DAY))}T${utc}:00Z`);
    const keysTo = async (email: string) =>
      (
        await t.db.query<{ template_key: string }>(
          'select template_key from email_log where lower(to_email) = lower($1) order by created_at',
          [email],
        )
      ).rows.map((r) => r.template_key);

    const recordDue = (days: number) => ({
      record: {
        check: { decision: 'passed' },
        report: { similarity: 40, ai: 5 },
        outcome: {
          kind: 'revision',
          emailedAt: 'Dec 1, 2026',
          deadline: isoDay(new Date(Date.now() + days * DAY)),
        },
      },
    });

    /** A paper whose plagiarism check asked for a revision, emailed, with "New Version Due By" in `days` days. */
    async function waitingForRevision(days: number) {
      const s = await setup();
      await as(s.author.token)
        .upload(s.submissionId, pdf(), 'paper.pdf')
        .expect(201);
      await as(s.chair.token)
        .put(`/submissions/${s.submissionId}/screening/1`, recordDue(days))
        .expect(200);
      await t.sendQueuedEmails();
      t.outbox().length = 0;
      await t.db.query('delete from email_log');
      return s;
    }

    it('stops the reminders of version 1 once the author has uploaded version 2', async () => {
      const { author, submissionId } = await waitingForRevision(3);
      // Version 1's reminder 1 goes out...
      expect((await t.runJobs(at())).screeningReminders).toMatchObject({
        queued: 1,
      });
      // ...then the author sends version 2: nothing more is sent for version 1, on its last day either.
      await t.db.query('delete from email_log');
      await as(author.token)
        .upload(submissionId, pdf(), 'paper-v2.pdf')
        .expect(201);
      expect((await t.runJobs(at(3))).screeningReminders).toMatchObject({
        remindersDue: 0,
        queued: 0,
      });
      expect(await keysTo(author.email)).toEqual([]);
    });

    it('sends reminder 1 three days before the due date and reminder 2 on the last day, once each', async () => {
      const { author } = await waitingForRevision(3);
      const first = await t.runJobs(at());
      expect(first.screeningReminders).toMatchObject({
        remindersDue: 1,
        queued: 1,
      });
      expect(await keysTo(author.email)).toEqual(['screeningRevisionReminder']);
      await t.runJobs(at());
      expect(await keysTo(author.email)).toHaveLength(1);
      await t.runJobs(at(3));
      expect(await keysTo(author.email)).toEqual([
        'screeningRevisionReminder',
        'screeningRevisionLastChance',
      ]);
    });

    it('sends nothing at all when the revised paper comes before reminder 1', async () => {
      const { author, submissionId } = await waitingForRevision(5);
      // The author sends the revised version two days into the wait, before reminder 1 (3 days before the due date).
      await as(author.token)
        .upload(submissionId, pdf(), 'paper-v2.pdf')
        .expect(201);
      await t.db.query('delete from email_log');
      // Reminder 1's day (due - 3 days) and the last day (due): neither goes.
      expect((await t.runJobs(at(2))).screeningReminders).toMatchObject({
        remindersDue: 0,
        queued: 0,
      });
      expect((await t.runJobs(at(5))).screeningReminders).toMatchObject({
        remindersDue: 0,
        queued: 0,
      });
      expect(await keysTo(author.email)).toEqual([]);
    });

    it('sends reminder 2 only when the revised paper comes between the two reminders', async () => {
      const { author, submissionId } = await waitingForRevision(3);
      await t.runJobs(at());
      expect(await keysTo(author.email)).toEqual(['screeningRevisionReminder']);
      await as(author.token)
        .upload(submissionId, pdf(), 'paper-v2.pdf')
        .expect(201);
      await t.db.query('delete from email_log');
      await t.runJobs(at(3));
      expect(await keysTo(author.email)).toEqual([]);
    });

    it("goes out at 8:00 in the author's own time zone, not before", async () => {
      const { author } = await waitingForRevision(3);
      // 7:30 in India (the test author's zone): too early, nothing.
      expect(
        (await t.runJobs(at(0, '02:00'))).screeningReminders,
      ).toMatchObject({ remindersDue: 0, queued: 0 });
      expect(await keysTo(author.email)).toEqual([]);
      // 8:30 in India: reminder 1.
      expect(
        (await t.runJobs(at(0, '03:00'))).screeningReminders,
      ).toMatchObject({ remindersDue: 1, queued: 1 });
      expect(await keysTo(author.email)).toEqual(['screeningRevisionReminder']);
    });

    it('follows the due date: moving it moves the reminders', async () => {
      const { chair, author, submissionId } = await waitingForRevision(10);
      // Ten days out nothing is due.
      expect((await t.runJobs(at())).screeningReminders).toMatchObject({
        remindersDue: 0,
      });
      // The chair sets a new due date three days away (a "Last chance" email with a new date does this).
      await as(chair.token)
        .put(`/submissions/${submissionId}/screening/1`, recordDue(3))
        .expect(200);
      await t.db.query('delete from email_log');
      expect((await t.runJobs(at())).screeningReminders).toMatchObject({
        remindersDue: 1,
        queued: 1,
      });
      expect(await keysTo(author.email)).toEqual(['screeningRevisionReminder']);
    });
  });

  describe('the Plagiarism Check revision email', () => {
    /** A paper whose plagiarism check asked for a revision, the report's figures in the record; the email the author got. */
    async function revisionEmail(
      figures: { similarity: number | null; ai: number | null },
      options: { contact?: string | null; limits?: object } = {},
    ) {
      const s = await setup();
      await t.db.query(
        `update conferences set city = 'London', country = 'United Kingdom', contact_email = $2,
           details = details || '{"timezone":"London | GMT +00:00"}'::jsonb
         where id = $1`,
        [
          s.conferenceId,
          options.contact === undefined
            ? 'support@icx.example.test'
            : options.contact,
        ],
      );
      if (options.limits) {
        await as(s.chair.token)
          .put(`/conferences/${s.conferenceId}/screening-settings`, {
            criteria: options.limits,
          })
          .expect(200);
      }
      await as(s.author.token)
        .upload(s.submissionId, pdf(), 'paper.pdf')
        .expect(201);
      // The report is stored the real way (read, named after the paper), so the email carries it.
      const stored = await http()
        .post(api(`/submissions/${s.submissionId}/plagiarism-reports`))
        .set('Authorization', `Bearer ${s.chair.token}`)
        .attach(
          'files',
          textPdf(['Integrity Overview', '40% Overall Similarity']),
          'r.pdf',
        )
        .expect(201);
      const file = stored.body.reports[0] as { name: string; path: string };
      await as(s.chair.token)
        .put(`/submissions/${s.submissionId}/screening/1`, {
          record: {
            check: { decision: 'passed' },
            report: { ...figures, files: [file.name], file: file.name },
            paths: { [file.name]: file.path },
            outcome: {
              kind: 'revision',
              deadline: '2027-02-10',
              emailedAt: 'Dec 3, 2026',
            },
          },
        })
        .expect(200);
      await t.sendQueuedEmails();
      t.outbox().length = 0;
      await t.db.query('delete from email_log');
      await http()
        .post(api(`/submissions/${s.submissionId}/screening/1/notify`))
        .set('Authorization', `Bearer ${s.chair.token}`)
        .send({ stage: 'revision', kind: 'main', coAuthors: false })
        .expect(200);
      await t.sendQueuedEmails();
      const mail = t.outbox().find((m) => m.to === s.author.email)!;
      return { ...s, mail };
    }

    it('similarity over its limit: the similarity email alone', async () => {
      const { mail } = await revisionEmail({ similarity: 40, ai: 5 });
      expect(mail.subject).toBe(
        'Similarity - ICX 2027 | Notification for Paper Id – 1',
      );
      expect(mail.text).toContain('Dear Author,');
      expect(mail.text).toContain('Greetings from Team ICX 2027!');
      expect(mail.text).toContain(
        'the overall similarity should generally be within 20%. However, the current similarity level in your manuscript is approximately 40%',
      );
      expect(mail.text).not.toMatch(/AI-paraphrased/);
      expect(mail.text).toContain(
        'Revised Paper Deadline: 10 February 2027, 11:59:59 PM London time',
      );
      expect(mail.text).toContain(
        'The revised manuscript must be submitted only to support@icx.example.test.',
      );
      expect(mail.text).toContain(
        'the plagiarism/similarity report has been attached to this email',
      );
      expect(mail.text).toMatch(
        /Best Regards,\s*Team ICX 2027,\s*London, United Kingdom/,
      );
      expect(mail.attachments?.map((a) => a.filename)).toEqual([
        'icx_1_plagiarism_similarity_report.pdf',
      ]);
      expect(mail.html).not.toContain('&lt;p&gt;');
    });

    it('AI content over its limit: the AI email alone', async () => {
      const { mail } = await revisionEmail({ similarity: 10, ai: 69 });
      expect(mail.subject).toBe(
        'AI - ICX 2027 | Notification for Paper Id – 1',
      );
      expect(mail.text).toContain(
        'the AI-paraphrased content should not exceed 20%. The current report indicates 69% AI-paraphrased content',
      );
      expect(mail.text).not.toMatch(/overall similarity should generally/);
      expect(mail.text).toContain(
        'the relevant report has been attached to this email',
      );
      expect(mail.text).toContain('Thank you for your prompt cooperation.');
    });

    it('both over their limits: one email with both', async () => {
      const { mail } = await revisionEmail({ similarity: 30, ai: 69 });
      expect(mail.subject).toBe(
        'Similarity & AI - ICX 2027 | Notification for Paper Id – 1',
      );
      expect(mail.text).toContain('approximately 30%');
      expect(mail.text).toContain('69% AI-paraphrased content');
      expect(mail.text).toContain(
        'the plagiarism/similarity and AI reports have been attached to this email',
      );
      expect(mail.text).toContain(
        'Kindly ensure that the revised version meets the required similarity and AI-content criteria',
      );
      // Once each: the findings are not repeated.
      expect(mail.text.match(/Greetings from Team/g)).toHaveLength(1);
    });

    it("follows the conference's limits, and claims no figure when none is over its limit", async () => {
      // The chair set the similarity limit to 50: 40% is within it, nothing is over.
      const { mail } = await revisionEmail(
        { similarity: 40, ai: 5 },
        { limits: { similarityLimit: 50 } },
      );
      expect(mail.subject).toBe(
        'Plagiarism - ICX 2027 | Notification for Paper Id – 1',
      );
      expect(mail.text).not.toMatch(/approximately 40%/);
      expect(mail.text).toContain('higher than the conference accepts');
    });

    it('without a contact e-mail it sends the author to the submission page', async () => {
      const { mail } = await revisionEmail(
        { similarity: 40, ai: null },
        { contact: null },
      );
      // {{contact_email}} is then "your submission page: <link>", so the template's sentence still reads well.
      expect(mail.text).toMatch(
        /The revised manuscript must be submitted only to your submission page: https?:\/\//,
      );
    });
  });

  describe('the Plagiarism Check reminders and last chance keep the standard format', () => {
    const DAY = 86_400_000;
    const isoDay = (d: Date) => d.toISOString().slice(0, 10);
    /** `plusDays` from today at 03:00 UTC (8:30 in India, where the test author is): reminders go at 8:00 in the author's zone. */
    const at = (plusDays = 0) =>
      new Date(`${isoDay(new Date(Date.now() + plusDays * DAY))}T03:00:00Z`);
    const mailsTo = async (email: string) =>
      (
        await t.db.query<{
          template_key: string;
          subject: string;
          body: string;
        }>(
          'select template_key, subject, body from email_log where lower(to_email) = lower($1) order by created_at',
          [email],
        )
      ).rows;
    const plain = (html: string) =>
      html
        .replace(/<\/p>|<\/li>|<br>/g, '\n')
        .replace(/<[^>]+>/g, '')
        .replace(/&amp;/g, '&');

    /** A paper whose plagiarism check asked for a revision, the author emailed, due in `days` days. */
    async function waiting(
      figures: { similarity: number | null; ai: number | null },
      days: number,
    ) {
      const s = await setup();
      await t.db.query(
        `update conferences set city = 'London', country = 'United Kingdom', contact_email = 'support@icx.example.test',
           details = details || '{"timezone":"London | GMT +00:00"}'::jsonb
         where id = $1`,
        [s.conferenceId],
      );
      await as(s.author.token)
        .upload(s.submissionId, pdf(), 'paper.pdf')
        .expect(201);
      const record = (day: number) => ({
        record: {
          check: { decision: 'passed' },
          report: { ...figures },
          outcome: {
            kind: 'revision',
            emailedAt: 'Dec 1, 2026',
            deadline: isoDay(new Date(Date.now() + day * DAY)),
          },
        },
      });
      await as(s.chair.token)
        .put(`/submissions/${s.submissionId}/screening/1`, record(days))
        .expect(200);
      await t.sendQueuedEmails();
      await t.db.query('delete from email_log');
      return { ...s, record };
    }

    it("a conference's untouched copy of the old text moves to the new format (0039), an edited copy stays", async () => {
      const { author, conferenceId } = await waiting(
        { similarity: 40, ai: 5 },
        3,
      );
      const old = await t.db.query<{ subject: string; body: string }>(
        `select subject, body from email_templates where key = 'screeningRevisionReminder'`,
      );
      // The old default (0004) copied into the conference by an On/Off switch, as the chair's page did before.
      const oldSubject =
        'Reminder: Next step for your paper – {{submission_id}}';
      const oldBody =
        "<p>Dear {{first_name}},</p><p>Paper ID: {{submission_id}}<br>Title: {{paper_title}}</p><p>Just a friendly nudge: your paper is nearly ready to move forward, and a few small things are left:</p><p>{{revision_reasons}}</p><p>We're keen to see your updated version. The due date is <b>{{revision_deadline}}</b>, and you can upload it here: {{upload_link}}</p><p>Best regards,<br>The {{conference_name}} Team</p>";
      const copy = (key: string, subject: string, body: string) =>
        t.db.query(
          `insert into conference_email_templates (conference_id, key, enabled, subject, body)
           values ($1, $2, true, $3, $4)
           on conflict (conference_id, key) do update set subject = $3, body = $4`,
          [conferenceId, key, subject, body],
        );
      await copy('screeningRevisionReminder', oldSubject, oldBody);
      await copy(
        'screeningRevisionLastChance',
        'My own last chance',
        '<p>Hello, my own text</p>',
      );
      const { readFileSync } = await import('node:fs');
      const sql = readFileSync(
        new URL('../drizzle/0039_plagiarism-email-copies.sql', import.meta.url),
        'utf8',
      );
      for (const statement of sql.split('--> statement-breakpoint')) {
        await t.db.exec(statement);
      }
      const rows = (
        await t.db.query<{ key: string; subject: string; body: string }>(
          'select key, subject, body from conference_email_templates where conference_id = $1',
          [conferenceId],
        )
      ).rows;
      const reminder = rows.find((r) => r.key === 'screeningRevisionReminder');
      expect(reminder?.subject).toBe(old.rows[0].subject);
      expect(reminder?.body).toBe(old.rows[0].body);
      expect(
        rows.find((r) => r.key === 'screeningRevisionLastChance')?.subject,
      ).toBe('My own last chance');
      // The real Reminder 1 now carries the standard format.
      await t.runJobs(at());
      const [mail] = await mailsTo(author.email);
      expect(mail.template_key).toBe('screeningRevisionReminder');
      expect(mail.subject).toBe(
        'Reminder: Similarity - ICX 2027 | Notification for Paper Id – 1',
      );
      expect(plain(mail.body)).toContain('This is a gentle reminder');
    });

    it("the dialog's preview is the real email: it follows the template, the due date being chosen, and equals what is sent", async () => {
      const { chair, author, submissionId, conferenceId } = await waiting(
        { similarity: 40, ai: 5 },
        3,
      );
      const preview = (body: Record<string, unknown>) =>
        http()
          .post(api(`/submissions/${submissionId}/screening/1/preview`))
          .set('Authorization', `Bearer ${chair.token}`)
          .send({ stage: 'revision', ...body });

      // The standard wording while the template is untouched.
      const standard = await preview({ kind: 'reminder' }).expect(200);
      expect(standard.body.subject).toBe(
        'Reminder: Similarity - ICX 2027 | Notification for Paper Id – 1',
      );
      expect(standard.body.text).toContain('This is a gentle reminder');
      expect(standard.body.off).toBe(false);
      expect(standard.body.html).toContain('<html');

      // The due date the chair is choosing, not saved yet, shows in the preview of the main email.
      const dated = await preview({ kind: 'main', deadline: '2027-02-10' });
      expect(dated.body.text).toContain('10 February 2027');

      // The chair edits the template in Email Templates: the preview follows at once, and the real email is the same.
      await as(chair.token)
        .put(
          `/conferences/${conferenceId}/email-templates/screeningRevisionReminder`,
          {
            enabled: true,
            subject: 'My edited reminder for {{submission_id}}',
            body: '<p>Edited text, due {{revision_deadline}}.</p>',
          },
        )
        .expect(200);
      const edited = await preview({ kind: 'reminder' }).expect(200);
      expect(edited.body.subject).toBe('My edited reminder for 1');
      expect(edited.body.text).toContain('Edited text, due');
      expect(edited.body.text).not.toContain('gentle reminder');
      await http()
        .post(api(`/submissions/${submissionId}/screening/1/notify`))
        .set('Authorization', `Bearer ${chair.token}`)
        .send({ stage: 'revision', kind: 'reminder', coAuthors: false })
        .expect(200);
      await t.sendQueuedEmails();
      const mails = await mailsTo(author.email);
      const sent = mails[mails.length - 1];
      expect(sent.subject).toBe(edited.body.subject);
      expect(plain(sent.body).replace(/\s+/g, ' ').trim()).toBe(
        (edited.body.text as string).replace(/\s+/g, ' ').trim(),
      );

      // Turned off in Email Templates: the preview says so.
      await as(chair.token)
        .put(
          `/conferences/${conferenceId}/email-templates/screeningRevisionReminder`,
          {
            enabled: false,
            subject: 'My edited reminder for {{submission_id}}',
            body: '<p>Edited text.</p>',
          },
        )
        .expect(200);
      const off = await preview({ kind: 'reminder' }).expect(200);
      expect(off.body.off).toBe(true);
    });

    it('lets the conference add a reason of its own to the Plagiarism Check revision emails: one reason for the four emails, the reminders follow it, and it can be renamed and deleted', async () => {
      const { chair, author, submissionId, conferenceId } = await waiting(
        { similarity: 40, ai: 5 },
        3,
      );
      const emails = [
        'screeningRevision',
        'screeningRevisionReminder',
        'screeningRevisionLastChance',
        'screeningRevisionFinal',
      ];
      const url = (email: string) =>
        `/conferences/${conferenceId}/email-templates/${email}__x_selfpl1`;
      const templates = async () =>
        (
          await as(chair.token)
            .get(`/conferences/${conferenceId}/email-templates`)
            .expect(200)
        ).body;
      const preview = (kind: string, version?: string) =>
        as(chair.token).post(
          `/submissions/${submissionId}/screening/1/preview`,
          { stage: 'revision', kind, ...(version ? { version } : {}) },
        );

      // One reason, added from the first email, is a tab of all four emails.
      await as(chair.token)
        .put(url('screeningRevision'), {
          label: 'Self-plagiarism',
          subject: 'Self-plagiarism found – {{submission_id}}',
          body: '<p>Dear {{first_name}}, {{paper_title}} reuses your earlier work. Please revise it.</p>',
        })
        .expect(200);
      const listed = await templates();
      for (const email of emails) {
        const e = listed.templates.find(
          (x: { key: string }) => x.key === email,
        );
        expect(e.canAddVersions).toBe(true);
        expect(e.versions).toHaveLength(5);
        expect(e.versions[4]).toMatchObject({
          key: `${email}__x_selfpl1`,
          label: 'Self-plagiarism',
          custom: true,
        });
      }
      expect(listed.versionTemplates).toHaveLength(4);
      // The reminders start from their own "Other reason" words, not from the first email's.
      const reminderRow = listed.versionTemplates.find(
        (v: { key: string }) =>
          v.key === 'screeningRevisionReminder__x_selfpl1',
      );
      expect(reminderRow.subject).not.toContain('Self-plagiarism found');
      // The same name cannot be used twice (also from another email of the family).
      await as(chair.token)
        .put(
          `/conferences/${conferenceId}/email-templates/screeningRevisionFinal__x_selfpl2`,
          {
            label: 'self-plagiarism',
            subject: 'S',
            body: '<p>B</p>',
          },
        )
        .expect(409);

      // Pick it for the first email and send: its words go out; the reminder then follows the same reason.
      const p = await preview('main', 'x_selfpl1').expect(200);
      expect(p.body).toMatchObject({
        version: 'x_selfpl1',
        templateKey: 'screeningRevision__x_selfpl1',
      });
      expect(p.body.versions).toHaveLength(5);
      await as(chair.token)
        .post(`/submissions/${submissionId}/screening/1/notify`, {
          stage: 'revision',
          kind: 'main',
          version: 'x_selfpl1',
        })
        .expect(200);
      const first = await t.db.query<{ subject: string }>(
        'select subject from email_log where to_email = $1 order by created_at desc limit 1',
        [author.email],
      );
      expect(first.rows[0].subject).toMatch(/^Self-plagiarism found – /);
      const reminder = await preview('reminder').expect(200);
      expect(reminder.body).toMatchObject({
        version: 'x_selfpl1',
        templateKey: 'screeningRevisionReminder__x_selfpl1',
      });

      // Renamed from one email, renamed in all of them.
      await as(chair.token)
        .put(url('screeningRevisionFinal'), { label: 'Reused work' })
        .expect(200);
      const renamed = await templates();
      expect(
        renamed.versionTemplates.map((v: { name: string }) => v.name),
      ).toEqual(['Reused work', 'Reused work', 'Reused work', 'Reused work']);

      // Deleted from one email, gone from all of them; a reminder that followed it goes back to the version that fits.
      await http()
        .delete(api(url('screeningRevisionReminder')))
        .set('Authorization', `Bearer ${chair.token}`)
        .expect(200);
      expect((await templates()).versionTemplates).toEqual([]);
      const after = await preview('reminder').expect(200);
      expect(after.body.version).not.toBe('x_selfpl1');
      expect(after.body.versions).toHaveLength(4);
      await preview('main', 'x_selfpl1').expect(400);
    });

    it("sends the author's latest paper with a Plagiarism Check email when the conference switched it on, reasons and reminders included", async () => {
      const { chair, author, submissionId, conferenceId } = await waiting(
        { similarity: 40, ai: 5 },
        3,
      );
      const templates = async () =>
        (
          await as(chair.token)
            .get(`/conferences/${conferenceId}/email-templates`)
            .expect(200)
        ).body;
      const flag = async (email: string) =>
        (await templates()).templates.find(
          (x: { key: string }) => x.key === email,
        ).attachPaper;
      const names = async (kind: string, version?: string) =>
        (
          await as(chair.token)
            .post(`/submissions/${submissionId}/screening/1/preview`, {
              stage: 'revision',
              kind,
              ...(version ? { version } : {}),
            })
            .expect(200)
        ).body.attachments as string[];
      const putAttach = (email: string, on: boolean) =>
        as(chair.token).put(
          `/conferences/${conferenceId}/email-templates/${email}`,
          { attachPaper: on },
        );

      // Off by default; only the screening emails can have it.
      expect(await flag('screeningRevision')).toBe(false);
      expect((await names('main')).some((n) => n === 'paper.pdf')).toBe(false);
      await putAttach('submissionReceived', true).expect(400);

      // On for the first email only: it goes with the report and the paper; the reminders stay as they were.
      await putAttach('screeningRevision', true).expect(200);
      expect(await flag('screeningRevision')).toBe(true);
      expect(await flag('screeningRevisionReminder')).toBe(false);
      // Only the switch was sent: no copy of the email was made for the conference.
      expect(
        (await templates()).templates.find(
          (x: { key: string }) => x.key === 'screeningRevision',
        ).customized,
      ).toBe(false);
      expect(await names('main')).toContain('paper.pdf');
      expect(await names('reminder')).not.toContain('paper.pdf');

      // A reason of the conference's own goes with it too (the switch belongs to the email, not to a reason).
      await as(chair.token)
        .put(
          `/conferences/${conferenceId}/email-templates/screeningRevision__x_withpap`,
          {
            label: 'With paper',
            subject: 'Please revise – {{submission_id}}',
            body: '<p>Dear {{first_name}}, please revise {{paper_title}}.</p>',
          },
        )
        .expect(200);
      expect(await names('main', 'x_withpap')).toContain('paper.pdf');
      await putAttach('screeningRevisionReminder', true).expect(200);
      expect(await names('reminder', 'x_withpap')).toContain('paper.pdf');

      // Sent: the email the author receives carries the paper (and the report).
      await t.sendQueuedEmails();
      t.outbox().length = 0;
      await as(chair.token)
        .post(`/submissions/${submissionId}/screening/1/notify`, {
          stage: 'revision',
          kind: 'main',
        })
        .expect(200);
      await t.sendQueuedEmails();
      const mail = t.outbox().find((m) => m.to === author.email)!;
      expect(mail.attachments?.map((a) => a.filename)).toContain('paper.pdf');
      const logged = await t.db.query<{ attachments: { fileName: string }[] }>(
        'select attachments from email_log where to_email = $1 order by created_at desc limit 1',
        [author.email],
      );
      expect(logged.rows[0].attachments.map((a) => a.fileName)).toContain(
        'paper.pdf',
      );

      // Off again: the paper stays out.
      await putAttach('screeningRevision', false).expect(200);
      expect(await flag('screeningRevision')).toBe(false);
      expect(await names('main')).not.toContain('paper.pdf');
    });

    it('tells the author the Plagiarism Check is passed (optional email), with a wording the conference added, and the paper only when the conference switched that on', async () => {
      const { chair, author, submissionId, conferenceId } = await waiting(
        { similarity: 5, ai: 2 },
        3,
      );
      const preview = (version?: string) =>
        as(chair.token).post(
          `/submissions/${submissionId}/screening/1/preview`,
          { stage: 'clear', kind: 'main', ...(version ? { version } : {}) },
        );
      // The standard email, no reasons or figures: only wordings of the conference's own can be added.
      const first = await preview().expect(200);
      expect(first.body).toMatchObject({
        templateKey: 'screeningPassed',
        version: 'standard',
        attachments: [],
        attachPaper: false,
      });
      expect(first.body.subject).toMatch(/Plagiarism check passed/);
      expect(first.body.versions).toHaveLength(1);
      const listed = (
        await as(chair.token)
          .get(`/conferences/${conferenceId}/email-templates`)
          .expect(200)
      ).body.templates.find(
        (x: { key: string }) => x.key === 'screeningPassed',
      );
      expect(listed.canAddVersions).toBe(true);
      // The paper does not go with it unless the chair switches it on (off by default).
      expect(listed.attachPaper).toBe(false);

      // A wording of the conference's own is a choice, and what is sent when picked.
      await as(chair.token)
        .put(
          `/conferences/${conferenceId}/email-templates/screeningPassed__x_warmcl1`,
          {
            label: 'Warm welcome',
            subject: 'Great news about {{submission_id}}',
            body: '<p>Dear {{first_name}}, {{paper_title}} is clear. Well done!</p>',
          },
        )
        .expect(200);
      const picked = await preview('x_warmcl1').expect(200);
      expect(picked.body).toMatchObject({
        version: 'x_warmcl1',
        templateKey: 'screeningPassed__x_warmcl1',
      });
      expect(picked.body.versions).toHaveLength(2);
      await preview('x_nope9999').expect(400);

      const sent = await as(chair.token)
        .post(`/submissions/${submissionId}/screening/1/notify`, {
          stage: 'clear',
          kind: 'main',
          version: 'x_warmcl1',
        })
        .expect(200);
      expect(sent.body.queued).toBeGreaterThan(0);
      const mail = await t.db.query<{ subject: string }>(
        'select subject from email_log where to_email = $1 order by created_at desc limit 1',
        [author.email],
      );
      expect(mail.rows[0].subject).toMatch(/^Great news about /);
      // With the switch on, the preview names the paper and the email carries it.
      await as(chair.token)
        .put(`/conferences/${conferenceId}/email-templates/screeningPassed`, {
          attachPaper: true,
        })
        .expect(200);
      // The first (no paper) email goes out before the next one is queued.
      await t.sendQueuedEmails();
      const withPaper = await preview('x_warmcl1').expect(200);
      expect(withPaper.body.attachPaper).toBe(true);
      expect(withPaper.body.attachments).toEqual(['paper.pdf']);
      t.outbox().length = 0;
      await as(chair.token)
        .post(`/submissions/${submissionId}/screening/1/notify`, {
          stage: 'clear',
          kind: 'main',
          version: 'x_warmcl1',
        })
        .expect(200);
      await t.sendQueuedEmails();
      const carried = t
        .outbox()
        .filter((m) => m.to === author.email)
        .at(-1)!;
      expect(carried.attachments?.map((x) => x.filename)).toEqual([
        'paper.pdf',
      ]);
      // Sending the standard one needs no version, and the sender must be a chair.
      await as(chair.token)
        .post(`/submissions/${submissionId}/screening/1/notify`, {
          stage: 'clear',
          kind: 'main',
        })
        .expect(200);
      await as(author.token)
        .post(`/submissions/${submissionId}/screening/1/notify`, {
          stage: 'clear',
          kind: 'main',
        })
        .expect(403);
    });

    it('the review screens list the plagiarism reports for chairs and assigned reviewers only', async () => {
      const { chair, author, submissionId, conferenceId } = await setup();
      const reviewer = await person();
      const other = await person();
      await as(author.token)
        .upload(submissionId, pdf(), 'paper.pdf')
        .expect(201);
      const stored = await http()
        .post(api(`/submissions/${submissionId}/plagiarism-reports`))
        .set('Authorization', `Bearer ${chair.token}`)
        .attach(
          'files',
          textPdf(['Integrity Overview', '8% Overall Similarity']),
          'r.pdf',
        )
        .expect(201);
      const file = stored.body.reports[0] as { name: string; path: string };
      await as(chair.token)
        .put(`/submissions/${submissionId}/screening/1`, {
          record: {
            check: { decision: 'passed' },
            report: { similarity: 8, files: [file.name], file: file.name },
            paths: { [file.name]: file.path },
          },
        })
        .expect(200);
      await t.db.query(
        `insert into conference_members (conference_id, user_id, role, status) values ($1, $2, 'reviewer', 'active')`,
        [conferenceId, reviewer.id],
      );
      await t.db.query(
        `insert into review_assignments (submission_id, reviewer_id, status) values ($1, $2, 'accepted')`,
        [submissionId, reviewer.id],
      );
      await t.db.query(
        `update conferences set review_mode = 'single_blind' where id = $1`,
        [conferenceId],
      );
      for (const who of [chair, reviewer]) {
        const res = await as(who.token)
          .get(`/submissions/${submissionId}/plagiarism-reports`)
          .expect(200);
        expect(res.body.reports).toHaveLength(1);
        expect(res.body.reports[0].path).toBe(file.path);
        await as(who.token)
          .get(`/files?path=${encodeURIComponent(file.path)}`)
          .expect(200);
      }
      // Someone with no part in the paper learns nothing.
      await as(other.token)
        .get(`/submissions/${submissionId}/plagiarism-reports`)
        .expect(404);
    });

    it('the plagiarism report goes with the "check passed" email only when the chair asks for it', async () => {
      const { chair, author, submissionId } = await setup();
      await as(author.token)
        .upload(submissionId, pdf(), 'paper.pdf')
        .expect(201);
      const stored = await http()
        .post(api(`/submissions/${submissionId}/plagiarism-reports`))
        .set('Authorization', `Bearer ${chair.token}`)
        .attach(
          'files',
          textPdf(['Integrity Overview', '8% Overall Similarity']),
          'r.pdf',
        )
        .expect(201);
      const file = stored.body.reports[0] as { name: string; path: string };
      await as(chair.token)
        .put(`/submissions/${submissionId}/screening/1`, {
          record: {
            check: { decision: 'passed' },
            report: {
              similarity: 8,
              ai: 1,
              files: [file.name],
              file: file.name,
            },
            paths: { [file.name]: file.path },
            outcome: { kind: 'clear' },
          },
        })
        .expect(200);
      const preview = (attachReport?: boolean) =>
        as(chair.token).post(
          `/submissions/${submissionId}/screening/1/preview`,
          {
            stage: 'clear',
            kind: 'main',
            ...(attachReport ? { attachReport } : {}),
          },
        );
      expect((await preview().expect(200)).body.attachments).toEqual([]);
      expect((await preview(true).expect(200)).body.attachments).toEqual([
        file.name,
      ]);
      const notify = (attachReport?: boolean) =>
        as(chair.token)
          .post(`/submissions/${submissionId}/screening/1/notify`, {
            stage: 'clear',
            kind: 'main',
            ...(attachReport ? { attachReport } : {}),
          })
          .expect(200);
      t.outbox().length = 0;
      await notify();
      await t.sendQueuedEmails();
      expect(
        t.outbox().find((m) => m.to === author.email)!.attachments ?? [],
      ).toHaveLength(0);
      t.outbox().length = 0;
      await notify(true);
      await t.sendQueuedEmails();
      expect(
        t
          .outbox()
          .find((m) => m.to === author.email)!
          .attachments?.map((x) => x.filename),
      ).toEqual([file.name]);
    });

    it('the preview is for chairs of the conference only', async () => {
      const { author, submissionId } = await waiting(
        { similarity: 40, ai: 5 },
        3,
      );
      await http()
        .post(api(`/submissions/${submissionId}/screening/1/preview`))
        .set('Authorization', `Bearer ${author.token}`)
        .send({ stage: 'revision', kind: 'reminder' })
        .expect((r) => expect(r.status).toBeGreaterThanOrEqual(403));
    });

    it('Reminder 1 goes out in the new format, for a similarity-only paper', async () => {
      const { author } = await waiting({ similarity: 40, ai: 5 }, 3);
      await t.runJobs(at());
      const [mail] = await mailsTo(author.email);
      expect(mail.template_key).toBe('screeningRevisionReminder');
      expect(mail.subject).toBe(
        'Reminder: Similarity - ICX 2027 | Notification for Paper Id – 1',
      );
      const text = plain(mail.body);
      expect(text).toContain('Dear Ada Author,');
      expect(text).toContain('Greetings from Team ICX 2027!');
      expect(text).toContain(
        'This is a gentle reminder regarding the revision required',
      );
      expect(text).toContain('Paper ID: 1');
      expect(text).not.toMatch(/AI-paraphrased content in your manuscript/);
      expect(text).toContain('Revised Paper Deadline:');
      expect(text).toContain('11:59:59 PM London time');
      expect(text).toContain('submitted only to support@icx.example.test.');
      expect(text).toMatch(
        /Best Regards,\s*Team ICX 2027\s*London, United Kingdom/,
      );
      expect(text).not.toMatch(/Next step for your paper|Best regards,\s*The /);
    });

    it('Reminder 2 on the last day says so, for an AI-only paper', async () => {
      const { author } = await waiting({ similarity: 10, ai: 69 }, 3);
      await t.runJobs(at(3));
      const [mail] = await mailsTo(author.email);
      expect(mail.template_key).toBe('screeningRevisionLastChance');
      expect(mail.subject).toBe(
        'Last Day: AI - ICX 2027 | Notification for Paper Id – 1',
      );
      const text = plain(mail.body);
      expect(text).toContain(
        'today is the last day to submit the revised version',
      );
      expect(text).toContain(
        '69%, against the conference requirement of not more than 20%',
      );
      expect(text).toContain(
        'the relevant report has been attached to this email again',
      );
    });

    it("the chair's Last chance, after the deadline, with both findings, as often as needed", async () => {
      const { chair, author, submissionId, record } = await waiting(
        { similarity: 30, ai: 69 },
        -2,
      );
      // The deadline has passed. The chair gives a new date and sends the last chance (twice).
      await as(chair.token)
        .put(`/submissions/${submissionId}/screening/1`, record(5))
        .expect(200);
      for (let i = 0; i < 2; i++) {
        await t.db.query('delete from email_log');
        await http()
          .post(api(`/submissions/${submissionId}/screening/1/notify`))
          .set('Authorization', `Bearer ${chair.token}`)
          .send({ stage: 'revision', kind: 'final', coAuthors: false })
          .expect(200);
        const [mail] = await mailsTo(author.email);
        expect(mail.template_key).toBe('screeningRevisionFinal');
        expect(mail.subject).toBe(
          'Last Chance: Similarity & AI - ICX 2027 | Notification for Paper Id – 1',
        );
        const text = plain(mail.body);
        expect(text).toContain(
          'The deadline for the revised version of your manuscript has passed',
        );
        expect(text).toContain('approximately 30%');
        expect(text).toContain('69%');
        expect(text).toContain(
          'the plagiarism/similarity and AI reports have been attached to this email again',
        );
        expect(text).toContain(
          'we will not be able to take your paper further',
        );
      }
    });
  });

  describe('reading the iThenticate reports', () => {
    const send = (
      token: string,
      submissionId: string,
      files: Array<[Buffer, string]>,
    ) => {
      let req = http()
        .post(api(`/submissions/${submissionId}/plagiarism-reports`))
        .set('Authorization', `Bearer ${token}`);
      for (const [bytes, name] of files) req = req.attach('files', bytes, name);
      return req;
    };
    const similarity = () =>
      textPdf(['Page 2 of 40 - Integrity Overview', '18% Overall Similarity']);
    const aiReport = () =>
      textPdf(['Page 2 of 40 - AI Writing Overview', '*% detected as AI']);

    it('refuses a blank report, says which file and what to do, and stores nothing', async () => {
      const { chair, submissionId } = await setup();
      const res = await send(chair.token, submissionId, [
        [similarity(), 'good.pdf'],
        [textPdf([]), 'blank.pdf'],
      ]).expect(400);
      expect(res.body.message).toContain('"blank.pdf" is blank');
      expect(res.body.message).not.toContain('good.pdf');
      expect(res.body.message).toContain('Nothing was uploaded');
      expect(res.body.message).toContain('Download the report again');
      // Nothing was stored for the good one either.
      const stored = await t.db
        .query<{ n: string }>(
          `select count(*)::text as n from storage_objects where path like '%plagiarism%'`,
        )
        .catch(() => null);
      if (stored) expect(stored.rows[0].n).toBe('0');
    });

    it("refuses a report that can't be opened (damaged file), naming it", async () => {
      const { chair, submissionId } = await setup();
      const damaged = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Broken true\n');
      const res = await send(chair.token, submissionId, [
        [damaged, 'broken.pdf'],
      ]).expect(400);
      expect(res.body.message).toContain('"broken.pdf" can\'t be opened');
      expect(res.body.message).toContain('damaged or incomplete');
      expect(res.body.message).toContain('Download the report again');
    });

    it('tells the similarity report from the AI report by their text, whichever comes first, and names them after the paper', async () => {
      const { chair, submissionId } = await setup();
      // The AI report first, the similarity report second, both under the paper's own file name.
      const res = await send(chair.token, submissionId, [
        [aiReport(), 'Paper.pdf'],
        [similarity(), 'Paper (1).pdf'],
      ]).expect(201);
      const [ai, sim] = res.body.reports;
      expect(ai).toMatchObject({
        kind: 'ai',
        name: 'icx_1_plagiarism_ai_report.pdf',
        percent: null,
        display: '*%',
      });
      expect(sim).toMatchObject({
        kind: 'similarity',
        name: 'icx_1_plagiarism_similarity_report.pdf',
        percent: 18,
        display: '18%',
      });
      // Reversed order: the same answer.
      const again = await send(chair.token, submissionId, [
        [similarity(), 'a.pdf'],
        [aiReport(), 'b.pdf'],
      ]).expect(201);
      expect(again.body.reports.map((r: { kind: string }) => r.kind)).toEqual([
        'similarity',
        'ai',
      ]);
      // The files are stored inside the paper's folder, so the screening record may point at them.
      expect(sim.path).toContain(`${submissionId}/plagiarism/`);
    });

    it('reads the figures of reports that were stored earlier, without storing them again', async () => {
      const { chair, submissionId } = await setup();
      const up = await send(chair.token, submissionId, [
        [similarity(), 'a.pdf'],
        [aiReport(), 'b.pdf'],
      ]).expect(201);
      const paths = up.body.reports.map((r: { path: string }) => r.path);
      const read = await http()
        .post(api(`/submissions/${submissionId}/plagiarism-reports/read`))
        .set('Authorization', `Bearer ${chair.token}`)
        .send({ paths })
        .expect(200);
      expect(read.body.reports).toMatchObject([
        { kind: 'similarity', percent: 18, path: paths[0] },
        { kind: 'ai', percent: null, display: '*%', path: paths[1] },
      ]);
      // Only files of this paper may be read.
      await http()
        .post(api(`/submissions/${submissionId}/plagiarism-reports/read`))
        .set('Authorization', `Bearer ${chair.token}`)
        .send({ paths: ['somewhere/else.pdf'] })
        .expect(400);
    });

    it('keeps two reports of one kind apart, and says when a PDF is neither', async () => {
      const { chair, submissionId } = await setup();
      const two = await send(chair.token, submissionId, [
        [similarity(), 'x.pdf'],
        [similarity(), 'y.pdf'],
      ]).expect(201);
      expect(two.body.reports.map((r: { name: string }) => r.name)).toEqual([
        'icx_1_plagiarism_similarity_report.pdf',
        'icx_1_plagiarism_similarity_report_2.pdf',
      ]);
      const other = await send(chair.token, submissionId, [
        [
          textPdf([
            'A paper about graphs.',
            'It studies how graph neural networks learn from small data sets.',
          ]),
          'My report.pdf',
        ],
      ]).expect(201);
      expect(other.body.reports[0]).toMatchObject({
        kind: 'unknown',
        name: 'My report.pdf',
        display: '',
      });
      expect(other.body.reports[0].note).toContain('iThenticate');
    });

    it('is for chairs only and takes PDFs only', async () => {
      const { chair, author, submissionId } = await setup();
      await send(author.token, submissionId, [[similarity(), 'a.pdf']]).expect(
        403,
      );
      await send(chair.token, submissionId, [
        [Buffer.from('not a pdf'), 'a.pdf'],
      ]).expect(400);
      await send(chair.token, submissionId, [
        [similarity(), 'a.pdf'],
        [similarity(), 'b.pdf'],
        [similarity(), 'c.pdf'],
      ]).expect((r) => expect(r.status).toBeGreaterThanOrEqual(400));
    });
  });

  describe('merge fields', () => {
    it('every field a screening email lists really comes out filled, and the default text uses only listed fields', async () => {
      const { chair, author, conferenceId, submissionId } = await setup();
      // {{contact_email}} is empty for a conference without one (the template's {{#if contact_email}} handles it).
      await t.db.query(
        "update conferences set contact_email = 'help@icx.example' where id = $1",
        [conferenceId],
      );
      // A paper with a co-author who is not corresponding, for the co-author email.
      const coEmail = 'coauthor@example.test';
      const second = await as(author.token)
        .post(`/conferences/${conferenceId}/submissions`, {
          title: 'A second paper',
          abstract: 'Abstract.',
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
            {
              affiliation: 'Other University',
              city: 'Delhi',
              country: 'India',
              name: 'Bo Coauthor',
              email: coEmail,
              corresponding: false,
            },
          ],
        })
        .expect(201);
      for (const id of [submissionId, second.body.id as string]) {
        await as(author.token).upload(id, pdf(), 'paper.pdf').expect(201);
      }
      const saveRecord = (id: string, record: Record<string, unknown>) =>
        as(chair.token)
          .put(`/submissions/${id}/screening/1`, { record })
          .expect(200);
      const full = {
        // Too short (6 of 8–30 pages): the correction emails' checklist has a line; the chair's own
        // reason is their note.
        check: { decision: 'passed', pages: '6' },
        correction: {
          reasons: ['The abstract is missing.'],
          deadline: 'Dec 20, 2026',
        },
        report: { similarity: 32, ai: 9, files: [] },
        outcome: {
          kind: 'revision',
          reasons: ['Similarity too high'],
          deadline: 'Dec 20, 2026',
        },
      };
      await saveRecord(submissionId, full);
      await saveRecord(second.body.id as string, full);

      const send: Record<
        string,
        {
          stage: 'correction' | 'revision' | 'reject';
          kind: string;
          id: string;
          co?: boolean;
        }
      > = {
        screeningCorrection: {
          stage: 'correction',
          kind: 'main',
          id: submissionId,
        },
        screeningCorrectionReminder: {
          stage: 'correction',
          kind: 'reminder',
          id: submissionId,
        },
        screeningCorrectionLastChance: {
          stage: 'correction',
          kind: 'last',
          id: submissionId,
        },
        screeningCorrectionFinal: {
          stage: 'correction',
          kind: 'final',
          id: submissionId,
        },
        screeningRevision: {
          stage: 'revision',
          kind: 'main',
          id: submissionId,
        },
        screeningRevisionReminder: {
          stage: 'revision',
          kind: 'reminder',
          id: submissionId,
        },
        screeningRevisionLastChance: {
          stage: 'revision',
          kind: 'last',
          id: submissionId,
        },
        screeningRevisionFinal: {
          stage: 'revision',
          kind: 'final',
          id: submissionId,
        },
        deskRejection: { stage: 'reject', kind: 'main', id: submissionId },
      };
      // Every screening email is checked below.
      for (const key of Object.keys(TEMPLATE_FIELDS).filter(
        (k) =>
          /^(screening|deskRejection)/.test(k) &&
          k !== 'screeningPassed' && // not sent by the system yet: its fields are listed for when it is
          k !== 'screeningCoAuthor' && // no longer sent: a co-author gets the same email as the corresponding author
          !k.includes('__') && // versions: see "the Plagiarism Check revision emails"
          TEMPLATE_FIELDS[k].length > 0,
      )) {
        expect(send[key], `${key} is not sent by this test`).toBeDefined();
      }

      // Every email the chair can edit is listed (so a new one cannot be forgotten), and the platform's own text
      // uses only fields the email fills.
      const defaults = await t.db.query<{
        key: string;
        module: string;
        subject: string;
        body: string;
      }>(
        `select key, module, subject, body from email_templates where module <> 'account'`,
      );
      expect(defaults.rows.length).toBeGreaterThan(50);
      for (const row of defaults.rows) {
        const listed = TEMPLATE_FIELDS[row.key];
        expect(listed, `${row.key} has no merge-field list`).toBeDefined();
        // An email the system does not send yet has no fields to check.
        if (listed.length === 0) continue;
        const allowed = new Set([
          ...listed,
          ...(TEMPLATE_ALSO_FILLED[row.key] ?? []),
        ]);
        // Every {{…}} is a plain field name (no special syntax in any template).
        const used = [
          ...`${row.subject} ${row.body}`.matchAll(/{{\s*([^}]*?)\s*}}/g),
        ].map((m) => m[1]);
        expect(
          used.filter((f) => !allowed.has(f)),
          `${row.key} uses a field it does not fill`,
        ).toEqual([]);
        // The plagiarism emails' versions are the texts in default-templates.ts (0040).
        const own = DEFAULT_TEMPLATES[row.key];
        if (own) {
          expect({ subject: row.subject, body: row.body }, row.key).toEqual(
            own,
          );
        }
      }

      // Email Templates is told the same list (the editor shows exactly these under "Merge fields").
      const listed = await as(chair.token)
        .get(`/conferences/${conferenceId}/email-templates`)
        .expect(200);
      const lastChance = (
        listed.body.templates as { key: string; fields: string[] | null }[]
      ).find((x) => x.key === 'screeningRevisionLastChance');
      expect(lastChance?.fields).toEqual([
        ...TEMPLATE_FIELDS.screeningRevisionLastChance,
      ]);
      // The plagiarism emails carry their own wording (plagiarism_findings), not the fixed "reasons" sentence.
      expect(lastChance?.fields).not.toContain('revision_reasons');

      for (const [key, how] of Object.entries(send)) {
        const fields = [
          ...TEMPLATE_FIELDS[key],
          ...(TEMPLATE_ALSO_FILLED[key] ?? []),
        ];
        await as(chair.token)
          .put(`/conferences/${conferenceId}/email-templates/${key}`, {
            subject: 'Subject {{conference_acronym}}',
            body: `<p>${fields.map((f) => `[${f}=={{${f}}}]`).join(' ')}</p>`,
          })
          .expect(200);
        await as(chair.token)
          .post(`/submissions/${how.id}/screening/1/notify`, {
            stage: how.stage,
            kind: how.kind,
            ...(how.co ? { coAuthors: true } : {}),
          })
          .expect(200);
        const to = how.co ? coEmail : author.email;
        const rows = await t.db.query<{ body: string }>(
          `select body from email_log where to_email = $1 and template_key = $2 order by created_at desc limit 1`,
          [to, key],
        );
        expect(rows.rows[0], `${key}: no email was queued`).toBeDefined();
        const empty = [...rows.rows[0].body.matchAll(/\[(\w+)==\]/g)].map(
          (m) => m[1],
        );
        // kind_note is empty on the first email of a series by design (it only adds "Reminder: "); last_name is empty
        // for a co-author without an account (the paper has one name, which first_name carries).
        expect(
          empty.filter((f) => f !== 'kind_note' && f !== 'last_name'),
          `${key}: fields that came out empty`,
        ).toEqual([]);
      }
    });
  });

  describe('the Plagiarism Check revision emails', () => {
    it('sends the version that fits the report, each version an ordinary email the chair can edit', async () => {
      const { chair, author, conferenceId, submissionId } = await setup();
      await as(author.token)
        .upload(submissionId, pdf(), 'paper.pdf')
        .expect(201);
      const lastEmail = async () =>
        (
          await t.db.query<{
            subject: string;
            body: string;
            template_key: string;
          }>(
            `select subject, body, template_key from email_log where to_email = $1 order by created_at desc limit 1`,
            [author.email],
          )
        ).rows[0];
      const send = async (similarity: number, ai: number) => {
        await as(chair.token)
          .put(`/submissions/${submissionId}/screening/1`, {
            record: {
              check: {
                decision: 'passed',
                editable: true,
                english: true,
                column: 'double',
                pages: '10',
              },
              report: { similarity, ai, files: [] },
              outcome: {
                kind: 'revision',
                reasons: ['Similarity too high'],
                deadline: '2026-12-20',
              },
            },
          })
          .expect(200);
        await as(chair.token)
          .post(`/submissions/${submissionId}/screening/1/notify`, {
            stage: 'revision',
            kind: 'main',
          })
          .expect(200);
        return lastEmail();
      };

      // The conference's limits are 20% / 20% by default. Similarity only, no contact email:
      const simOnly = await send(96, 5);
      // Email Logs and the On/Off switch stay the email's own, whichever version went.
      expect(simOnly.template_key).toBe('screeningRevision');
      expect(simOnly.subject).toMatch(/^Similarity - /);
      expect(simOnly.body).toContain('approximately 96%');
      expect(simOnly.body).not.toContain('AI-paraphrased content should not');
      // No contact email: the revised paper goes to the submission page.
      expect(simOnly.body).toMatch(
        /submitted only to your submission page: http\S+\/author\//,
      );
      expect(simOnly.body).not.toMatch(/{{|}}/);
      // Both, with a contact email:
      await t.db.query(
        "update conferences set contact_email = 'help@icx.example' where id = $1",
        [conferenceId],
      );
      const both = await send(96, 28);
      expect(both.template_key).toBe('screeningRevision');
      expect(both.subject).toMatch(/^Similarity &(amp;)? AI - /);
      expect(both.body).toContain('approximately 96%');
      expect(both.body).toContain('indicates 28% AI-paraphrased content');
      expect(both.body).toContain('submitted only to help@icx.example');

      // Email Templates lists the email once, with its versions as tabs.
      const listed = await as(chair.token)
        .get(`/conferences/${conferenceId}/email-templates`)
        .expect(200);
      const rows = listed.body.templates as {
        key: string;
        subject: string;
        body: string;
        versions: { key: string; label: string; hint: string }[];
      }[];
      const email = rows.find((x) => x.key === 'screeningRevision')!;
      expect(email.versions.map((v) => v.label)).toEqual([
        'Similarity too high',
        'AI content too high',
        'Both too high',
        'Other reason',
      ]);
      const aiVersion = rows.find((x) => x.key === 'screeningRevision__ai')!;
      expect(aiVersion.body).not.toMatch(/{{\s*#|{{\s*else/);

      // The chair rewrites a sentence of the "AI content too high" version: that email follows.
      await as(chair.token)
        .put(
          `/conferences/${conferenceId}/email-templates/screeningRevision__ai`,
          {
            subject: aiVersion.subject,
            body: aiVersion.body.replace(
              'we identified a significantly high level of AI-paraphrased content in the submitted paper.',
              'our AI check flagged your paper.',
            ),
          },
        )
        .expect(200);
      const aiOnly = await send(5, 69);
      expect(aiOnly.template_key).toBe('screeningRevision');
      expect(aiOnly.subject).toMatch(/^AI - /);
      expect(aiOnly.body).toContain('our AI check flagged your paper.');
      expect(aiOnly.body).not.toContain('approximately 5%');
      // The other versions are untouched.
      expect((await send(96, 5)).body).toContain(
        'higher-than-acceptable level of similarity',
      );

      // The Send dialog's preview names the version it shows (what "Change the wording" opens).
      const preview = await as(chair.token)
        .post(`/submissions/${submissionId}/screening/1/preview`, {
          stage: 'revision',
          kind: 'main',
        })
        .expect(200);
      expect(preview.body.templateKey).toBe('screeningRevision');
      // …with the versions to pick from and the one the report suggests (similarity 96% / AI 5% here).
      expect(preview.body).toMatchObject({
        version: 'similarity',
        suggestedVersion: 'similarity',
        figures: { similarity: 96, ai: 5, similarityLimit: 20, aiLimit: 20 },
      });
      expect(
        (preview.body.versions as { id: string }[]).map((v) => v.id),
      ).toEqual(['similarity', 'ai', 'both', 'other']);
      // The chair previews another version, then sends it.
      const picked = await as(chair.token)
        .post(`/submissions/${submissionId}/screening/1/preview`, {
          stage: 'revision',
          kind: 'main',
          version: 'both',
        })
        .expect(200);
      expect(picked.body).toMatchObject({
        version: 'both',
        suggestedVersion: 'similarity',
        templateKey: 'screeningRevision__both',
      });
      await as(chair.token)
        .post(`/submissions/${submissionId}/screening/1/notify`, {
          stage: 'revision',
          kind: 'main',
          version: 'both',
        })
        .expect(200);
      expect((await lastEmail()).subject).toMatch(/^Similarity &(amp;)? AI - /);
      // Its reminder follows the chair's pick, not the report.
      await as(chair.token)
        .post(`/submissions/${submissionId}/screening/1/notify`, {
          stage: 'revision',
          kind: 'reminder',
        })
        .expect(200);
      expect((await lastEmail()).subject).toMatch(
        /^Reminder: Similarity &(amp;)? AI - /,
      );
      // An unknown version is refused.
      await as(chair.token)
        .post(`/submissions/${submissionId}/screening/1/notify`, {
          stage: 'revision',
          kind: 'main',
          version: 'everything',
        })
        .expect(400);

      // Turning the email off stops every version.
      await as(chair.token)
        .put(`/conferences/${conferenceId}/email-templates/screeningRevision`, {
          enabled: false,
        })
        .expect(200);
      const before = await t.db.query('select 1 from email_log');
      await send(5, 69);
      const after = await t.db.query('select 1 from email_log');
      expect(after.rows.length).toBe(before.rows.length);
    });

    it('shows the due date being chosen in the Initial Check correction preview, and sends that date', async () => {
      const { chair, author, submissionId } = await setup();
      await as(author.token)
        .upload(submissionId, pdf(), 'paper.pdf')
        .expect(201);
      const save = (deadline?: string) =>
        as(chair.token)
          .put(`/submissions/${submissionId}/screening/1`, {
            record: {
              check: {
                decision: 'revision',
                editable: true,
                english: true,
                column: 'double',
                pages: '6',
              },
              ...(deadline ? { correction: { reasons: [], deadline } } : {}),
            },
          })
          .expect(200);
      const preview = async (deadline?: string) =>
        (
          await as(chair.token)
            .post(`/submissions/${submissionId}/screening/1/preview`, {
              stage: 'correction',
              kind: 'main',
              ...(deadline ? { deadline } : {}),
            })
            .expect(200)
        ).body.text as string;

      // No date saved yet: the chosen one shows, and follows each change.
      await save();
      expect(await preview('2027-01-13')).toContain('13 Jan 2027');
      expect(await preview('2027-01-20')).toContain('20 Jan 2027');
      expect(await preview()).toContain('the date on your submission page');

      // A date saved before gives way to the one being chosen now.
      await save('2027-01-13');
      const moved = await preview('2027-01-27');
      expect(moved).toContain('27 Jan 2027');
      expect(moved).not.toContain('13 Jan 2027');

      // Sending saves the chosen date first: the email carries it.
      await save('2027-01-27');
      await as(chair.token)
        .post(`/submissions/${submissionId}/screening/1/notify`, {
          stage: 'correction',
          kind: 'main',
        })
        .expect(200);
      const [sent] = (
        await t.db.query<{ body: string }>(
          "select body from email_log where to_email = $1 and template_key = 'screeningCorrection'",
          [author.email],
        )
      ).rows;
      expect(sent.body).toContain('27 Jan 2027');
    });

    it('sends the Initial Check correction in the version for what failed, with the checklist in its reminders', async () => {
      const { chair, author, submissionId } = await setup();
      await as(author.token)
        .upload(submissionId, pdf(), 'paper.pdf')
        .expect(201);
      const mail = async () =>
        (
          await t.db.query<{
            subject: string;
            body: string;
            template_key: string;
          }>(
            'select subject, body, template_key from email_log where to_email = $1 order by created_at desc limit 1',
            [author.email],
          )
        ).rows[0];
      const save = (check: Record<string, unknown>, note?: string) =>
        as(chair.token)
          .put(`/submissions/${submissionId}/screening/1`, {
            record: {
              check: {
                decision: 'revision',
                editable: true,
                english: true,
                column: 'single',
                ...check,
              },
              correction: {
                reasons: [],
                deadline: '2026-12-20',
                ...(note ? { note } : {}),
              },
            },
          })
          .expect(200);
      const preview = (version?: string) =>
        as(chair.token)
          .post(`/submissions/${submissionId}/screening/1/preview`, {
            stage: 'correction',
            kind: 'main',
            ...(version ? { version } : {}),
          })
          .expect(200);
      const send = (kind = 'main', version?: string) =>
        as(chair.token)
          .post(`/submissions/${submissionId}/screening/1/notify`, {
            stage: 'correction',
            kind,
            ...(version ? { version } : {}),
          })
          .expect(200);

      // Only the page count failed (6 of 8–30): the "Page count" version, with the figures.
      await save({ pages: '6' });
      const p1 = await preview();
      expect(p1.body).toMatchObject({
        version: 'pages',
        suggestedVersion: 'pages',
        suggestionNote: 'Failed: Page count: 6 pages.',
        templateKey: 'screeningCorrection__pages',
      });
      expect(
        (p1.body.versions as { label: string }[]).map((v) => v.label),
      ).toEqual([
        'Several problems',
        'PDF not editable',
        'Not in English',
        'Out of scope',
        'Wrong layout',
        'Page count',
        'Other reason',
      ]);
      await send();
      const pages = await mail();
      expect(pages.template_key).toBe('screeningCorrection');
      expect(pages.body).toContain(
        'your paper has 6 pages, and single column papers for International Conference X 2027 need between 8 and 30 pages.',
      );
      expect(pages.body).not.toContain('Please see your submission page');

      // Out of scope and not editable: "Several problems", listing both.
      await save(
        { scope: false, editable: false },
        'Please also add the keywords.',
      );
      const p2 = await preview();
      expect(p2.body).toMatchObject({
        version: 'several',
        suggestedVersion: 'several',
      });
      await send();
      const several = await mail();
      expect(several.body).toContain(
        '<li>PDF editable: No — the PDF is scanned or image-only</li>',
      );
      expect(several.body).toContain(
        '<li>Scope: outside the conference’s topics</li>',
      );
      expect(several.body).toContain('Please also add the keywords.');

      // The chair picks "Out of scope" instead; its reminder keeps the checklist of everything open.
      await send('main', 'scope');
      expect((await mail()).body).toContain(
        'did not appear to match the topics of International Conference X 2027',
      );
      await send('reminder');
      const reminder = await mail();
      expect(reminder.template_key).toBe('screeningCorrectionReminder');
      expect(reminder.body).toContain(
        '<li>Scope: outside the conference’s topics</li>',
      );
      expect(reminder.body).toContain(
        '<li>PDF editable: No — the PDF is scanned or image-only</li>',
      );

      // Nothing failed: "Other reason", with the chair's note.
      await save({}, 'The figures are unreadable.');
      expect((await preview()).body).toMatchObject({
        version: 'other',
        suggestedVersion: 'other',
      });

      // A version belongs to its email only.
      await as(chair.token)
        .post(`/submissions/${submissionId}/screening/1/preview`, {
          stage: 'correction',
          kind: 'main',
          version: 'ai',
        })
        .expect(400);
      await as(chair.token)
        .post(`/submissions/${submissionId}/screening/1/preview`, {
          stage: 'correction',
          kind: 'reminder',
          version: 'pages',
        })
        .expect(400);
    });

    it('lets the conference add a reason of its own to the Initial Check correction email, shows it as a choice, sends it, and drops it again', async () => {
      const { chair, author, submissionId, conferenceId } = await setup();
      await as(author.token)
        .upload(submissionId, pdf(), 'paper.pdf')
        .expect(201);
      await as(chair.token)
        .put(`/submissions/${submissionId}/screening/1`, {
          record: {
            check: {
              decision: 'revision',
              editable: true,
              english: true,
              column: 'single',
              pages: '6',
            },
            correction: { reasons: [], deadline: '2026-12-20' },
          },
        })
        .expect(200);
      const templates = () =>
        as(chair.token)
          .get(`/conferences/${conferenceId}/email-templates`)
          .expect(200);
      const reasonUrl = `/conferences/${conferenceId}/email-templates/screeningCorrection__x_abc123`;
      const preview = (version?: string) =>
        as(chair.token).post(
          `/submissions/${submissionId}/screening/1/preview`,
          {
            stage: 'correction',
            kind: 'main',
            ...(version ? { version } : {}),
          },
        );

      const before = (await templates()).body;
      const email = before.templates.find(
        (t: { key: string }) => t.key === 'screeningCorrection',
      );
      expect(email.canAddVersions).toBe(true);
      expect(email.versions).toHaveLength(7);
      expect(before.versionTemplates).toEqual([]);

      // Add a reason (its words are the conference's own; the merge fields are the email's).
      await as(chair.token)
        .put(reasonUrl, {
          label: 'Missing references',
          subject: 'Please add references – {{submission_id}}',
          body: '<p>Dear {{first_name}}, {{paper_title}} needs a references list. Upload it by {{correction_deadline}}: {{upload_link}}</p>',
        })
        .expect(200);
      const after = (await templates()).body;
      const shown = after.templates.find(
        (t: { key: string }) => t.key === 'screeningCorrection',
      );
      expect(shown.versions).toHaveLength(8);
      expect(shown.versions[7]).toMatchObject({
        key: 'screeningCorrection__x_abc123',
        label: 'Missing references',
        custom: true,
      });
      expect(after.versionTemplates).toHaveLength(4);
      expect(after.versionTemplates[0]).toMatchObject({
        id: 'x_abc123',
        name: 'Missing references',
      });
      // It is not one of the conference's custom emails.
      expect(after.customEmails).toEqual([]);

      // What is refused: no name, the name of a reason that exists (any case), a field the email does not fill,
      // an email that cannot have reasons.
      await as(chair.token)
        .put(
          `/conferences/${conferenceId}/email-templates/screeningCorrection__x_nonamex`,
          {
            subject: 'S',
            body: '<p>B</p>',
          },
        )
        .expect(400);
      await as(chair.token)
        .put(
          `/conferences/${conferenceId}/email-templates/screeningCorrection__x_second`,
          {
            label: 'missing REFERENCES',
            subject: 'S',
            body: '<p>B</p>',
          },
        )
        .expect(409);
      await as(chair.token)
        .put(
          `/conferences/${conferenceId}/email-templates/screeningCorrection__x_second`,
          {
            label: 'Page count',
            subject: 'S',
            body: '<p>B</p>',
          },
        )
        .expect(409);
      await as(chair.token)
        .put(reasonUrl, { body: '<p>{{not_a_field}}</p>' })
        .expect(400);
      await as(chair.token)
        .put(
          `/conferences/${conferenceId}/email-templates/submissionReceived__x_abcdef`,
          {
            label: 'Mine',
            subject: 'S',
            body: '<p>B</p>',
          },
        )
        .expect(400);

      // The dialog's choices list it after the fixed ones; picking it previews its words, and sending uses them.
      const p = await preview('x_abc123').expect(200);
      expect(p.body).toMatchObject({
        version: 'x_abc123',
        templateKey: 'screeningCorrection__x_abc123',
        suggestedVersion: 'pages',
      });
      expect(p.body.subject).toMatch(/^Please add references – /);
      // The heading of the email may use merge fields too.
      await as(chair.token)
        .put(
          `/conferences/${conferenceId}/email-templates/screeningCorrection`,
          {
            label: 'Action required – {{conference_name}}',
          },
        )
        .expect(200);
      const headed = await preview('x_abc123').expect(200);
      expect(headed.body.html).toContain(
        'Action required – International Conference X 2027',
      );
      expect(headed.body.html).not.toContain('{{');
      expect(p.body.text).toContain('needs a references list');
      const ids = (p.body.versions as { id: string; label: string }[]).map(
        (v) => v.id,
      );
      expect(ids).toHaveLength(8);
      expect(ids[7]).toBe('x_abc123');
      await as(chair.token)
        .post(`/submissions/${submissionId}/screening/1/notify`, {
          stage: 'correction',
          kind: 'main',
          version: 'x_abc123',
        })
        .expect(200);
      const sent = await t.db.query<{ subject: string; body: string }>(
        'select subject, body from email_log where to_email = $1 order by created_at desc limit 1',
        [author.email],
      );
      expect(sent.rows[0].subject).toMatch(/^Please add references – /);
      expect(sent.rows[0].body).toContain('needs a references list');
      // The reminders follow the reason the first email went out in (the check says "too short", the reason says references).
      const reminderKey = (k: string) =>
        `/conferences/${conferenceId}/email-templates/${k}__x_abc123`;
      const rows = (await templates()).body.versionTemplates as {
        key: string;
      }[];
      expect(rows.map((r) => r.key).sort()).toEqual(
        [
          'screeningCorrection__x_abc123',
          'screeningCorrectionFinal__x_abc123',
          'screeningCorrectionLastChance__x_abc123',
          'screeningCorrectionReminder__x_abc123',
        ].sort(),
      );
      await as(chair.token)
        .put(reminderKey('screeningCorrectionReminder'), {
          subject: 'Still missing: references – {{submission_id}}',
        })
        .expect(200);
      for (const email of ['reminder', 'last', 'final'] as const) {
        const r = await as(chair.token)
          .post(`/submissions/${submissionId}/screening/1/preview`, {
            stage: 'correction',
            kind: email,
          })
          .expect(200);
        // Each step is its own email: Reminder 1, Reminder 2 (the last day), and the chair's Last chance.
        expect(r.body.templateKey).toBe(
          {
            reminder: 'screeningCorrectionReminder__x_abc123',
            last: 'screeningCorrectionLastChance__x_abc123',
            final: 'screeningCorrectionFinal__x_abc123',
          }[email],
        );
        expect(r.body.text).not.toContain('too short');
      }
      // Picked on the reminder's tab before anything is sent, the same.
      const picked = await as(chair.token)
        .post(`/submissions/${submissionId}/screening/1/preview`, {
          stage: 'correction',
          kind: 'reminder',
          version: 'x_abc123',
        })
        .expect((r) => {
          if (r.status !== 200) throw new Error(JSON.stringify(r.body));
        });
      expect(picked.body.subject).toMatch(/^Still missing: references/);
      // A reason that does not exist answers 400.
      await preview('x_nothere1').expect(400);

      // Edit its words, then delete it: gone from the choices, and no longer accepted.
      await as(chair.token)
        .put(reasonUrl, { subject: 'References please – {{submission_id}}' })
        .expect(200);
      expect((await preview('x_abc123')).body.subject).toMatch(
        /^References please – /,
      );
      await http()
        .delete(api(reasonUrl))
        .set('Authorization', `Bearer ${chair.token}`)
        .expect(200);
      const gone = (await templates()).body;
      expect(gone.versionTemplates).toEqual([]);
      expect(
        gone.templates.find(
          (x: { key: string }) => x.key === 'screeningCorrection',
        ).versions,
      ).toHaveLength(7);
      await preview('x_abc123').expect(400);
    });

    it("sends the author's latest paper with an Initial Check email when the conference switched it on, and the latest one after a new upload", async () => {
      const { chair, author, submissionId, conferenceId } = await setup();
      await as(author.token)
        .upload(submissionId, pdf(), 'paper.pdf')
        .expect(201);
      await as(chair.token)
        .put(`/submissions/${submissionId}/screening/1`, {
          record: {
            check: {
              decision: 'revision',
              editable: true,
              english: true,
              column: 'single',
              pages: '6',
            },
            correction: { reasons: [], deadline: '2026-12-20' },
          },
        })
        .expect(200);
      const url = `/conferences/${conferenceId}/email-templates/screeningCorrection`;
      const names = async (kind = 'main') =>
        (
          await as(chair.token)
            .post(`/submissions/${submissionId}/screening/1/preview`, {
              stage: 'correction',
              kind,
            })
            .expect(200)
        ).body.attachments as string[];
      expect(await names()).toEqual([]);
      await as(chair.token).put(url, { attachPaper: true }).expect(200);
      expect(await names()).toEqual(['paper.pdf']);
      // The reminders are their own emails: the switch is not on for them.
      expect(await names('reminder')).toEqual([]);
      await as(chair.token)
        .put(`${url}Reminder`, { attachPaper: true })
        .expect(200);
      expect(await names('reminder')).toEqual(['paper.pdf']);

      await t.sendQueuedEmails();
      t.outbox().length = 0;
      await as(chair.token)
        .post(`/submissions/${submissionId}/screening/1/notify`, {
          stage: 'correction',
          kind: 'main',
        })
        .expect(200);
      await t.sendQueuedEmails();
      const mail = t.outbox().find((m) => m.to === author.email)!;
      expect(mail.attachments?.map((a) => a.filename)).toEqual(['paper.pdf']);
      expect(mail.attachments?.[0].content.length).toBeGreaterThan(0);

      // A newer file of the paper: that one goes.
      await as(author.token)
        .upload(submissionId, pdf(), 'paper-v2.pdf')
        .expect(201);
      expect(await names()).toEqual(['paper-v2.pdf']);

      // Too big for an email: no attachment, a link to the author's submission page instead (in the preview and in the sent email).
      await t.db.query(
        "update submission_files set size_bytes = 30 * 1024 * 1024 where file_name = 'paper-v2.pdf'",
      );
      expect(await names()).toEqual([]);
      const big = await as(chair.token)
        .post(`/submissions/${submissionId}/screening/1/preview`, {
          stage: 'correction',
          kind: 'main',
        })
        .expect(200);
      expect(big.body.text).toContain('too large to attach');
      expect(big.body.text).toContain('paper-v2.pdf, 30 MB');
      expect(big.body.html).toMatch(/href="[^"]*\/author\//);
      t.outbox().length = 0;
      await as(chair.token)
        .post(`/submissions/${submissionId}/screening/1/notify`, {
          stage: 'correction',
          kind: 'main',
        })
        .expect(200);
      await t.sendQueuedEmails();
      const bigMail = t.outbox().find((m) => m.to === author.email)!;
      expect(bigMail.attachments ?? []).toHaveLength(0);
      expect(bigMail.text).toContain('too large to attach');
    });

    it("sends the paper to a co-author's copy as well when the email's switch is on, and a link when it is too big", async () => {
      const { chair, author, conferenceId } = await setup();
      const coEmail = 'coauthor@example.test';
      const paper = await as(author.token)
        .post(`/conferences/${conferenceId}/submissions`, {
          title: 'A paper with a co-author',
          abstract: 'Abstract.',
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
            {
              affiliation: 'Other University',
              city: 'Delhi',
              country: 'India',
              name: 'Bo Coauthor',
              email: coEmail,
              corresponding: false,
            },
          ],
        })
        .expect(201);
      const id = paper.body.id as string;
      await as(author.token).upload(id, pdf(), 'co-paper.pdf').expect(201);
      await as(chair.token)
        .put(`/submissions/${id}/screening/1`, {
          record: {
            check: { decision: 'revision', pages: '6' },
            correction: { reasons: [], deadline: '2026-12-20' },
          },
        })
        .expect(200);
      await as(chair.token)
        .put(
          `/conferences/${conferenceId}/email-templates/screeningCorrection`,
          { attachPaper: true },
        )
        .expect(200);
      const send = async () => {
        await t.sendQueuedEmails();
        t.outbox().length = 0;
        await as(chair.token)
          .post(`/submissions/${id}/screening/1/notify`, {
            stage: 'correction',
            kind: 'main',
            coAuthors: true,
          })
          .expect(200);
        await t.sendQueuedEmails();
        return t.outbox().find((m) => m.to === coEmail)!;
      };
      const mail = await send();
      expect(mail.attachments?.map((x) => x.filename)).toEqual([
        'co-paper.pdf',
      ]);
      await t.db.query(
        "update submission_files set size_bytes = 30 * 1024 * 1024 where file_name = 'co-paper.pdf'",
      );
      const big = await send();
      expect(big.attachments ?? []).toHaveLength(0);
      expect(big.text).toContain('too large to attach');
    });

    it('greets an author without an account by the full name on the paper, and an account by its first name', async () => {
      const { author, conferenceId } = await setup();
      const paper = await as(author.token)
        .post(`/conferences/${conferenceId}/submissions`, {
          title: 'Names on a paper',
          abstract: 'Abstract.',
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
            {
              affiliation: 'Other University',
              city: 'Delhi',
              country: 'India',
              name: 'Janwale Asaram',
              email: 'janwale@example.test',
              corresponding: false,
            },
          ],
        })
        .expect(201);
      expect(paper.body.id).toBeDefined();
      const greeting = async (to: string) =>
        (
          await t.db.query<{ body: string }>(
            `select body from email_log where lower(to_email) = lower($1) and template_key = 'coAuthorAdded' order by created_at desc limit 1`,
            [to],
          )
        ).rows[0]?.body ?? '';
      // No account: the whole name as written on the paper, never a guessed first word.
      expect(await greeting('janwale@example.test')).toContain(
        'Dear Janwale Asaram,',
      );
      expect(await greeting('janwale@example.test')).toContain(
        'You can follow the paper from your dashboard',
      );
    });
  });

  describe('plagiarism report', () => {
    it('goes with the revision / rejection email and opens for the authors once they were told', async () => {
      const { chair, author, conferenceId, submissionId } = await setup();
      const outsider = await person();
      await as(author.token)
        .upload(submissionId, pdf(), 'paper.pdf')
        .expect(201);
      const reportBytes = pdf('iThenticate report');
      const up = await http()
        .post(api('/files'))
        .query({ purpose: 'screening_report', conferenceId, submissionId })
        .set('Authorization', `Bearer ${chair.token}`)
        .attach('file', reportBytes, 'iThenticate.pdf')
        .expect(201);
      const path = up.body.path as string;
      const open = (token: string) =>
        http()
          .get(api('/files'))
          .query({ path })
          .set('Authorization', `Bearer ${token}`);
      const save = (outcome: Record<string, unknown>) =>
        as(chair.token)
          .put(`/submissions/${submissionId}/screening/1`, {
            record: {
              check: { decision: 'passed' },
              report: {
                similarity: 32,
                files: ['iThenticate.pdf'],
                file: 'iThenticate.pdf',
              },
              paths: { 'iThenticate.pdf': path },
              outcome,
            },
          })
          .expect(200);

      // Chairs can always open it; the authors not while nothing was decided or told.
      await open(chair.token).expect(200);
      await open(author.token).expect(404);
      await save({ kind: 'hold' });
      await open(author.token).expect(404);
      await save({
        kind: 'revision',
        reasons: ['Similarity too high'],
        deadline: 'Dec 20, 2026',
      });
      await open(author.token).expect(404); // decided, but not emailed yet

      // The revision email carries the report.
      await as(chair.token)
        .post(`/submissions/${submissionId}/screening/1/notify`, {
          stage: 'revision',
        })
        .expect(200);
      await t.sendQueuedEmails();
      const mail = t.outbox().find((m) => m.to === author.email);
      expect(mail?.attachments?.map((a) => a.filename)).toEqual([
        'iThenticate.pdf',
      ]);
      expect(mail?.attachments?.[0].content.equals(reportBytes)).toBe(true);
      const logged = await t.db.query<{ attachments: unknown }>(
        `select attachments from email_log where to_email = $1 and template_key like 'screeningRevision%'`,
        [author.email],
      );
      expect(logged.rows[0].attachments).toEqual([
        { path, fileName: 'iThenticate.pdf' },
      ]);

      // Once told, the author opens it; someone else still can't.
      await save({
        kind: 'revision',
        reasons: ['Similarity too high'],
        deadline: 'Dec 20, 2026',
        emailedAt: 'Nov 27, 2026',
      });
      const got = await open(author.token).expect(200);
      expect(Buffer.from(got.body as Buffer).equals(reportBytes)).toBe(true);
      await open(outsider.token).expect(404);

      // A rejection carries it too; a cleared paper's report is open to its authors without an email.
      t.outbox().length = 0;
      await save({ kind: 'reject', reasons: ['Plagiarism'] });
      await as(chair.token)
        .post(`/submissions/${submissionId}/screening/1/notify`, {
          stage: 'reject',
        })
        .expect(200);
      await t.sendQueuedEmails();
      expect(
        t
          .outbox()
          .find((m) => m.to === author.email)
          ?.attachments?.map((a) => a.filename),
      ).toEqual(['iThenticate.pdf']);

      // Two reports: the Similarity report is attached first and the AI report second, whatever order they were added in;
      // a file the chair took off this email is left out (it stays on the version).
      const upAi = await http()
        .post(api('/files'))
        .query({ purpose: 'screening_report', conferenceId, submissionId })
        .set('Authorization', `Bearer ${chair.token}`)
        .attach('file', pdf('AI report'), 'AI_icx_1.pdf')
        .expect(201);
      await as(chair.token)
        .put(`/submissions/${submissionId}/screening/1`, {
          record: {
            check: { decision: 'passed' },
            report: {
              similarity: 32,
              files: ['AI_icx_1.pdf', 'sim_icx_1.pdf'],
              file: 'AI_icx_1.pdf',
            },
            paths: {
              'AI_icx_1.pdf': upAi.body.path as string,
              'sim_icx_1.pdf': path,
            },
            outcome: { kind: 'reject', reasons: ['Plagiarism'] },
          },
        })
        .expect(200);
      const sendReject = async (skipFiles?: string[]) => {
        t.outbox().length = 0;
        await as(chair.token)
          .post(`/submissions/${submissionId}/screening/1/notify`, {
            stage: 'reject',
            ...(skipFiles ? { skipFiles } : {}),
          })
          .expect(200);
        await t.sendQueuedEmails();
        return t
          .outbox()
          .find((m) => m.to === author.email)
          ?.attachments?.map((a) => a.filename);
      };
      expect(await sendReject()).toEqual(['sim_icx_1.pdf', 'AI_icx_1.pdf']);
      expect(await sendReject(['AI_icx_1.pdf'])).toEqual(['sim_icx_1.pdf']);
      expect(await sendReject(['AI_icx_1.pdf', 'sim_icx_1.pdf'])).toEqual(
        undefined,
      );
      await save({ kind: 'clear' });
      await open(author.token).expect(200);
    });
  });

  describe('AI mode', () => {
    it('decides nothing when AI mode is off: the chair checks by hand', async () => {
      const { author, submissionId } = await setup();
      await uploadChecked(author.token, submissionId, { pages: 2 });
      expect(await record(submissionId)).toBeNull();
    });

    it('passes a paper that meets every requirement', async () => {
      const { author, submissionId } = await setup({ aiMode: true });
      const file = await uploadChecked(author.token, submissionId);
      expect(file.autoCheck?.decision?.outcome).toBe('passed');
      expect((await record(submissionId))?.check).toMatchObject({
        decision: 'passed',
        autoSet: true,
        editable: true,
        english: true,
        column: 'single',
        pages: '10',
      });
      await t.sendQueuedEmails();
      expect(t.outbox()).toHaveLength(0); // passing isn't emailed
    });

    it('sends back a paper in the wrong layout or too short, and decides the next version again', async () => {
      const { author, submissionId } = await setup({ aiMode: true });
      const file = await uploadChecked(author.token, submissionId, {
        pages: 3,
        column: 'double',
      });
      expect(file.autoCheck?.decision?.outcome).toBe('sent_back');
      const rec = await record(submissionId);
      expect(rec?.check).toMatchObject({ decision: 'revision', autoSet: true });
      expect(rec?.correction?.reasons).toEqual([
        'Please use the single column conference template.',
        'The paper is too short (3 pages). In double column the minimum is 4 pages.',
      ]);
      await t.sendQueuedEmails();
      const email = t.outbox().find((m) => m.to === author.email);
      // The "Several problems" email lists both failed checks.
      expect(email?.text).toContain(
        'Paper layout: double column — the conference requires single column',
      );
      expect(email?.text).toContain(
        'Page count: 3 pages — double column papers need 4–15 pages',
      );
      const bell = await t.db.query<{ kind: string }>(
        'select kind from notifications where user_id = $1',
        [author.id],
      );
      expect(bell.rows.map((r) => r.kind)).toContain('screening');

      const v2 = await uploadChecked(author.token, submissionId, { pages: 12 });
      expect(v2).toMatchObject({
        version: 2,
        autoCheck: { decision: { outcome: 'passed' } },
      });
    });

    it('does not trust a result that does not describe the file (security: self-pass)', async () => {
      const { author, submissionId } = await setup({ aiMode: true });
      const outcomeOf = async (
        file: Buffer,
        claim: Record<string, unknown> = {},
      ) => {
        const up = (
          await as(author.token)
            .upload(submissionId, file, 'paper.pdf', {
              autoCheck: result(claim),
            })
            .expect(201)
        ).body as { fileId: string };
        const stored = await storedCheck(up.fileId);
        return stored?.decision;
      };
      // Says 10 pages and all good, the file has 3.
      const wrongPages = await outcomeOf(readablePdf(3));
      expect(wrongPages?.outcome).toBe('left_for_chair');
      expect(wrongPages?.reason).toMatch(/has 3 pages, not 10/);
      // Says editable English, the file is a scan (no text).
      const scan = await outcomeOf(textPdf([], 10));
      expect(scan?.outcome).toBe('left_for_chair');
      expect(scan?.reason).toMatch(/almost no text/);
      // Says English, the text is not.
      const french = await outcomeOf(
        textPdf(
          Array.from(
            { length: 14 },
            () =>
              'La méthode décrite ici permet de mesurer les résultats obtenus lors des expériences menées sur le terrain pendant deux ans',
          ),
          10,
        ),
      );
      expect(french?.outcome).toBe('left_for_chair');
      expect(french?.reason).toMatch(/does not look like English/);
      // A file that cannot be read at all cannot be confirmed.
      const unreadable = await outcomeOf(pdf());
      expect(unreadable?.outcome).toBe('left_for_chair');
      expect(unreadable?.reason).toMatch(/could not be read/);
      // Nothing was decided from any of them.
      expect(await record(submissionId, 1)).toBeNull();
    });

    it('sends back a scanned paper as not editable', async () => {
      const { author, submissionId } = await setup({ aiMode: true });
      await uploadChecked(author.token, submissionId, {
        editable: false,
        english: null,
        column: null,
        confidence: { column: 'low', english: 'low' },
      });
      expect((await record(submissionId))?.correction?.reasons).toEqual([
        'The paper is not editable (scanned or image-only PDF). Please upload a text-based PDF or Word file.',
      ]);
    });

    it('leaves a failing paper for the chair when the conference says so', async () => {
      const { author, submissionId } = await setup({
        aiMode: true,
        failMode: 'leave',
      });
      const file = await uploadChecked(author.token, submissionId, {
        pages: 2,
      });
      expect(file.autoCheck?.decision).toMatchObject({
        outcome: 'left_for_chair',
        reason: 'Page Count',
      });
      expect(await record(submissionId)).toBeNull();
    });

    it('leaves an unsure result, a failed check or no result for the chair', async () => {
      const { author, submissionId } = await setup({ aiMode: true });
      const unsure = await uploadChecked(author.token, submissionId, {
        confidence: { column: 'low', english: 'high' },
        aiError: 'The AI check is busy',
      });
      expect(unsure.autoCheck?.decision).toMatchObject({
        outcome: 'left_for_chair',
        reason: 'Not sure of the layout or language (The AI check is busy)',
      });

      const word = await as(author.token)
        .upload(submissionId, docx(), 'paper.docx', {
          autoCheck: {
            status: 'failed',
            error: 'Only PDF files can be checked automatically.',
          },
        })
        .expect(201);
      expect(word.body.autoCheck.decision).toMatchObject({
        outcome: 'left_for_chair',
        reason: 'Only PDF files can be checked automatically.',
      });

      const none = await as(author.token)
        .upload(submissionId, pdf(), 'p.pdf')
        .expect(201);
      expect(none.body.autoCheck).toBeNull();
      expect(await record(submissionId, 3)).toBeNull();
    });

    it('decides a result that arrives after the upload, once', async () => {
      const { author, submissionId } = await setup({ aiMode: true });
      const file = (
        await as(author.token)
          .upload(submissionId, readablePdf(), 'p.pdf')
          .expect(201)
      ).body as { fileId: string };
      const url = `/submissions/${submissionId}/files/${file.fileId}/auto-check`;
      const late = await as(author.token)
        .put(url, { autoCheck: result() })
        .expect(200);
      expect(late.body.decision.outcome).toBe('passed');
      await as(author.token)
        .put(url, { autoCheck: result({ pages: 2 }) })
        .expect(409);
      await as(author.token).put(url, {}).expect(400);
      const outsider = await person();
      await as(outsider.token).put(url, { autoCheck: result() }).expect(404);
    });

    it('drops "author names missing" under double-blind review', async () => {
      const { author, submissionId } = await setup({ aiMode: true });
      await t.db.query(`update conferences set review_mode = 'double_blind'`);
      const file = await uploadChecked(author.token, submissionId, {
        missing: ['author_names', 'affiliations', 'keywords'],
      });
      expect((await storedCheck(file.fileId))?.missing).toEqual(['keywords']);
    });

    it('never overrides a decision the chair already made', async () => {
      const { chair, author, submissionId } = await setup({ aiMode: true });
      const v1 = (
        await as(author.token).upload(submissionId, pdf(), 'p.pdf').expect(201)
      ).body as { fileId: string };
      await as(chair.token)
        .put(`/submissions/${submissionId}/screening/1`, {
          record: { check: { decision: 'hold' } },
        })
        .expect(200);
      const late = await as(author.token)
        .put(`/submissions/${submissionId}/files/${v1.fileId}/auto-check`, {
          autoCheck: result({ pages: 2 }),
        })
        .expect(200);
      expect(late.body.decision.outcome).toBe('already_decided');
      expect((await record(submissionId))?.check).toMatchObject({
        decision: 'hold',
        chairSet: true,
      });
    });

    it('only decides the newest version', async () => {
      const { author, submissionId } = await setup({ aiMode: true });
      const v1 = (
        await as(author.token).upload(submissionId, pdf(), 'p.pdf').expect(201)
      ).body as { fileId: string };
      await uploadChecked(author.token, submissionId); // v2: passed
      const late = await as(author.token)
        .put(`/submissions/${submissionId}/files/${v1.fileId}/auto-check`, {
          autoCheck: result({ pages: 2 }),
        })
        .expect(200);
      expect(late.body.decision).toBeUndefined();
      expect(await record(submissionId, 1)).toBeNull();
    });

    it('decides the waiting papers when a chair turns AI mode on later', async () => {
      const { chair, author, conferenceId, submissionId } = await setup();
      const file = await uploadChecked(author.token, submissionId);
      expect(await record(submissionId)).toBeNull();
      await as(chair.token)
        .put(`/conferences/${conferenceId}/screening-settings`, {
          settings: { autoInitialCheck: true },
        })
        .expect(200);
      expect((await storedCheck(file.fileId))?.decision?.outcome).toBe(
        'passed',
      );
      expect((await record(submissionId))?.check).toMatchObject({
        decision: 'passed',
      });
    });
  });
});
