/**
 * The platform's default text of every other conference email (paper, decision, review, team, setup and
 * recruitment emails), in the same design as the Initial Check and Plagiarism Check emails: "Dear {{first_name}},",
 * short paragraphs (the paper's ID and title as a small block), "If you have any questions, please write to us at
 * {{contact_email}}." and the sign-off "Best regards, The {{conference_name}} Team". All sentences are in the text,
 * merge fields only for data, so a chair can change any word in Email Templates. Migration 0042 writes these texts.
 *
 * Not here: the account emails (sign-up, password, login code…) and the organization invite, which have no
 * conference, and the platform's answers to a conference request (approved, declined, restored, deleted) — they
 * come from the platform, not from the conference, so they have no conference contact.
 */
import type { DefaultTemplate } from './default-templates.js';

const p = (...lines: string[]) => lines.map((l) => `<p>${l}</p>`).join('');

const GREETING = p('Dear {{first_name}},');
const CONTACT = p(
  'If you have any questions, please write to us at {{contact_email}}.',
);
const SIGNATURE = p('Best regards,<br>The {{conference_name}} Team');

/** The paper's ID and title, as in the Initial Check emails. */
const PAPER_BLOCK = 'Paper ID: {{submission_id}}<br>Title: {{paper_title}}';

/** One email: greeting, the paragraphs, the contact line, the sign-off. */
const mail = (subject: string, ...paragraphs: string[]): DefaultTemplate => ({
  subject,
  body: GREETING + p(...paragraphs) + CONTACT + SIGNATURE,
});

/** `{{chair_note}}` is the chair's own note with its line breaks (nothing when there is none). */
const REVIEWS = '{{chair_note}}Reviewer comments:<br>{{reviews_for_author}}';

export const CONFERENCE_TEMPLATES: Record<string, DefaultTemplate> = {
  // ---- Paper ----------------------------------------------------------------------------------------------
  submissionReceived: mail(
    'Submission received: {{paper_title}} ({{submission_id}})',
    'Thank you — your paper has been submitted to {{conference_name}}.',
    'Submission ID: <b>{{submission_id}}</b><br>Title: {{paper_title}}<br>Track: {{track}}<br>Type: {{presentation_type}}',
    "You can edit your submission until {{edit_deadline}}. We'll email you again when the decision is ready.",
    'View your submission: {{submission_link}}',
  ),
  coAuthorAdded: mail(
    '{{submitter_name}} added you as a co-author — {{conference_acronym}}',
    '{{submitter_name}} has listed you as a co-author of the paper below, submitted to {{conference_name}}.',
    PAPER_BLOCK,
    '{{updates_note}}',
    'Log in, or claim your free account with this email address, to follow the paper: {{claim_link}}',
    "If you're not an author of this paper, please reply to let us know.",
  ),
  submittedOnBehalf: mail(
    '{{chair_name}} submitted "{{paper_title}}" for you',
    '{{chair_name}} submitted a paper to {{conference_name}} on your behalf.',
    PAPER_BLOCK,
    'Please check the details are correct: {{submission_link}}',
  ),
  newSubmissionAlert: mail(
    'New submission {{submission_id}} in {{track}}',
    'A new paper was submitted to {{conference_name}}.',
    'Paper ID: {{submission_id}}<br>Paper number: {{paper_number}}<br>Title: {{paper_title}}<br>Track: {{track}}<br>Submitted by: {{submitter_name}}',
    'Open the paper: {{submission_link}}',
  ),
  fixSubmission: mail(
    'Action needed: please fix your submission {{submission_id}}',
    'We found a problem with your paper that needs fixing before it can move forward.',
    PAPER_BLOCK,
    '{{issue_text}}',
    'Please update your submission by <b>{{fix_by}}</b>: {{submission_link}}',
  ),
  submissionWithdrawn: mail(
    'Withdrawn: {{paper_title}} ({{submission_id}})',
    'The paper below has been withdrawn from {{conference_name}}. It will not be considered for the programme.',
    PAPER_BLOCK,
    'If this was a mistake, please contact the organisers as soon as possible.',
  ),
  submissionEdited: mail(
    'Your submission {{submission_id}} was updated',
    'Your paper was updated today.',
    PAPER_BLOCK,
    'What changed: {{changed_fields}}',
    "If you didn't make this change, please contact the organisers.",
  ),
  draftReminder: mail(
    'Your paper is not submitted yet — {{conference_acronym}}',
    'Your paper "{{paper_title}}" has <b>not been submitted</b> yet — the paper is still to be uploaded.',
    'Still missing: {{missing_items}}',
    'The deadline is {{deadline}}. Finish and submit here: {{submission_link}}',
  ),
  deadlineApproaching: mail(
    '{{conference_acronym}} submissions close {{deadline_local}}',
    'A reminder that submissions to {{conference_name}} close on <b>{{deadline_local}}</b> (your time zone).',
    'Submit here: {{submission_link}}',
  ),
  deadlineExtended: mail(
    '{{conference_acronym}} submission deadline extended',
    'Good news — the submission deadline for {{conference_name}} has been extended.',
    'New deadline: <b>{{new_deadline_local}}</b> (your time zone)',
  ),
  screeningPassed: mail(
    'Plagiarism check passed – {{submission_id}}',
    'Good news: your paper has passed the plagiarism check and now moves on to peer review.',
    PAPER_BLOCK,
    "We'll be in touch once there's a decision.",
  ),
  screeningCoAuthor: mail(
    '{{kind_note}}Update on your co-authored paper – {{submission_id}}',
    'Your co-authored paper is moving ahead and needs a few updates first. {{corresponding_name}}, the corresponding author, has been asked to upload the updated version by <b>{{deadline}}</b>.',
    PAPER_BLOCK,
    'Nothing is needed from you, but a quick word with {{corresponding_name}} would help.',
  ),
  deskRejection: mail(
    'Update on "{{paper_title}}" — {{conference_acronym}}',
    'Thank you for choosing {{conference_name}} to share your paper. We truly appreciate the effort behind your work.',
    PAPER_BLOCK,
    "After careful review, we won't be able to include it in this year's programme. The main point behind this decision:",
    '{{reason}}',
    "This reflects the fit with this edition's requirements, not the value of your research. We'd encourage you to keep building on it, and we'd be delighted to see a future submission from you.",
    'Thank you again, and we wish you all the best with your research.',
  ),
  similarityFlag: mail(
    'Similarity flag on {{submission_ids}}',
    'The system flagged {{submission_ids}} for a closer look.',
    'Why: {{flag_reason}}',
    'Open the Plagiarism page to compare and decide what to do.',
  ),
  submissionsClosedSummary: mail(
    '{{conference_acronym}} submissions closed: {{total_submissions}} papers',
    'Submissions for {{conference_name}} are now closed.',
    'Total submitted: <b>{{total_submissions}}</b><br>By track: {{by_track}}',
    'Drafts that were never submitted are listed on your dashboard.',
  ),

  // ---- Decisions ------------------------------------------------------------------------------------------
  acceptance: mail(
    'Accepted: "{{paper_title}}" — {{conference_acronym}}',
    'Congratulations! "{{paper_title}}" has been accepted for {{conference_name}} as a <b>{{presentation_type}}</b> presentation.',
    REVIEWS,
    'Next steps:<br>1. Register by {{registration_deadline}}: {{registration_link}}<br>2. Upload your camera-ready version by {{camera_ready_deadline}}',
  ),
  rejection: mail(
    'Update on "{{paper_title}}" — {{conference_acronym}}',
    `Thank you for submitting "{{paper_title}}" to {{conference_name}}, and for the effort behind it. Choosing from the submissions is never easy, and after careful consideration we won't be able to include this paper in this year's programme.`,
    'This is not a reflection of the value of your research. The reviewers took the time to share their thoughts, and we hope they help you take the work further:',
    REVIEWS,
    "We'd be delighted to see you at a future edition, and we wish you every success with this work.",
  ),
  waitlisted: mail(
    '"{{paper_title}}" is on the {{conference_acronym}} waitlist',
    'Thank you for your work on "{{paper_title}}", and for your patience. The paper has been placed on the waitlist, which means it is still very much in consideration and may be accepted if a slot in the programme opens up.',
    "You'll hear our final decision by <b>{{final_decision_date}}</b>.",
  ),
  minorRevision: mail(
    'Minor revision requested: "{{paper_title}}"',
    'Thank you for your strong work. "{{paper_title}}" is close to acceptance, and a few small changes will get it there.',
    REVIEWS,
    "We'd be glad to see your revised paper. Please upload it by <b>{{revision_deadline}}</b>: {{upload_link}}",
  ),
  majorRevision: mail(
    'Major revision requested: "{{paper_title}}"',
    'Thank you for submitting "{{paper_title}}". The reviewers have shared detailed feedback, and with some substantial changes the paper can be a strong fit before a final decision is made.',
    REVIEWS,
    "We'd be glad to see your revised version. Please upload it by <b>{{revision_deadline}}</b>: {{upload_link}}",
    'The revised version will go back to the reviewers.',
  ),
  decisionChanged: mail(
    'Updated decision on "{{paper_title}}"',
    'The decision on "{{paper_title}}" has been updated.',
    'New decision: <b>{{new_decision}}</b><br>Reason: {{reason}}',
    'This replaces our earlier email. Details are in your dashboard.',
  ),
  finalDecisionReviewers: mail(
    'Final decision on "{{paper_title}}"',
    'The final decision on "{{paper_title}}", which you reviewed, is: <b>{{decision}}</b>.',
    'Thank you for helping shape the {{conference_name}} programme.',
  ),

  // ---- Reviewing ------------------------------------------------------------------------------------------
  reviewAssignment: mail(
    '{{conference_acronym}}: papers assigned to you for review',
    'The following papers have been assigned to you:',
    '{{paper_list}}',
    'Please submit your reviews by <b>{{review_deadline}}</b>.',
    'Start reviewing: {{review_link}}',
  ),
  reviewRevisedPaper: mail(
    '{{conference_acronym}}: revised paper to review – {{submission_id}}',
    'The author of the paper below has uploaded version {{paper_version}} after the chair asked for a revision. You reviewed the earlier version, so it is back in your queue for a new review.',
    PAPER_BLOCK,
    'Your review of the earlier version stays visible while you write the new one. Please send your review by <b>{{review_deadline}}</b>.',
    'Open the paper: {{review_link}}',
  ),
  assignmentRemoved: mail(
    'Update: "{{paper_title}}" removed from your queue',
    '"{{paper_title}}" no longer needs your review and has been removed from your queue. Nothing else changes for your other papers.',
  ),
  assignmentCancelled: mail(
    '"{{paper_title}}" no longer needs your review',
    '"{{paper_title}}" no longer needs your review — the assignment has been closed. Thank you for your time on {{conference_name}}.',
  ),
  reviewThanks: mail(
    'Thank you for your review of "{{paper_title}}"',
    'Thank you for reviewing "{{paper_title}}". A copy of your review is below for your records:',
    '{{review_copy}}',
    'You can edit it until the decision is made.',
  ),
  reviewSubmittedChair: mail(
    'New review on "{{paper_title}}" — score {{score}}',
    '{{reviewer_name}} submitted a review of "{{paper_title}}".',
    'Score: <b>{{score}}</b>',
  ),
  chairDecisionReady: mail(
    'Ready for decision: "{{paper_title}}"',
    'All required reviews are in for "{{paper_title}}".',
    'Average score: <b>{{avg_score}}</b><br>Spread: {{score_spread}}',
    'Record a decision: {{submission_link}}',
  ),
  reviewDeadlineExtended: mail(
    'Your review deadline is extended to {{new_deadline}}',
    'Your review deadline for {{conference_name}} has been extended to <b>{{new_deadline}}</b> and the form is open again.',
    PAPER_BLOCK,
    'Continue your review: {{review_link}}',
  ),
  reviewerPersonalReminder: mail(
    'A note from {{chair_name}} about "{{paper_title}}"',
    '{{message}}',
    `${PAPER_BLOCK}<br>Please submit your review by {{grace_end}}.`,
    'Thank you,<br>{{chair_name}}',
  ),
  chairMessageReviewer: mail(
    'Question from the chair about "{{paper_title}}"',
    'The chair has a question about your review of the paper below:',
    PAPER_BLOCK,
    '{{message}}',
    "Reply in the paper's discussion: {{review_link}}",
  ),
  reviewEditedByChair: mail(
    'The chair edited your review of "{{paper_title}}"',
    'The conference chair made changes to the review you submitted for the paper below. You can see the updated version on your review page.',
    PAPER_BLOCK,
    '{{submission_link}}',
  ),
  reviewAddedByChair: mail(
    'The chair added your review of "{{paper_title}}"',
    'The conference chair added the review of the paper below on your behalf, so you don’t need to send it. Please open it to check that it is right; you can still correct it until the paper has a decision.',
    PAPER_BLOCK,
    '{{submission_link}}',
  ),
  reviewAddedNewAccount: mail(
    'Your review of "{{paper_title}}" was added for {{conference_acronym}}',
    'The chair of {{conference_name}} added your review of the paper below on your behalf, so you don’t need to send it.',
    PAPER_BLOCK,
    'An account was made for you with this email address ({{account_email}}). To use it, open the login page, choose <b>Forgot password?</b> and enter this address to set your password: {{login_link}}',
    'You can then check the review, and correct it until the paper has a decision: {{submission_link}}',
  ),
  reviewDueSoon: mail(
    '{{days_left}} left to review — {{conference_acronym}}',
    'A friendly reminder: you have <b>{{days_left}}</b> left to submit your review (due <b>{{review_deadline}}</b>). Still pending:',
    '{{pending_list}}',
    'Open your review queue: {{review_link}}',
  ),
  reviewLastDay: mail(
    'Last day to review — {{conference_acronym}}',
    'Today is the last day to submit your review (due <b>{{review_deadline}}</b>). These are still pending:',
    '{{pending_list}}',
    'Please submit them today: {{review_link}}',
    "If you can't finish in time, let the chair know as soon as you can so the paper can be reassigned.",
  ),
  reviewOverdue: mail(
    'Overdue: your {{conference_acronym}} review',
    'The review deadline has passed and these reviews are still missing:',
    '{{overdue_list}}',
    'The form stays open until <b>{{grace_end}}</b>. After that, the chair may reassign the paper.',
  ),
  overdueDigestChair: mail(
    '{{conference_acronym}}: overdue reviews today',
    'These reviews are overdue. The grace period ends {{grace_end}}.',
    '{{overdue_list}}',
    'Use "Send reminder" next to a reviewer to send a personal nudge.',
  ),
  reviewFormLocked: mail(
    'Review form locked: "{{paper_title}}"',
    'The grace period for "{{paper_title}}" has ended and the review form is now locked. The chair will decide whether to extend your deadline or reassign the paper.',
  ),
  missedReviewsChair: mail(
    '{{conference_acronym}}: papers with missed reviews',
    'The grace period is over and these papers are missing reviews:',
    '{{paper_list}}<br>Missing: {{missing_reviewers}}',
    'For each one you can extend, replace the reviewer, decide with the reviews received, or review it yourself.',
  ),
  reviewProgressDigest: mail(
    '{{conference_acronym}} review progress: {{done}} done, {{pending}} pending',
    'Review progress for {{conference_name}}:',
    'Done: <b>{{done}}</b> · Pending: {{pending}} · Overdue: {{overdue}}',
    'Papers at risk and reviewers with the most pending reviews are on your Peer Review page.',
  ),
  reviewerBroadcast: mail(
    'A message for {{conference_acronym}} reviewers',
    '{{message}}',
  ),

  // ---- Team and recruitment -------------------------------------------------------------------------------
  reviewerInvited: mail(
    "You've been added as a reviewer for {{conference_acronym}}",
    "You've been added to the review committee of {{conference_name}}.",
    'Tracks: {{tracks}}<br>Review period: {{review_period}}',
    'New here? Activate your account and set a password: {{activate_link}}<br>Already have an account? Just log in: {{login_link}}',
    'Reviewer guidelines are available once you log in.',
  ),
  reviewerActivateReminder: mail(
    'Reminder: activate your {{conference_acronym}} reviewer account',
    "Your reviewer account for {{conference_name}} isn't active yet. It only takes a minute:",
    '{{activate_link}}',
  ),
  reviewerProfileReminder: mail(
    'Help us match you to the right papers',
    'Your reviewer profile is missing: {{missing_fields}}.',
    'The chair uses these to match you with papers in your area, so a complete profile means more relevant assignments.',
    'Update your profile: {{profile_link}}',
  ),
  reviewersInactiveChair: mail(
    "{{conference_acronym}}: reviewers who haven't activated yet",
    "These reviewers haven't activated their account yet:",
    '{{inactive_list}}',
    'You can resend their invitation from Peer Review › Reviewers.',
  ),
  teamInvite: mail(
    "You're invited to join the {{conference_acronym}} team as {{role}}",
    "You've been invited to join the organizing team of {{conference_name}} as <b>{{role}}</b>.",
    'Tracks: {{tracks}}',
    "Once you accept you'll be able to open the conference workspace with the access that comes with this role.",
    'Accept the invitation: {{accept_link}}',
  ),
  teamInviteReminder: mail(
    'Reminder: your invitation to the {{conference_acronym}} team',
    'Just a reminder that your invitation to the {{conference_name}} team is still waiting.',
    'Accept it here: {{accept_link}}',
  ),
  teamMemberJoined: mail(
    '{{member_name}} joined the {{conference_acronym}} team',
    '{{member_name}} accepted your invitation and joined the {{conference_name}} team as {{role}} today.',
  ),
  teamRoleChanged: mail(
    'Your role on {{conference_acronym}} has changed',
    'Your role on the {{conference_name}} team has changed.',
    'Before: {{old_role}}<br>Now: <b>{{new_role}}</b>',
    'Your access in the conference workspace has been updated to match.',
  ),
  teamAccessRemoved: mail(
    'Your access to {{conference_acronym}} has ended',
    'Your access to the {{conference_name}} workspace ended today. Thank you for your help with the conference.',
    'If you think this is a mistake, please contact the Conference Chair.',
  ),

  // ---- Conference setup -----------------------------------------------------------------------------------
  conferenceCreated: mail(
    "{{conference_name}} is created — here's what's next",
    '{{conference_name}} is saved as a draft. Before you publish, work through the setup checklist: dates, tracks, submission form, review form and registration fees.',
    'Open your conference: {{dashboard_link}}',
  ),
  setupReminder: mail(
    "{{conference_acronym}} opens on {{open_date}} — setup isn't finished",
    'Submissions for {{conference_name}} are planned to open on {{open_date}}, but a few things are still missing:',
    '{{missing_items}}',
    'Finish these and publish the conference so authors can submit on time.',
  ),
  submissionsOpen: mail(
    'Submissions for {{conference_acronym}} are open',
    'The submission form for {{conference_name}} opened today and is accepting papers.',
    'Submission link: {{submission_link}}',
  ),
  cfpLive: mail(
    'The {{conference_acronym}} Call for Papers is live',
    'The Call for Papers for {{conference_name}} is now public.',
    'Public page: {{cfp_link}}<br>Submission link: {{submission_link}}',
    'Share these with your network, mailing lists and partners.',
  ),

  // ---- After acceptance -----------------------------------------------------------------------------------
  cameraReadyReminder: mail(
    'Camera-ready copy due for "{{paper_title}}"',
    'The camera-ready version of "{{paper_title}}" is due by <b>{{camera_ready_deadline}}</b>.',
    'Upload your final files: {{submission_link}}',
  ),
  registrationConfirmed: mail(
    'Your registration for {{conference_name}} has been confirmed',
    'Your registration for {{conference_name}} ({{registration_type}}) is confirmed. A receipt has been sent separately.',
  ),
  registrationDeclined: mail(
    'Offline payment declined for {{conference_name}}',
    'Your offline payment for {{conference_name}} could not be verified and has been declined. Please contact us for assistance.',
  ),
};
