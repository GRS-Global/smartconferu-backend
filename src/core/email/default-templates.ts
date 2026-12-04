/**
 * The platform's default text of the Plagiarism Check revision emails. Their wording depends on what the
 * report found, so each email has four versions (TEMPLATE_VERSIONS): similarity too high (the email's own
 * key), AI content too high (`__ai`), both (`__both`) and other reason (`__other`). Every version is an
 * ordinary email — all its sentences in the text, merge fields only for data — so a chair can change any
 * word in Email Templates. Migration 0040 writes these texts; default-templates.spec.ts checks they send
 * the same emails as the sentences the code used to write.
 */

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
export const DEFAULT_TEMPLATES: Readonly<Record<string, DefaultTemplate>> =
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
