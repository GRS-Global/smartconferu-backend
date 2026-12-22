import request from 'supertest';
import { createTestApp, type TestApp } from './support/test-app.js';

/** Formatted text a chair saves (CFP page, submission guidelines, reviewer instructions) is cleaned before it is stored. */
describe('Stored rich text is cleaned', () => {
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
    const token = await t.tokenFor(chair.id);
    const created = await http()
      .post(api('/conferences'))
      .set('Authorization', `Bearer ${token}`)
      .send({
        acronym: 'ICX 2027',
        title: 'International Conference X 2027',
        startDate: '2027-06-01',
        endDate: '2027-06-03',
      })
      .expect(201);
    const id = created.body.id as string;
    const auth = { Authorization: `Bearer ${token}` };
    const settings = (patch: Record<string, unknown>) =>
      http()
        .patch(api(`/conferences/${id}/settings`))
        .set(auth)
        .send({ settings: patch })
        .expect(200);
    const settingsOf = async () =>
      (
        await http()
          .get(api(`/conferences/${id}`))
          .set(auth)
          .expect(200)
      ).body.settings as Record<string, Record<string, unknown>>;
    const cfp = (content: Record<string, unknown>) =>
      http()
        .patch(api(`/conferences/${id}/cfp`))
        .set(auth)
        .send({ content });
    const cfpOf = async () =>
      (
        await http()
          .get(api(`/conferences/${id}/cfp`))
          .set(auth)
          .expect(200)
      ).body.content as Record<string, unknown>;
    return { settings, settingsOf, cfp, cfpOf };
  }

  const DIRTY =
    '<p onclick="steal()">Hello <b>world</b></p><img src=x onerror="alert(1)">' +
    '<script>alert(2)</script><a href="javascript:alert(3)">bad</a> ' +
    '<a href="https://ok.example/page" onmouseover="x()">good</a><iframe src="https://evil.example"></iframe>';

  it('cleans the guidelines and the reviewer instructions, and leaves the other settings alone', async () => {
    const { settings, settingsOf } = await setup();
    await settings({
      submissionPolicy: { guidelines: DIRTY, idFormat: 'prefixed' },
      reviewInstructions: { text: DIRTY, mode: 'html' },
    });
    const saved = await settingsOf();
    for (const text of [
      saved.submissionPolicy.guidelines,
      saved.reviewInstructions.text,
    ] as string[]) {
      expect(text).not.toMatch(
        /script|onerror|onclick|onmouseover|javascript:|iframe|<img/i,
      );
      expect(text).toContain('<b>world</b>');
      expect(text).toContain(
        '<a href="https://ok.example/page" target="_blank" rel="noopener noreferrer">good</a>',
      );
      expect(text).toContain('bad'); // the text of a refused link stays
    }
    expect(saved.submissionPolicy.idFormat).toBe('prefixed');
    expect(saved.reviewInstructions.mode).toBe('html');
  });

  it('keeps what the editor itself produces, and plain text, exactly as typed', async () => {
    const { settings, settingsOf } = await setup();
    const editor =
      '<h2>Format</h2><p>Use the <strong>template</strong> and <em>no more</em> than 8 pages.</p>' +
      '<ul><li>One</li><li>Two</li></ul><p><a href="mailto:chairs@example.org" target="_blank" rel="noopener noreferrer">Write to us</a></p><p><br></p>';
    await settings({ submissionPolicy: { guidelines: editor } });
    expect((await settingsOf()).submissionPolicy.guidelines).toBe(editor);
    const plain = 'Papers must be < 8 pages & written in English.\n\nThank you';
    await settings({ submissionPolicy: { guidelines: plain } });
    expect((await settingsOf()).submissionPolicy.guidelines).toBe(plain);
  });

  it('cleans the text of the Call for Papers page and keeps the rest of its content', async () => {
    const { cfp, cfpOf } = await setup();
    await cfp({ doc: DIRTY, publicSlug: 'icx-2027', accent: 'navy' }).expect(
      200,
    );
    const saved = await cfpOf();
    expect(saved.doc as string).not.toMatch(
      /script|onerror|onclick|onmouseover|javascript:|iframe|<img/i,
    );
    expect(saved.doc as string).toContain('<b>world</b>');
    expect(saved.publicSlug).toBe('icx-2027');
    expect(saved.accent).toBe('navy');
  });
});
