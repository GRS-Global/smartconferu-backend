/**
 * The platform's default text of the Plagiarism Check revision emails (and, below, of the Initial Check
 * correction emails). Their wording depends on what the
 * report found, so each email has four versions (TEMPLATE_VERSIONS): similarity too high (the email's own
 * key), AI content too high (`__ai`), both (`__both`) and other reason (`__other`). Every version is an
 * ordinary email — all its sentences in the text, merge fields only for data — so a chair can change any
 * word in Email Templates. Migration 0040 writes these texts; default-templates.spec.ts checks they send
 * the same emails as the sentences the code used to write.
 */

import { CONFERENCE_TEMPLATES } from './conference-email-templates.js';

export interface DefaultTemplate {
  subject: string;
  body: string;
}

type Case = 'similarity' | 'ai' | 'both' | 'other';
type Step = 'main' | 'reminder' | 'last' | 'final';

const p = (...lines: string[]) => lines.map((l) => `<p>${l}</p>`).join('');

const KIND: Record<Case, string> = {
  similarity: 'Similarity',
  ai: 'AI',
  both: 'Similarity & AI',
  other: 'Plagiarism',
};
const PREFIX: Record<Step, string> = {
  main: '',
  reminder: 'Reminder: ',
  last: 'Last Day: ',
  final: 'Last Chance: ',
};

const GREETING = p(
  'Dear Author,',
  'Greetings from Team {{conference_acronym}}!',
);
const REQUIREMENTS =
  p('Please follow the resubmission requirements below:') +
  '<ul><li>Revised Paper Deadline: <b>{{revision_deadline}}</b></li>' +
  '<li>Please include the Paper ID in the revised file name.</li>' +
  '<li>The revised manuscript must be submitted only to {{contact_email}}.</li></ul>';
const SIGNATURE = p(
  '--<br>Best Regards,<br>Team {{conference_acronym}},<br>{{conference_location}}',
);

const CHECK_WITH_TOOL =
  'we strongly recommend checking the revised paper using a recognized plagiarism-detection tool such as iThenticate or Turnitin before sending it to us.';
const SIMILARITY_FIGURES =
  'As per the conference requirements, the overall similarity should generally be within {{similarity_limit}}%. However, the current similarity level in your manuscript is approximately {{similarity_percent}}%, which exceeds the permitted range.';
const AI_FIGURES =
  'According to our conference requirements, the AI-paraphrased content should not exceed {{ai_limit}}%. The current report indicates {{ai_percent}}% AI-paraphrased content, which suggests that a substantial portion of the manuscript may have been modified using an AI-based paraphrasing or word-spinning tool.';

const REPORT: Record<Case, string> = {
  both: 'the plagiarism/similarity and AI reports have',
  similarity: 'the plagiarism/similarity report has',
  ai: 'the relevant report has',
  other: 'the plagiarism/similarity report has',
};

/** The first email: what was found, the figures, what to do, the requirements, the closing lines. */
function first(c: Case): string {
  const found = {
    both: 'During the final review and quality assessment of your manuscript, we identified a higher-than-acceptable level of similarity, as well as a significantly high level of AI-paraphrased content, in the submitted paper.',
    similarity:
      'During the final review and quality assessment of your manuscript, we identified a higher-than-acceptable level of similarity in the submitted paper.',
    ai: 'As part of the final quality assessment of your manuscript, we identified a significantly high level of AI-paraphrased content in the submitted paper.',
    other:
      'During the final review and quality assessment of your manuscript, we identified a level of similarity or AI-paraphrased content that is higher than the conference accepts.',
  }[c];
  const figures = {
    both: [SIMILARITY_FIGURES, AI_FIGURES],
    similarity: [SIMILARITY_FIGURES],
    ai: [AI_FIGURES],
    other: [],
  }[c];
  const todo = {
    both: `We therefore request you to revise the manuscript carefully, reduce the similarity and rewrite the affected sections so that the manuscript reflects your own original academic writing, before resubmission. For an accurate assessment, ${CHECK_WITH_TOOL}`,
    similarity: `We therefore request you to revise the manuscript carefully and reduce the similarity before resubmission. For an accurate assessment, ${CHECK_WITH_TOOL}`,
    ai: 'Kindly revise the affected sections and ensure that the manuscript reflects your own original academic writing before resubmission. We also recommend checking the revised manuscript using a standard plagiarism-checking tool such as iThenticate or Turnitin before submitting it to us.',
    other: `We therefore request you to revise the manuscript carefully before resubmission. For an accurate assessment, ${CHECK_WITH_TOOL}`,
  }[c];
  const closing = {
    both: 'Kindly ensure that the revised version meets the required similarity and AI-content criteria and is submitted within the specified deadline to avoid any delay in further processing.',
    similarity:
      'Kindly ensure that the revised version meets the required similarity criteria and is submitted within the specified deadline to avoid any delay in further processing.',
    ai: 'We request you to strictly follow the deadline and ensure that the revised manuscript meets the required standards before submission.',
    other:
      'Kindly ensure that the revised version meets the required criteria and is submitted within the specified deadline to avoid any delay in further processing.',
  }[c];
  return (
    GREETING +
    p(found, ...figures, todo) +
    REQUIREMENTS +
    p(
      closing,
      `For your reference, ${REPORT[c]} been attached to this email.`,
      c === 'ai'
        ? 'Thank you for your prompt cooperation.'
        : 'Thank you for your prompt attention and cooperation.',
    ) +
    SIGNATURE
  );
}

/** A reminder, the last-day reminder or the chair's last chance: the same format, saying what is still open. */
function followUp(c: Case, step: Exclude<Step, 'main'>): string {
  const intro = {
    reminder:
      'This is a gentle reminder that we are still awaiting the revised version of your manuscript.',
    last: 'This is a final reminder: today is the last day to submit the revised version of your manuscript.',
    final:
      'The deadline for the revised version of your manuscript has passed. We would still like to keep your paper with us, so we are giving you one last chance.',
  }[step];
  const simStatus =
    'As communicated earlier, the overall similarity in your manuscript is approximately {{similarity_percent}}%, against the conference requirement of within {{similarity_limit}}%.';
  const aiStatus =
    'As communicated earlier, the AI-paraphrased content in your manuscript is {{ai_percent}}%, against the conference requirement of not more than {{ai_limit}}%.';
  const status = {
    both: [simStatus, aiStatus],
    similarity: [simStatus],
    ai: [aiStatus],
    other: [
      'As communicated earlier, your manuscript contains a level of similarity or AI-paraphrased content that is higher than the conference accepts.',
    ],
  }[c];
  const todo = {
    both: 'Please revise the manuscript carefully, reduce the similarity and rewrite the affected sections so that it reflects your own original academic writing.',
    ai: 'Please revise the affected sections so that the manuscript reflects your own original academic writing.',
    similarity:
      'Please revise the manuscript carefully and reduce the similarity.',
    other: 'Please revise the manuscript carefully.',
  }[c];
  const closing = {
    reminder:
      'Kindly submit the revised version within the specified deadline to avoid any delay in further processing.',
    last: 'If the revised version does not reach us today, the processing of your paper may be delayed. If you need a little more time, please reply to this email and let us know.',
    final:
      'Please submit the revised version by the new deadline above. If we do not receive it by then, we will not be able to take your paper further.',
  }[step];
  return (
    GREETING +
    p(
      intro,
      ...status,
      `${todo} We recommend checking the revised paper using a recognized plagiarism-detection tool such as iThenticate or Turnitin before sending it to us.`,
    ) +
    REQUIREMENTS +
    p(
      closing,
      `For your convenience, ${REPORT[c]} been attached to this email again.`,
      step === 'final'
        ? 'Thank you for your understanding and cooperation.'
        : 'Thank you for your prompt attention and cooperation.',
    ) +
    SIGNATURE
  );
}

const EMAILS: [string, Step][] = [
  ['screeningRevision', 'main'],
  ['screeningRevisionReminder', 'reminder'],
  ['screeningRevisionLastChance', 'last'],
  ['screeningRevisionFinal', 'final'],
];
/** The versions (TEMPLATE_VERSIONS ids) and the case each is for. */
const VERSIONS: [Case, string][] = [
  ['similarity', ''],
  ['ai', 'ai'],
  ['both', 'both'],
  ['other', 'other'],
];

/** Every version of every Plagiarism Check revision email, by template key. */
const PLAGIARISM_TEMPLATES: Record<string, DefaultTemplate> =
  Object.fromEntries(
    EMAILS.flatMap(([email, step]) =>
      VERSIONS.map(([c, id]) => [
        id ? `${email}__${id}` : email,
        {
          subject: `${PREFIX[step]}${KIND[c]} - {{conference_acronym}} | Notification for Paper Id – {{submission_id}}`,
          body: step === 'main' ? first(c) : followUp(c, step),
        },
      ]),
    ),
  );

/**
 * The reminder for "Similarity too high" has its own wording (the owner's text): the figures stay out of it
 * (the first email gave them), and the report is the one sent with the first email. It says "the deadline
 * is …" rather than "tomorrow", because this reminder goes out a few days before the deadline.
 */
const SIMILARITY_REMINDER: DefaultTemplate = {
  subject: PLAGIARISM_TEMPLATES.screeningRevisionReminder.subject,
  body:
    p(
      'Dear {{first_name}} {{last_name}},',
      'Greetings from Team {{conference_acronym}}!',
      'This is a gentle reminder regarding the revision required for your manuscript due to the higher-than-acceptable similarity level identified during the final review.',
      'Paper ID: {{submission_id}}<br>Paper Title: {{paper_title}}',
      'Please note that the deadline for submitting the revised manuscript is <b>{{revision_deadline}}</b>.',
      'We kindly request you to ensure that the manuscript is carefully revised to meet the required similarity criteria before submission. We strongly recommend checking the revised manuscript using iThenticate or Turnitin before submitting the final version.',
      'Please follow the submission requirements:',
    ) +
    '<ul><li>Revised Paper Deadline: <b>{{revision_deadline}}</b></li>' +
    '<li>File Name: Please include your Paper ID {{submission_id}} in the revised manuscript file name.</li>' +
    '<li>Submission Email: The revised manuscript must be submitted only to {{contact_email}}.</li></ul>' +
    p(
      'Please ensure that your revised manuscript is submitted within the specified deadline to avoid any delay in further processing.',
      'The iThenticate Similarity/Plagiarism Report was provided with the previous communication for your reference. Kindly review it carefully while making the necessary revisions.',
      'Thank you for your prompt attention and cooperation. We look forward to receiving your revised manuscript.',
      'Best Regards,<br>Team {{conference_acronym}}<br>{{conference_location}}',
    ),
};
PLAGIARISM_TEMPLATES.screeningRevisionReminder = SIMILARITY_REMINDER;

// ---- Initial Check: the correction emails ----------------------------------------------------------------

const CORRECTION_SUBJECT = 'Next step for your paper – {{submission_id}}';
const CORRECTION_OPENING = p(
  'Dear {{first_name}},',
  "Thank you for submitting your paper to {{conference_name}}. We appreciate the effort behind it, and we'd love to see it in the programme.",
  'Paper ID: {{submission_id}}<br>Title: {{paper_title}}',
);
const CORRECTION_CLOSING = p(
  "You're very close. Once you upload the updated version by <b>{{correction_deadline}}</b> from your submission page, we'll take it from there: {{upload_link}}",
  'If you have any questions, please write to us at {{contact_email}}.',
  'Best regards,<br>The {{conference_name}} Team',
);
const ONE_THING = 'To move it forward, one thing needs your attention: ';
/** `{{chair_note}}` is the chair's own words as a paragraph (nothing when they wrote none). */
const correction = (middle: string): DefaultTemplate => ({
  subject: CORRECTION_SUBJECT,
  body: CORRECTION_OPENING + middle + '{{chair_note}}' + CORRECTION_CLOSING,
});

/**
 * The first correction email, one version per check (TEMPLATE_VERSIONS.screeningCorrection). "Several
 * problems" (the email's own key) lists everything that failed with `{{problem_list}}`.
 */
const CORRECTION_TEMPLATES: Record<string, DefaultTemplate> = {
  screeningCorrection: correction(
    p('To move it forward, please take care of the following:') +
      '{{problem_list}}',
  ),
  screeningCorrection__editable: correction(
    p(
      `${ONE_THING}the PDF you uploaded is not editable — it looks like a scanned or image-only file. Please upload a text-based PDF, exported directly from Word or LaTeX.`,
    ),
  ),
  screeningCorrection__english: correction(
    p(
      `${ONE_THING}papers for {{conference_name}} must be written in English. Please upload the English version of your paper.`,
    ),
  ),
  screeningCorrection__scope: correction(
    p(
      `${ONE_THING}in the initial check, your paper did not appear to match the topics of {{conference_name}}. Please revise it so that its contribution clearly fits one of the conference’s tracks, and upload the updated version.`,
    ),
  ),
  screeningCorrection__layout: correction(
    p(
      `${ONE_THING}your paper uses the {{paper_layout}} layout, but {{conference_name}} requires the {{required_layout}} conference template. Please reformat your paper using that template.`,
    ),
  ),
  screeningCorrection__pages: correction(
    p(
      `${ONE_THING}your paper has {{page_count}} pages, and {{paper_layout}} papers for {{conference_name}} need between {{page_min}} and {{page_max}} pages. Please adjust the length of your paper.`,
    ),
  ),
  screeningCorrection__other: correction(
    p('To move it forward, there are a few things to take care of:'),
  ),
  // The reminders: one plain email each, with the checklist of what is still open.
  screeningCorrectionReminder: {
    subject: 'Reminder: Next step for your paper – {{submission_id}}',
    body:
      p(
        'Dear {{first_name}},',
        'Paper ID: {{submission_id}}<br>Title: {{paper_title}}',
        'Just a friendly nudge: your paper is nearly ready to move forward, and a few small things are left:',
      ) +
      '{{problem_list}}{{chair_note}}' +
      p(
        "We're keen to see your updated version. The due date is <b>{{correction_deadline}}</b>, and you can upload it here: {{upload_link}}",
        'If you have any questions, please write to us at {{contact_email}}.',
        'Best regards,<br>The {{conference_name}} Team',
      ),
  },
  // The chair's Last chance after the deadline (Reminder 2, the last day, is screeningCorrectionLastChance).
  screeningCorrectionFinal: {
    subject: 'Last chance: Next step for your paper – {{submission_id}}',
    body:
      p(
        'Dear {{first_name}},',
        'Paper ID: {{submission_id}}<br>Title: {{paper_title}}',
        'The deadline for the updated version has passed, but we really hope to keep your paper with us, so we are giving you one more chance. These points are still open:',
      ) +
      '{{problem_list}}{{chair_note}}' +
      p(
        'If you can upload the updated version by <b>{{correction_deadline}}</b>, your paper can continue on its way: {{upload_link}}',
        'If you have any questions, please write to us at {{contact_email}}.',
        'Best regards,<br>The {{conference_name}} Team',
      ),
  },
  screeningCorrectionLastChance: {
    subject: 'Final reminder: Next step for your paper – {{submission_id}}',
    body:
      p(
        'Dear {{first_name}},',
        'Paper ID: {{submission_id}}<br>Title: {{paper_title}}',
        'This is a final reminder, and we really hope to keep your paper with us. These points are still open:',
      ) +
      '{{problem_list}}{{chair_note}}' +
      p(
        'If you can upload the updated version by <b>{{correction_deadline}}</b>, your paper can continue on its way: {{upload_link}}',
        'If you have any questions, please write to us at {{contact_email}}.',
        'Best regards,<br>The {{conference_name}} Team',
      ),
  },
};

/** The default text of every email that has versions or a checklist, by template key (migration 0040 writes them). */
export const DEFAULT_TEMPLATES: Readonly<Record<string, DefaultTemplate>> = {
  ...PLAGIARISM_TEMPLATES,
  ...CORRECTION_TEMPLATES,
  ...CONFERENCE_TEMPLATES,
};
