import { describe, expect, it } from 'vitest';
import {
  plagiarismIssues,
  plagiarismWording,
  type PlagiarismStep,
} from '../../modules/submissions/screening/plagiarism-notice.js';
import { DEFAULT_TEMPLATES } from './default-templates.js';
import { conditionProblem, renderTemplate } from './email-render.js';

/** The texts before 0040: the sentences came from the code as merge fields. */
const OLD_BODY =
  '<p>Dear Author,</p><p>Greetings from Team {{conference_acronym}}!</p>{{plagiarism_findings}}<p>Please follow the resubmission requirements below:</p><ul><li>Revised Paper Deadline: <b>{{revision_deadline}}</b></li><li>Please include the Paper ID in the revised file name.</li><li>{{submit_line}}</li></ul><p>{{closing_request}}</p><p>{{report_note}}</p><p>{{thanks_line}}</p><p>--<br>Best Regards,<br>Team {{conference_acronym}},<br>{{conference_location}}</p>';
const OLD_SUBJECT =
  '{{plagiarism_kind}} - {{conference_acronym}} | Notification for Paper Id – {{submission_id}}';

const STEPS: [string, PlagiarismStep, string][] = [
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

/** The values SubmissionEmailsService.plagiarismValues gives (data, conditions and the old sentences). */
function values(
  similarity: number | null,
  ai: number | null,
  step: PlagiarismStep,
  contact: string,
) {
  const f = { similarity, ai, similarityLimit: 20, aiLimit: 20 };
  const w = plagiarismWording(f, step);
  const issues = plagiarismIssues(f);
  const sim = issues.includes('similarity');
  const isAi = issues.includes('ai');
  const on = (yes: boolean) => (yes ? 'yes' : '');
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
    contact_email: contact,
    similarity_over: on(sim),
    ai_over: on(isAi),
    both_over: on(sim && isAi),
    only_similarity_over: on(sim && !isAi),
    only_ai_over: on(isAi && !sim),
    none_over: on(!sim && !isAi),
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

describe('default email templates', () => {
  it('are well formed', () => {
    for (const [key, t] of Object.entries(DEFAULT_TEMPLATES)) {
      expect(conditionProblem(t.subject), key).toBeNull();
      expect(conditionProblem(t.body), key).toBeNull();
    }
  });

  it('write exactly the plagiarism emails the code used to write, in every case', () => {
    for (const [key, step, prefix] of STEPS) {
      for (const [label, similarity, ai] of CASES) {
        for (const contact of ['help@icx.example', '']) {
          const v = values(similarity, ai, step, contact);
          const t = DEFAULT_TEMPLATES[key];
          const where = `${key} / ${label} / ${contact ? 'contact' : 'no contact'}`;
          // The one change: without a contact email, the upload link is now a link, not plain text.
          const unlinked = renderTemplate(t.body, v, { html: true }).replace(
            /<a href="([^"]+)" style="[^"]*">\1<\/a>/g,
            '$1',
          );
          expect(unlinked, where).toBe(
            renderTemplate(OLD_BODY, v, { html: true }),
          );
          expect(renderTemplate(t.subject, v, { html: false }), where).toBe(
            renderTemplate(prefix + OLD_SUBJECT, v, { html: false }),
          );
        }
      }
    }
  });

  it('write the co-author emails as before', () => {
    const coAuthor = DEFAULT_TEMPLATES.coAuthorAdded;
    const base = {
      first_name: 'Ada Lovelace',
      submitter_name: 'Carla Chair',
      paper_title: 'Graph networks',
      conference_name: 'ICX',
      conference_acronym: 'ICX 2027',
      claim_link: 'https://app.example/register',
    };
    expect(
      renderTemplate(
        coAuthor.body,
        { ...base, is_corresponding_author: 'yes' },
        { html: true },
      ),
    ).toContain('You are marked as a corresponding author');
    const other = renderTemplate(coAuthor.body, base, { html: true });
    expect(other).toContain('You can follow the paper from your dashboard');
    expect(other).not.toContain('{{');

    const subject = DEFAULT_TEMPLATES.screeningCoAuthor.subject;
    const s = (on: Record<string, string>) =>
      renderTemplate(
        subject,
        { submission_id: 'ICX-7', ...on },
        { html: false },
      );
    expect(s({})).toBe('Update on your co-authored paper – ICX-7');
    expect(s({ is_reminder: 'yes' })).toBe(
      'Reminder: Update on your co-authored paper – ICX-7',
    );
    expect(s({ is_last_day: 'yes' })).toBe(
      'Final reminder: Update on your co-authored paper – ICX-7',
    );
    expect(s({ is_last_chance: 'yes' })).toBe(
      'Last chance: Update on your co-authored paper – ICX-7',
    );
  });
});
