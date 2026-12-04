/**
 * The platform's default text of the emails whose wording changes with the case (which plagiarism
 * figure is over its limit, which reminder it is, whether a co-author gets the updates). Every
 * sentence is in the template, so a chair or Super Admin can change any word in Email Templates;
 * the merge fields are only data, and `{{#if …}}` parts (core/email/email-render.ts) pick the
 * sentences for the case. Migration 0040 writes these texts into email_templates (and into the
 * conferences' unchanged copies); this file is what the tests check them against.
 */

export interface DefaultTemplate {
  subject: string;
  body: string;
}

const p = (...lines: string[]) => lines.map((l) => `<p>${l}</p>`).join('');
const part = (condition: string, html: string) =>
  `{{#if ${condition}}}${html}{{/if}}`;

const CHECK_WITH_TOOL =
  'we strongly recommend checking the revised paper using a recognized plagiarism-detection tool such as iThenticate or Turnitin before sending it to us.';

/** "Similarity & AI", "Similarity", "AI" or "Plagiarism": the subject's first words. */
const KIND =
  part('both_over', 'Similarity & AI') +
  part('only_similarity_over', 'Similarity') +
  part('only_ai_over', 'AI') +
  part('none_over', 'Plagiarism');

const subject = (prefix: string) =>
  `${prefix}${KIND} - {{conference_acronym}} | Notification for Paper Id – {{submission_id}}`;

const GREETING = p(
  'Dear Author,',
  'Greetings from Team {{conference_acronym}}!',
);

const REQUIREMENTS =
  p('Please follow the resubmission requirements below:') +
  '<ul><li>Revised Paper Deadline: <b>{{revision_deadline}}</b></li>' +
  '<li>Please include the Paper ID in the revised file name.</li>' +
  '<li>{{#if contact_email}}The revised manuscript must be submitted only to {{contact_email}}.' +
  '{{else}}The revised manuscript must be uploaded only from your submission page: {{upload_link}}{{/if}}</li></ul>';

const SIGNATURE = p(
  '--<br>Best Regards,<br>Team {{conference_acronym}},<br>{{conference_location}}',
);

const SIMILARITY_FIGURES =
  'As per the conference requirements, the overall similarity should generally be within {{similarity_limit}}%. However, the current similarity level in your manuscript is approximately {{similarity_percent}}%, which exceeds the permitted range.';
const AI_FIGURES =
  'According to our conference requirements, the AI-paraphrased content should not exceed {{ai_limit}}%. The current report indicates {{ai_percent}}% AI-paraphrased content, which suggests that a substantial portion of the manuscript may have been modified using an AI-based paraphrasing or word-spinning tool.';

/** Plagiarism Check: "revision required", the first email. */
const revisionMain: DefaultTemplate = {
  subject: subject(''),
  body:
    GREETING +
    // What was found.
    part(
      'both_over',
      p(
        'During the final review and quality assessment of your manuscript, we identified a higher-than-acceptable level of similarity, as well as a significantly high level of AI-paraphrased content, in the submitted paper.',
      ),
    ) +
    part(
      'only_similarity_over',
      p(
        'During the final review and quality assessment of your manuscript, we identified a higher-than-acceptable level of similarity in the submitted paper.',
      ),
    ) +
    part(
      'only_ai_over',
      p(
        'As part of the final quality assessment of your manuscript, we identified a significantly high level of AI-paraphrased content in the submitted paper.',
      ),
    ) +
    part(
      'none_over',
      p(
        'During the final review and quality assessment of your manuscript, we identified a level of similarity or AI-paraphrased content that is higher than the conference accepts.',
      ),
    ) +
    // The figures.
    part('similarity_over', p(SIMILARITY_FIGURES)) +
    part('ai_over', p(AI_FIGURES)) +
    // What to do.
    part(
      'both_over',
      p(
        `We therefore request you to revise the manuscript carefully, reduce the similarity and rewrite the affected sections so that the manuscript reflects your own original academic writing, before resubmission. For an accurate assessment, ${CHECK_WITH_TOOL}`,
      ),
    ) +
    part(
      'only_similarity_over',
      p(
        `We therefore request you to revise the manuscript carefully and reduce the similarity before resubmission. For an accurate assessment, ${CHECK_WITH_TOOL}`,
      ),
    ) +
    part(
      'only_ai_over',
      p(
        'Kindly revise the affected sections and ensure that the manuscript reflects your own original academic writing before resubmission. We also recommend checking the revised manuscript using a standard plagiarism-checking tool such as iThenticate or Turnitin before submitting it to us.',
      ),
    ) +
    part(
      'none_over',
      p(
        `We therefore request you to revise the manuscript carefully before resubmission. For an accurate assessment, ${CHECK_WITH_TOOL}`,
      ),
    ) +
    REQUIREMENTS +
    // The closing request.
    part(
      'both_over',
      p(
        'Kindly ensure that the revised version meets the required similarity and AI-content criteria and is submitted within the specified deadline to avoid any delay in further processing.',
      ),
    ) +
    part(
      'only_similarity_over',
      p(
        'Kindly ensure that the revised version meets the required similarity criteria and is submitted within the specified deadline to avoid any delay in further processing.',
      ),
    ) +
    part(
      'only_ai_over',
      p(
        'We request you to strictly follow the deadline and ensure that the revised manuscript meets the required standards before submission.',
      ),
    ) +
    part(
      'none_over',
      p(
        'Kindly ensure that the revised version meets the required criteria and is submitted within the specified deadline to avoid any delay in further processing.',
      ),
    ) +
    // The attached report(s).
    part(
      'both_over',
      p(
        'For your reference, the plagiarism/similarity and AI reports have been attached to this email.',
      ),
    ) +
    part(
      'only_ai_over',
      p(
        'For your reference, the relevant report has been attached to this email.',
      ),
    ) +
    part(
      'only_similarity_over',
      p(
        'For your reference, the plagiarism/similarity report has been attached to this email.',
      ),
    ) +
    part(
      'none_over',
      p(
        'For your reference, the plagiarism/similarity report has been attached to this email.',
      ),
    ) +
    p(
      '{{#if only_ai_over}}Thank you for your prompt cooperation.{{else}}Thank you for your prompt attention and cooperation.{{/if}}',
    ) +
    SIGNATURE,
};

/** The reminders and the last chance: the same format, saying what is still open and by when. */
function revisionFollowUp(
  prefix: string,
  intro: string,
  closing: string,
  thanks: string,
): DefaultTemplate {
  return {
    subject: subject(prefix),
    body:
      GREETING +
      p(intro) +
      part(
        'similarity_over',
        p(
          'As communicated earlier, the overall similarity in your manuscript is approximately {{similarity_percent}}%, against the conference requirement of within {{similarity_limit}}%.',
        ),
      ) +
      part(
        'ai_over',
        p(
          'As communicated earlier, the AI-paraphrased content in your manuscript is {{ai_percent}}%, against the conference requirement of not more than {{ai_limit}}%.',
        ),
      ) +
      part(
        'none_over',
        p(
          'As communicated earlier, your manuscript contains a level of similarity or AI-paraphrased content that is higher than the conference accepts.',
        ),
      ) +
      part(
        'both_over',
        p(
          'Please revise the manuscript carefully, reduce the similarity and rewrite the affected sections so that it reflects your own original academic writing. We recommend checking the revised paper using a recognized plagiarism-detection tool such as iThenticate or Turnitin before sending it to us.',
        ),
      ) +
      part(
        'only_ai_over',
        p(
          'Please revise the affected sections so that the manuscript reflects your own original academic writing. We recommend checking the revised paper using a recognized plagiarism-detection tool such as iThenticate or Turnitin before sending it to us.',
        ),
      ) +
      part(
        'only_similarity_over',
        p(
          'Please revise the manuscript carefully and reduce the similarity. We recommend checking the revised paper using a recognized plagiarism-detection tool such as iThenticate or Turnitin before sending it to us.',
        ),
      ) +
      part(
        'none_over',
        p(
          'Please revise the manuscript carefully. We recommend checking the revised paper using a recognized plagiarism-detection tool such as iThenticate or Turnitin before sending it to us.',
        ),
      ) +
      REQUIREMENTS +
      p(closing) +
      p(
        'For your convenience, {{#if both_over}}the plagiarism/similarity and AI reports have{{else}}{{#if only_ai_over}}the relevant report has{{else}}the plagiarism/similarity report has{{/if}}{{/if}} been attached to this email again.',
      ) +
      p(thanks) +
      SIGNATURE,
  };
}

export const DEFAULT_TEMPLATES: Readonly<Record<string, DefaultTemplate>> = {
  screeningRevision: revisionMain,
  screeningRevisionReminder: revisionFollowUp(
    'Reminder: ',
    'This is a gentle reminder that we are still awaiting the revised version of your manuscript.',
    'Kindly submit the revised version within the specified deadline to avoid any delay in further processing.',
    'Thank you for your prompt attention and cooperation.',
  ),
  screeningRevisionLastChance: revisionFollowUp(
    'Last Day: ',
    'This is a final reminder: today is the last day to submit the revised version of your manuscript.',
    'If the revised version does not reach us today, the processing of your paper may be delayed. If you need a little more time, please reply to this email and let us know.',
    'Thank you for your prompt attention and cooperation.',
  ),
  screeningRevisionFinal: revisionFollowUp(
    'Last Chance: ',
    'The deadline for the revised version of your manuscript has passed. We would still like to keep your paper with us, so we are giving you one last chance.',
    'Please submit the revised version by the new deadline above. If we do not receive it by then, we will not be able to take your paper further.',
    'Thank you for your understanding and cooperation.',
  ),
  screeningCoAuthor: {
    subject:
      '{{#if is_reminder}}Reminder: {{/if}}{{#if is_last_day}}Final reminder: {{/if}}{{#if is_last_chance}}Last chance: {{/if}}Update on your co-authored paper – {{submission_id}}',
    body: p(
      'Dear {{first_name}},',
      'Your co-authored paper "{{paper_title}}" ({{submission_id}}) is moving ahead and needs a few updates first. {{corresponding_name}}, the corresponding author, has been asked to upload the updated version by <b>{{deadline}}</b>.',
      'Nothing is needed from you, but a quick word with {{corresponding_name}} would help.',
      'Best regards,<br>The {{conference_name}} Team',
    ),
  },
  coAuthorAdded: {
    subject:
      '{{submitter_name}} added you as a co-author — {{conference_acronym}}',
    body: p(
      'Dear {{first_name}},',
      '{{submitter_name}} has listed you as a co-author of "{{paper_title}}", submitted to {{conference_name}}.',
      '{{#if is_corresponding_author}}You are marked as a corresponding author, so you will receive every update about this paper by email.{{else}}You can follow the paper from your dashboard; the corresponding authors receive the email updates.{{/if}}',
      'Log in, or claim your free account with this email address, to follow the paper: {{claim_link}}',
      "If you're not an author of this paper, please reply to let us know.",
      'Best regards,<br>The {{conference_name}} Team',
    ),
  },
};
