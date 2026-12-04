/**
 * The merge fields every email really fills (Email Templates shows only these under "Merge fields", so a chair
 * never puts in a field that would go out empty or as a fixed sentence).
 *
 * How the lists were made: for every place that sends an email (review-emails, review-notices, review-reminders,
 * conference-emails, submission-emails) the values it passes were read, and then the whole e2e suite was run while
 * recording the values of every email sent. Each field listed here is filled from stored data (the person's name,
 * the paper's id / title / track, the screening record, the conference's dates, place and contact, the review's
 * score, ...) or computed from it.
 *
 * - TEMPLATE_FIELDS: what the editor offers for that email. `[]` = the system does not send this email yet, so it
 *   has no merge fields at all.
 * - TEMPLATE_ALSO_FILLED: still filled, so older texts keep working, but not offered (a fixed sentence, or a field
 *   another field replaced).
 *
 * test/screening.e2e-spec.ts sends every screening email with every field in it and checks none comes out empty;
 * it also checks that every template is listed here and that no template's own default text uses a field it does
 * not list.
 */

/** Every conference email also gets these two (EmailQueueService). */
const CONFERENCE = ['conference_name', 'conference_acronym'] as const;

const fields = (...names: string[]) => [...names, ...CONFERENCE];

// ---- Screening (Initial Check / Plagiarism Check) --------------------------------------------------------------

const SCREENING_PAPER = [
  'first_name',
  'submission_id',
  'paper_title',
  'upload_link',
] as const;

const CORRECTION = [
  ...SCREENING_PAPER,
  ...CONFERENCE,
  'correction_reasons',
  'correction_deadline',
  'reason',
] as const;

const REVISION = [
  ...SCREENING_PAPER,
  ...CONFERENCE,
  'revision_deadline',
  'similarity_percent',
  'similarity_limit',
  'ai_percent',
  'ai_limit',
  'contact_email',
  'conference_location',
] as const;
/** Sentences the code used to write for these emails; still filled so older saved texts keep working. */
const REVISION_SENTENCES = [
  'plagiarism_kind',
  'plagiarism_findings',
  'closing_request',
  'report_note',
  'thanks_line',
  'submit_line',
] as const;

const REJECTION = [...SCREENING_PAPER, ...CONFERENCE, 'reason'] as const;

const CO_AUTHOR = [
  'first_name',
  'submission_id',
  'paper_title',
  'corresponding_name',
  'deadline',
  ...CONFERENCE,
] as const;

// ---- Paper emails (submission-emails.service.ts, common()) -----------------------------------------------------

const PAPER = fields(
  'first_name',
  'submission_id',
  'paper_number',
  'paper_title',
  'track',
  'presentation_type',
  'edit_deadline',
  'submitter_name',
  'submission_link',
);

// ---- Decisions (review-emails.service.ts, decision()) ----------------------------------------------------------

const DECISION = fields(
  'first_name',
  'paper_title',
  'decision',
  'new_decision',
  'reason',
  'presentation_type',
  'chair_note',
  'reviews_for_author',
  'registration_deadline',
  'registration_link',
  'camera_ready_deadline',
  'final_decision_date',
  'upload_link',
);

const REVIEW_REMINDER = fields(
  'first_name',
  'pending_list',
  'review_deadline',
  'days_left',
  'review_link',
);

const LISTED: Readonly<Record<string, readonly string[]>> = {
  // Screening
  screeningCorrection: CORRECTION,
  screeningCorrectionReminder: CORRECTION,
  screeningCorrectionLastChance: CORRECTION,
  screeningRevision: REVISION,
  screeningRevisionReminder: REVISION,
  screeningRevisionLastChance: REVISION,
  screeningRevisionFinal: REVISION,
  deskRejection: REJECTION,
  screeningCoAuthor: CO_AUTHOR,
  // Paper
  coAuthorAdded: [...PAPER, 'claim_link'],
  submissionReceived: PAPER,
  newSubmissionAlert: PAPER,
  submittedOnBehalf: [...PAPER, 'chair_name'],
  fixSubmission: [...PAPER, 'issue_text', 'fix_by'],
  submissionWithdrawn: fields('first_name', 'submission_id', 'paper_title'),
  // Decisions
  acceptance: DECISION,
  rejection: DECISION,
  waitlisted: DECISION,
  minorRevision: DECISION,
  majorRevision: DECISION,
  decisionChanged: DECISION,
  finalDecisionReviewers: fields('first_name', 'paper_title', 'decision'),
  // Reviewing
  reviewAssignment: fields(
    'first_name',
    'paper_list',
    'review_deadline',
    'review_link',
  ),
  reviewRevisedPaper: fields(
    'first_name',
    'paper_title',
    'submission_id',
    'paper_version',
    'review_deadline',
    'review_link',
  ),
  assignmentRemoved: fields('first_name', 'paper_title'),
  reviewThanks: fields('first_name', 'paper_title', 'review_copy'),
  reviewSubmittedChair: fields(
    'first_name',
    'paper_title',
    'reviewer_name',
    'score',
  ),
  chairDecisionReady: fields(
    'first_name',
    'paper_title',
    'avg_score',
    'score_spread',
    'submission_link',
  ),
  reviewDeadlineExtended: fields(
    'first_name',
    'new_deadline',
    'paper_title',
    'submission_id',
    'review_link',
  ),
  reviewerPersonalReminder: fields(
    'first_name',
    'message',
    'paper_title',
    'submission_id',
    'grace_end',
    'chair_name',
    'review_link',
  ),
  chairMessageReviewer: fields(
    'first_name',
    'message',
    'paper_title',
    'submission_id',
    'review_link',
  ),
  reviewEditedByChair: fields(
    'first_name',
    'paper_title',
    'submission_id',
    'submission_link',
  ),
  reviewDueSoon: REVIEW_REMINDER,
  reviewLastDay: REVIEW_REMINDER,
  reviewOverdue: fields('first_name', 'overdue_list', 'grace_end'),
  overdueDigestChair: fields('first_name', 'overdue_list', 'grace_end'),
  reviewFormLocked: fields('first_name', 'paper_title'),
  missedReviewsChair: fields('first_name', 'paper_list', 'missing_reviewers'),
  // Team and recruitment
  reviewerInvited: fields(
    'first_name',
    'review_period',
    'activate_link',
    'login_link',
  ),
  reviewerActivateReminder: fields('first_name', 'activate_link'),
  reviewersInactiveChair: fields('first_name', 'inactive_list'),
  teamMemberJoined: fields('first_name', 'member_name', 'role'),
  // Conference
  conferenceRestored: fields('first_name', 'dashboard_link'),
  deletionApproved: fields('first_name', 'admin_note'),
  deletionRejected: fields('first_name', 'admin_note'),
  conferenceApproved: fields('first_name', 'dashboard_link', 'reason'),
  conferenceDeclined: fields('first_name', 'dashboard_link', 'reason'),
  // Not sent by the system yet: no field has a value.
  cameraReadyReminder: [],
  registrationConfirmed: [],
  registrationDeclined: [],
  reviewerProfileReminder: [],
  assignmentCancelled: [],
  reviewProgressDigest: [],
  reviewerBroadcast: [],
  cfpLive: [],
  conferenceCreated: [],
  setupReminder: [],
  submissionsOpen: [],
  deadlineApproaching: [],
  deadlineExtended: [],
  draftReminder: [],
  screeningPassed: [],
  similarityFlag: [],
  submissionEdited: [],
  submissionsClosedSummary: [],
  orgInvite: [],
  teamAccessRemoved: [],
  teamInvite: [],
  teamInviteReminder: [],
  teamRoleChanged: [],
};

/**
 * Every email that greets its recipient by `{{first_name}}` also has `{{full_name}}`. Both are set when
 * the email is queued (recipientNames): the profile's names for an account, else the full name as
 * written on the paper.
 */
export const TEMPLATE_FIELDS: Readonly<Record<string, readonly string[]>> =
  Object.fromEntries(
    Object.entries(LISTED).map(([key, list]) => [
      key,
      list.includes('first_name') && !list.includes('full_name')
        ? [
            ...list.slice(0, list.indexOf('first_name') + 1),
            'full_name',
            ...list.slice(list.indexOf('first_name') + 1),
          ]
        : list,
    ]),
  );

/**
 * The conditions an email can test with `{{#if name}} … {{else}} … {{/if}}` (core/email/email-render.ts):
 * a part of the text that is only sent in some cases. Each is "on" or "off" for the email being sent.
 */
export interface TemplateCondition {
  name: string;
  /** What it means, for the editor's list. */
  label: string;
}
/** A case shown by the editor's "Preview as": the conditions on in it (the others are off). */
export interface TemplateScenario {
  label: string;
  on: readonly string[];
}

const REVISION_CONDITIONS: readonly TemplateCondition[] = [
  {
    name: 'similarity_over',
    label: 'Similarity is over the limit (alone or with AI)',
  },
  {
    name: 'ai_over',
    label: 'AI content is over the limit (alone or with similarity)',
  },
  { name: 'both_over', label: 'Both similarity and AI content are over' },
  { name: 'only_similarity_over', label: 'Only similarity is over' },
  { name: 'only_ai_over', label: 'Only AI content is over' },
  { name: 'none_over', label: 'Neither is over (or no figure was read)' },
  { name: 'contact_email', label: 'The conference has a contact email' },
];
const REVISION_SCENARIOS: readonly TemplateScenario[] = [
  {
    label: 'Similarity only',
    on: ['similarity_over', 'only_similarity_over', 'contact_email'],
  },
  {
    label: 'AI content only',
    on: ['ai_over', 'only_ai_over', 'contact_email'],
  },
  {
    label: 'Both',
    on: ['similarity_over', 'ai_over', 'both_over', 'contact_email'],
  },
  { label: 'Neither over the limit', on: ['none_over', 'contact_email'] },
  {
    label: 'No contact email',
    on: ['similarity_over', 'only_similarity_over'],
  },
];

export const TEMPLATE_CONDITIONS: Readonly<
  Record<string, readonly TemplateCondition[]>
> = {
  screeningRevision: REVISION_CONDITIONS,
  screeningRevisionReminder: REVISION_CONDITIONS,
  screeningRevisionLastChance: REVISION_CONDITIONS,
  screeningRevisionFinal: REVISION_CONDITIONS,
  screeningCoAuthor: [
    { name: 'is_reminder', label: 'It is the reminder' },
    { name: 'is_last_day', label: 'It is the last-day reminder' },
    {
      name: 'is_last_chance',
      label: "It is the chair's last chance after the deadline",
    },
  ],
  coAuthorAdded: [
    {
      name: 'is_corresponding_author',
      label: 'The co-author is a corresponding author (gets the email updates)',
    },
  ],
};

export const TEMPLATE_SCENARIOS: Readonly<
  Record<string, readonly TemplateScenario[]>
> = {
  screeningRevision: REVISION_SCENARIOS,
  screeningRevisionReminder: REVISION_SCENARIOS,
  screeningRevisionLastChance: REVISION_SCENARIOS,
  screeningRevisionFinal: REVISION_SCENARIOS,
  screeningCoAuthor: [
    { label: 'First email', on: [] },
    { label: 'Reminder', on: ['is_reminder'] },
    { label: 'Last day', on: ['is_last_day'] },
    { label: 'Last chance', on: ['is_last_chance'] },
  ],
  coAuthorAdded: [
    { label: 'Corresponding author', on: ['is_corresponding_author'] },
    { label: 'Other co-author', on: [] },
  ],
};

const REVISION_ONLY = ['revision_reasons'] as const;
const FROM_CORRECTION = ['correction_reasons', 'correction_deadline'] as const;
const FROM_REVISION = [
  'revision_reasons',
  'revision_deadline',
  'similarity_percent',
] as const;
/** A fixed sentence ("the date shown on your submission page"), not a date from the data. */
const FIXED_DEADLINE = ['revision_deadline'] as const;

export const TEMPLATE_ALSO_FILLED: Readonly<Record<string, readonly string[]>> =
  {
    screeningCorrection: FROM_REVISION,
    screeningCorrectionReminder: FROM_REVISION,
    screeningCorrectionLastChance: FROM_REVISION,
    screeningRevision: [
      ...REVISION_ONLY,
      ...FROM_CORRECTION,
      'reason',
      ...REVISION_SENTENCES,
    ],
    screeningRevisionReminder: [
      ...REVISION_ONLY,
      ...FROM_CORRECTION,
      'reason',
      ...REVISION_SENTENCES,
    ],
    screeningRevisionLastChance: [
      ...REVISION_ONLY,
      ...FROM_CORRECTION,
      'reason',
      ...REVISION_SENTENCES,
    ],
    screeningRevisionFinal: [
      ...REVISION_ONLY,
      ...FROM_CORRECTION,
      'reason',
      ...REVISION_SENTENCES,
    ],
    screeningCoAuthor: ['kind_note'],
    coAuthorAdded: ['updates_note'],
    deskRejection: [...FROM_CORRECTION, ...FROM_REVISION],
    acceptance: FIXED_DEADLINE,
    rejection: FIXED_DEADLINE,
    waitlisted: FIXED_DEADLINE,
    minorRevision: FIXED_DEADLINE,
    majorRevision: FIXED_DEADLINE,
    decisionChanged: FIXED_DEADLINE,
    // Always the fixed text "All tracks".
    reviewerInvited: ['tracks'],
  };
