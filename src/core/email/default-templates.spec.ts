import { describe, expect, it } from 'vitest';
import {
  plagiarismVersion,
  plagiarismWording,
  type PlagiarismStep,
} from '../../modules/submissions/screening/plagiarism-notice.js';
import { DEFAULT_TEMPLATES } from './default-templates.js';
import { renderTemplate } from './email-render.js';
import { TEMPLATE_FIELDS, versionKey } from './template-fields.js';

/** The text before 0040: the sentences came from the code as merge fields. */
const OLD_BODY =
  '<p>Dear Author,</p><p>Greetings from Team {{conference_acronym}}!</p>{{plagiarism_findings}}<p>Please follow the resubmission requirements below:</p><ul><li>Revised Paper Deadline: <b>{{revision_deadline}}</b></li><li>Please include the Paper ID in the revised file name.</li><li>{{submit_line}}</li></ul><p>{{closing_request}}</p><p>{{report_note}}</p><p>{{thanks_line}}</p><p>--<br>Best Regards,<br>Team {{conference_acronym}},<br>{{conference_location}}</p>';
const OLD_SUBJECT =
  '{{plagiarism_kind}} - {{conference_acronym}} | Notification for Paper Id – {{submission_id}}';

const EMAILS: [string, PlagiarismStep, string][] = [
  ['screeningRevision', 'main', ''],
  ['screeningRevisionReminder', 'reminder', 'Reminder: '],
  ['screeningRevisionLastChance', 'last', 'Last Day: '],
  ['screeningRevisionFinal', 'final', 'Last Chance: '],
];
const CASES: [string, number | null, number | null][] = [
  ['similarity only', 96, 5],
  ['AI only', 10, 28],
  ['both', 96, 28],
  ['neither', 10, 5],
  ['no figures read', null, null],
];

/** The values SubmissionEmailsService.plagiarismValues gives: data, and the old sentences. */
function values(
  similarity: number | null,
  ai: number | null,
  step: PlagiarismStep,
  contact: string,
) {
  const f = { similarity, ai, similarityLimit: 20, aiLimit: 20 };
  const w = plagiarismWording(f, step);
  const link = 'https://app.example/author/icx/ICX-7';
  return {
    conference_acronym: 'ICX 2027',
    submission_id: 'ICX-7',
    revision_deadline: '8 December 2026, 11:59:59 PM India time',
    upload_link: link,
    conference_location: 'Pune, India',
    similarity_percent: similarity == null ? '—' : String(similarity),
    similarity_limit: '20',
    ai_percent: ai == null ? '—' : String(ai),
    ai_limit: '20',
    contact_email: contact || `your submission page: ${link}`,
    plagiarism_kind: w.kind,
    plagiarism_findings: w.findingsHtml,
    closing_request: w.closingRequest,
    report_note: w.reportNote,
    thanks_line: w.thanks,
    submit_line: contact
      ? `The revised manuscript must be submitted only to ${contact}.`
      : `The revised manuscript must be uploaded only from your submission page: ${link}`,
  };
}

describe('the Plagiarism Check revision emails', () => {
  it('have four plain versions each, using only the data fields they offer', () => {
    for (const [email] of EMAILS) {
      for (const id of ['', 'ai', 'both', 'other']) {
        const key = versionKey(email, id);
        const t = DEFAULT_TEMPLATES[key];
        expect(t, key).toBeDefined();
        const used = [
          ...`${t.subject} ${t.body}`.matchAll(/{{\s*([^}]*?)\s*}}/g),
        ].map((m) => m[1]);
        expect(
          used.filter((f) => !TEMPLATE_FIELDS[key].includes(f)),
          key,
        ).toEqual([]);
      }
    }
  });

  it('send exactly what the code used to write, in the version that fits the report', () => {
    for (const [email, step, prefix] of EMAILS) {
      for (const [label, similarity, ai] of CASES) {
        const f = { similarity, ai, similarityLimit: 20, aiLimit: 20 };
        // The similarity reminder has its own wording (SIMILARITY_REMINDER).
        if (
          email === 'screeningRevisionReminder' &&
          plagiarismVersion(f) === ''
        )
          continue;
        const t = DEFAULT_TEMPLATES[versionKey(email, plagiarismVersion(f))];
        const where = `${email} / ${label}`;
        const v = values(similarity, ai, step, 'help@icx.example');
        expect(renderTemplate(t.body, v, { html: true }), where).toBe(
          renderTemplate(OLD_BODY, v, { html: true }),
        );
        expect(renderTemplate(t.subject, v, { html: false }), where).toBe(
          renderTemplate(prefix + OLD_SUBJECT, v, { html: false }),
        );
        // Without a contact email, the revised paper goes to the submission page.
        const none = values(similarity, ai, step, '');
        expect(renderTemplate(t.body, none, { html: true }), where).toContain(
          'must be submitted only to your submission page: https://app.example/author/icx/ICX-7.',
        );
      }
    }
  });

  it('pick the version from the figures', () => {
    const v = (similarity: number | null, ai: number | null) =>
      plagiarismVersion({ similarity, ai, similarityLimit: 20, aiLimit: 20 });
    expect([v(96, 5), v(5, 96), v(96, 96), v(5, 5), v(null, null)]).toEqual([
      '',
      'ai',
      'both',
      'other',
      'other',
    ]);
    expect(v(20, 20)).toBe('other'); // at the limit is not over it
  });
});
