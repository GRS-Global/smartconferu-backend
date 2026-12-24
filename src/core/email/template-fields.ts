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
 * - TEMPLATE_FIELDS: what the editor offers for that email. `[]` = no merge fields.
 * - TEMPLATE_ALSO_FILLED: still filled, so older texts keep working, but not offered (a fixed sentence, or a field
 *   another field replaced).
 *
 * test/screening.e2e-spec.ts sends every screening email with every field in it and checks none comes out empty;
 * it also checks that every template is listed here and that no template's own default text uses a field it does
 * not list.
 */

/** Every conference email also gets these two (EmailQueueService). */
const CONFERENCE = ['conference_name', 'conference_acronym'] as const;

/** Every conference email also gets `{{contact_email}}` (EmailQueueService.contactEmails): where to write to the conference. */
const fields = (...names: string[]) => [
  ...names,
  ...CONFERENCE,
  'contact_email',
];
/** The platform's own emails about a conference request: from the platform, so no conference contact. */
const platformFields = (...names: string[]) => [...names, ...CONFERENCE];

// ---- Screening (Initial Check / Plagiarism Check) --------------------------------------------------------------

const SCREENING_PAPER = [
  'first_name',
  'submission_id',
  'paper_title',
  'upload_link',
] as const;

/**
 * The Initial Check correction emails: the deadline, the checklist of what failed, the chair's own note,
 * and the figures behind the page-count and layout checks.
 */
const CORRECTION = [
  ...SCREENING_PAPER,
  ...CONFERENCE,
  'correction_deadline',
  'problem_list',
  'chair_note',
  'contact_email',
  'page_count',
  'page_min',
  'page_max',
  'paper_layout',
  'required_layout',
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
/** Sentences the code used to write into these emails; still filled so a conference's edited older text keeps working. */
const REVISION_SENTENCES = [
  'plagiarism_kind',
  'plagiarism_findings',
  'closing_request',
  'report_note',
  'thanks_line',
  'submit_line',
] as const;

const REJECTION = [
  ...SCREENING_PAPER,
  ...CONFERENCE,
  'reason',
  'contact_email',
] as const;

const CO_AUTHOR = [
  'first_name',
  'submission_id',
  'paper_title',
  'corresponding_name',
  'kind_note',
  'deadline',
  ...CONFERENCE,
  'contact_email',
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
  // Account (no conference: only the person's own data). They are written by the auth code (auth-emails.ts) for now;
  // these are the fields their templates use.
  welcome: ['first_name', 'profile_link'],
  verifyEmail: ['first_name', 'verify_link'],
  emailChangeConfirm: ['first_name', 'verify_link'],
  passwordReset: ['first_name', 'reset_link'],
  passwordChanged: ['first_name', 'changed_at'],
  otpCode: ['otp_code'],
  // Screening
  screeningCorrection: CORRECTION,
  screeningCorrectionReminder: CORRECTION,
  screeningCorrectionLastChance: CORRECTION,
  screeningCorrectionFinal: CORRECTION,
  screeningRevision: REVISION,
  screeningRevisionReminder: REVISION,
  screeningRevisionLastChance: REVISION,
  screeningRevisionFinal: REVISION,
  deskRejection: REJECTION,
  screeningCoAuthor: CO_AUTHOR,
  // Paper
  submissionReceived: PAPER,
  newSubmissionAlert: PAPER,
  submittedOnBehalf: [...PAPER, 'chair_name'],
  fixSubmission: [...PAPER, 'issue_text', 'fix_by'],
  // No paper link: a co-author may have no account yet (they claim one with claim_link).
  coAuthorAdded: [
    ...PAPER.filter((f) => f !== 'submission_link'),
    'claim_link',
    'updates_note',
  ],
  submissionWithdrawn: fields('first_name', 'submission_id', 'paper_title'),
  revisedByChair: fields(
    'first_name',
    'paper_title',
    'submission_id',
    'version',
    'submission_link',
  ),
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
  reviewExtensionRequested: fields(
    'first_name',
    'reviewer_name',
    'paper_title',
    'submission_id',
    'new_deadline',
    'current_deadline',
    'reason',
    'submission_link',
  ),
  reviewExtensionDeclined: fields(
    'first_name',
    'paper_title',
    'submission_id',
    'chair_note',
    'review_link',
  ),
  reviewEditedByChair: fields(
    'first_name',
    'paper_title',
    'submission_id',
    'submission_link',
  ),
  reviewAddedByChair: fields(
    'first_name',
    'paper_title',
    'submission_id',
    'submission_link',
  ),
  reviewAddedNewAccount: fields(
    'first_name',
    'paper_title',
    'submission_id',
    'submission_link',
    'account_email',
    'login_link',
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
    'tracks',
    'review_period',
    'activate_link',
    'login_link',
  ),
  reviewerActivateReminder: fields('first_name', 'activate_link'),
  reviewersInactiveChair: fields('first_name', 'inactive_list'),
  teamMemberJoined: fields('first_name', 'member_name', 'role'),
  // Conference
  conferenceRestored: platformFields('first_name', 'dashboard_link'),
  deletionApproved: platformFields('first_name', 'admin_note'),
  deletionRejected: platformFields('first_name', 'admin_note'),
  conferenceApproved: platformFields('first_name', 'dashboard_link', 'reason'),
  conferenceDeclined: platformFields('first_name', 'dashboard_link', 'reason'),
  // Not sent by the system yet: the fields are what the email will fill once it is sent (its sender must fill them).
  cameraReadyReminder: fields(
    'first_name',
    'paper_title',
    'camera_ready_deadline',
    'submission_link',
  ),
  registrationConfirmed: fields('first_name', 'registration_type'),
  registrationDeclined: fields('first_name'),
  paymentReceipt: fields('full_name', 'receipt_number', 'receipt_link'),
  reviewerProfileReminder: fields(
    'first_name',
    'missing_fields',
    'profile_link',
  ),
  assignmentCancelled: fields('first_name', 'paper_title'),
  reviewProgressDigest: fields('first_name', 'done', 'pending', 'overdue'),
  reviewerBroadcast: fields('first_name', 'message'),
  cfpLive: fields('first_name', 'cfp_link', 'submission_link'),
  conferenceCreated: fields('first_name', 'dashboard_link'),
  setupReminder: fields('first_name', 'open_date', 'missing_items'),
  submissionsOpen: fields('first_name', 'submission_link'),
  deadlineApproaching: fields(
    'first_name',
    'deadline_local',
    'submission_link',
  ),
  deadlineExtended: fields('first_name', 'new_deadline_local'),
  draftReminder: fields(
    'first_name',
    'paper_title',
    'missing_items',
    'deadline',
    'submission_link',
  ),
  screeningPassed: fields('first_name', 'submission_id', 'paper_title'),
  similarityFlag: fields('first_name', 'submission_ids', 'flag_reason'),
  submissionEdited: fields(
    'first_name',
    'submission_id',
    'paper_title',
    'changed_fields',
  ),
  submissionsClosedSummary: fields(
    'first_name',
    'total_submissions',
    'by_track',
  ),
  orgInvite: ['first_name', 'inviter_name', 'org_name', 'accept_link'],
  teamAccessRemoved: fields('first_name'),
  teamInvite: fields('first_name', 'role', 'tracks', 'accept_link'),
  teamInviteReminder: fields('first_name', 'accept_link'),
  teamRoleChanged: fields('first_name', 'old_role', 'new_role'),
};

// ---- Versions -------------------------------------------------------------------------------------------------

/**
 * One version of an email whose wording depends on the case. Each version is a complete, ordinary email
 * (its own row in email_templates, key `<email>__<id>`); the system sends the one that fits, and Email
 * Templates shows them as tabs of the one email. The email's own key holds the first version. Its On/Off
 * switch is the email's (EmailQueueService reads it from the email's key).
 */
export interface TemplateVersion {
  /** '' for the email's own row, else the suffix of `<email>__<id>`. */
  id: string;
  /** Its name in the API (what a chair picks), e.g. "similarity" for the plagiarism email's own text. */
  choice: string;
  /** The tab's name. */
  label: string;
  /** When it is sent. */
  hint: string;
}

/** The Plagiarism Check revision emails: one version per what the report found (see plagiarismVersion). */
const PLAGIARISM_VERSIONS: readonly TemplateVersion[] = [
  {
    id: '',
    choice: 'similarity',
    label: 'Similarity too high',
    hint: 'Sent when only the similarity is over the conference’s limit.',
  },
  {
    id: 'ai',
    choice: 'ai',
    label: 'AI content too high',
    hint: 'Sent when only the AI-paraphrased content is over the conference’s limit.',
  },
  {
    id: 'both',
    choice: 'both',
    label: 'Both too high',
    hint: 'Sent when the similarity and the AI-paraphrased content are both over their limits.',
  },
  {
    id: 'other',
    choice: 'other',
    label: 'Other reason',
    hint: 'Sent when the chair asks for a revision but neither figure is over its limit (or the report’s figures could not be read).',
  },
];

/** The Initial Check's first correction email: one version per check that failed, one for several (see correctionVersion). */
const CORRECTION_VERSIONS: readonly TemplateVersion[] = [
  {
    id: '',
    choice: 'several',
    label: 'Several problems',
    hint: 'Sent when more than one check failed: it lists everything to fix.',
  },
  {
    id: 'editable',
    choice: 'editable',
    label: 'PDF not editable',
    hint: 'Sent when only the PDF is not editable (scanned or image-only).',
  },
  {
    id: 'english',
    choice: 'english',
    label: 'Not in English',
    hint: 'Sent when only the language is not English.',
  },
  {
    id: 'scope',
    choice: 'scope',
    label: 'Out of scope',
    hint: 'Sent when only the scope failed: the paper does not fit the conference’s topics yet.',
  },
  {
    id: 'layout',
    choice: 'layout',
    label: 'Wrong layout',
    hint: 'Sent when only the paper layout (single / double column) is not the conference’s.',
  },
  {
    id: 'pages',
    choice: 'pages',
    label: 'Page count',
    hint: 'Sent when only the page count is outside the conference’s range (too short or too long).',
  },
  {
    id: 'other',
    choice: 'other',
    label: 'Other reason',
    hint: 'Sent when the chair asks for a correction but none of the checks failed.',
  },
];

/** The Initial Check reminders: their own words, plus the reasons of the conference (they follow the reason of the first email). */
const REMINDER_VERSIONS: readonly TemplateVersion[] = [
  {
    id: '',
    choice: 'standard',
    label: 'Standard',
    hint: 'Sent when the first email went out with one of the fixed reasons: it lists what is still open.',
  },
];

/** The optional "Plagiarism check passed" email: its own words, plus the wordings the conference adds. */
const PASSED_VERSIONS: readonly TemplateVersion[] = [
  {
    id: '',
    choice: 'standard',
    label: 'Standard email',
    hint: 'The platform wording, or your own edit of it.',
  },
];

export const TEMPLATE_VERSIONS: Readonly<
  Record<string, readonly TemplateVersion[]>
> = {
  screeningRevision: PLAGIARISM_VERSIONS,
  screeningRevisionReminder: PLAGIARISM_VERSIONS,
  screeningRevisionLastChance: PLAGIARISM_VERSIONS,
  screeningRevisionFinal: PLAGIARISM_VERSIONS,
  screeningCorrection: CORRECTION_VERSIONS,
  // The correction reminders have one text of their own; a reason the conference added to the first email adds its own.
  screeningCorrectionReminder: REMINDER_VERSIONS,
  screeningCorrectionLastChance: REMINDER_VERSIONS,
  screeningCorrectionFinal: REMINDER_VERSIONS,
  screeningPassed: PASSED_VERSIONS,
};

/**
 * Emails whose chair can add versions of their own ("reasons"): the Initial Check's first correction email, and the four
 * Plagiarism Check revision emails (first email, reminder, last chance, final). A reason a conference added is a row of its
 * own in conference_email_templates, key "<email>__x_<id>", and is worded like the email's "Other reason" version (same
 * merge fields). The emails of one family share their reasons: one name and id, one row per email (the reminders follow
 * the reason the first email went out in).
 */
export const REASON_FAMILIES: readonly (readonly string[])[] = [
  [
    'screeningCorrection',
    'screeningCorrectionReminder',
    'screeningCorrectionLastChance',
    'screeningCorrectionFinal',
  ],
  [
    'screeningRevision',
    'screeningRevisionReminder',
    'screeningRevisionLastChance',
    'screeningRevisionFinal',
  ],
  // The optional "Plagiarism check passed" email: it has no fixed versions, only reasons (wordings) the conference adds.
  ['screeningPassed'],
];
export const CUSTOM_VERSION_EMAILS: readonly string[] = REASON_FAMILIES.flat();
/** The emails that share their reasons with this one (itself included), or [] when it takes none. */
export const reasonFamilyOf = (email: string): readonly string[] =>
  REASON_FAMILIES.find((family) => family.includes(email)) ?? [];
/** The id of a version a conference added ("x_" + letters and digits): its choice name is the same. */
export const CUSTOM_VERSION_ID = /^x_[a-z0-9]{3,16}$/;
/** A version key a conference added: "screeningCorrection__x_k3j2a9" (1: the email, 2: the id). */
export const CUSTOM_VERSION_KEY = /^([A-Za-z0-9]+)__(x_[a-z0-9]{3,16})$/;
/** How a version name sent to the API looks (the fixed ones, and the ones a conference added). */
export const VERSION_CHOICE_FORMAT = /^[a-z][a-z0-9_]{0,24}$/;
/** Whether this key is a version a conference added to an email that allows it. */
export const isCustomVersionKey = (key: string): boolean => {
  const m = CUSTOM_VERSION_KEY.exec(key);
  return m !== null && CUSTOM_VERSION_EMAILS.includes(m[1]);
};
/** The template whose merge fields a key uses: a version a conference added uses its email's "Other reason" fields. */
export const fieldsKeyOf = (key: string): string => {
  const m = CUSTOM_VERSION_KEY.exec(key);
  return m && CUSTOM_VERSION_EMAILS.includes(m[1]) ? reasonBaseKey(m[1]) : key;
};
/** The template a reason of this email starts from and takes its merge fields from: its "Other reason" version, else the email itself. */
export const reasonBaseKey = (email: string): string =>
  TEMPLATE_VERSIONS[email]?.some((v) => v.id === 'other')
    ? `${email}__other`
    : email;

/** Every version name the API accepts (each email accepts only its own: versionIdOf). */
export const VERSION_CHOICES: readonly string[] = [
  ...new Set(
    Object.values(TEMPLATE_VERSIONS).flatMap((list) =>
      list.map((v) => v.choice),
    ),
  ),
];
/** A version name's id for this email ('' = its own text); undefined when the email has no such version. */
export const versionIdOf = (
  email: string,
  choice: string,
): string | undefined =>
  TEMPLATE_VERSIONS[email]?.find((v) => v.choice === choice)?.id ??
  // A reason the conference added: its choice is its id (the conference is checked where the email is made).
  (CUSTOM_VERSION_EMAILS.includes(email) && CUSTOM_VERSION_ID.test(choice)
    ? choice
    : undefined);
/** A version id's name for this email. */
export const choiceOf = (email: string, id: string): string =>
  TEMPLATE_VERSIONS[email]?.find((v) => v.id === id)?.choice ?? id;

/** The template key of one version of an email ('' = the email's own key). */
export const versionKey = (email: string, id: string | null | undefined) =>
  id ? `${email}__${id}` : email;

/** The email a template key belongs to: "screeningRevision__ai" → "screeningRevision". */
export const emailOfKey = (key: string) => key.split('__')[0];

const SIMILARITY_FIGURES = ['similarity_percent', 'similarity_limit'];
const AI_FIGURES = ['ai_percent', 'ai_limit'];
/**
 * The Plagiarism Check emails' figures a version never talks about, so the editor does not offer them: the
 * similarity version has no AI figures, the AI version no similarity figures, "Other reason" neither. They are
 * still filled (TEMPLATE_ALSO_FILLED), so a text that uses one is not flagged.
 */
function unusedFigures(email: string, id: string): readonly string[] {
  if (!email.startsWith('screeningRevision')) return [];
  if (id === '') return AI_FIGURES;
  if (id === 'ai') return SIMILARITY_FIGURES;
  if (id === 'other') return [...SIMILARITY_FIGURES, ...AI_FIGURES];
  return [];
}

/**
 * What each email (and each of its versions) offers in the editor. Every email that greets its recipient
 * by `{{first_name}}` also has `{{last_name}}` and `{{full_name}}`; both are set when the email is queued (recipientNames).
 */
export const TEMPLATE_FIELDS: Readonly<Record<string, readonly string[]>> =
  Object.fromEntries(
    Object.entries(LISTED).flatMap(([key, list]) => {
      const i = list.indexOf('first_name');
      const fields =
        i >= 0 && !list.includes('full_name')
          ? [
              ...list.slice(0, i + 1),
              'last_name',
              'full_name',
              ...list.slice(i + 1),
            ]
          : list;
      return (TEMPLATE_VERSIONS[key] ?? [{ id: '' }]).map((v) => [
        versionKey(key, v.id),
        fields.filter((f) => !unusedFigures(key, v.id).includes(f)),
      ]);
    }),
  );

const REVISION_ONLY = ['revision_reasons'] as const;
const FROM_CORRECTION = ['correction_reasons', 'correction_deadline'] as const;
const FROM_REVISION = [
  'revision_reasons',
  'revision_deadline',
  'similarity_percent',
] as const;
/** A fixed sentence ("the date shown on your submission page"), not a date from the data. */
const FIXED_DEADLINE = ['revision_deadline'] as const;

const REVISION_ALSO = [
  ...REVISION_ONLY,
  ...FROM_CORRECTION,
  'reason',
  ...REVISION_SENTENCES,
];
/** The same list for an email and each of its versions. */
const withVersions = (key: string, list: readonly string[]) =>
  (TEMPLATE_VERSIONS[key] ?? [{ id: '' }]).map(
    (v) =>
      [versionKey(key, v.id), [...list, ...unusedFigures(key, v.id)]] as const,
  );

export const TEMPLATE_ALSO_FILLED: Readonly<Record<string, readonly string[]>> =
  {
    ...Object.fromEntries(
      withVersions('screeningCorrection', [
        ...FROM_REVISION,
        'correction_reasons',
        'reason',
      ]),
    ),
    screeningCorrectionReminder: [
      ...FROM_REVISION,
      'correction_reasons',
      'reason',
    ],
    screeningCorrectionLastChance: [
      ...FROM_REVISION,
      'correction_reasons',
      'reason',
    ],
    screeningCorrectionFinal: [
      ...FROM_REVISION,
      'correction_reasons',
      'reason',
    ],
    ...Object.fromEntries([
      ...withVersions('screeningRevision', REVISION_ALSO),
      ...withVersions('screeningRevisionReminder', REVISION_ALSO),
      ...withVersions('screeningRevisionLastChance', REVISION_ALSO),
      ...withVersions('screeningRevisionFinal', REVISION_ALSO),
    ]),
    deskRejection: [...FROM_CORRECTION, ...FROM_REVISION],
    acceptance: FIXED_DEADLINE,
    rejection: FIXED_DEADLINE,
    waitlisted: FIXED_DEADLINE,
    minorRevision: FIXED_DEADLINE,
    majorRevision: FIXED_DEADLINE,
    decisionChanged: FIXED_DEADLINE,
  };
