import * as rules from '../../core/rbac/access-rules.js';
import { taxLines, totalOf } from './payment.js';
import { submittedAsAuthor } from '../../core/rbac/authorship.js';
import type {
  AssignmentStatus,
  ConferenceAccess,
  SubmissionAccess,
} from '../../core/rbac/access-rules.js';
import type {
  PaperParticipantResponse,
  PaymentResponse,
  RegistrationResponse,
  SubmissionResponse,
  SubmissionView,
} from './dto/submission.dto.js';
import type { PaperBundle, ParticipantRow } from './submissions.repository.js';
import { DELETED_USER_TAG } from '../conferences/conference.mapper.js';

type PaymentRow = Pick<
  ParticipantRow,
  | 'registered'
  | 'registeredOn'
  | 'taxes'
  | 'payment'
  | 'currency'
  | 'receiptNo'
  | 'signatureId'
  | 'receiptSentAt'
  | 'amount'
  | 'method'
  | 'paidOn'
  | 'transactionRef'
  | 'payerName'
  | 'receiptPath'
  | 'receiptName'
  | 'receiptSize'
  | 'receiptUploadedAt'
>;

/** An author's name as shown: with "(Deleted user)" when their account was deleted (the paper keeps them as an author). */
function authorName(
  bundle: Pick<PaperBundle, 'deletedAuthorIds'>,
  author: { name: string; userId: string | null },
): string {
  return author.userId && bundle.deletedAuthorIds.includes(author.userId)
    ? `${author.name} (${DELETED_USER_TAG})`
    : author.name;
}

/** Outcomes that are stages of a paper, not decisions. */
export const STAGE_OUTCOMES = [
  'upload_pending',
  'no_decision',
  'plagiarism_clear',
];

/** Decisions that make a paper accepted: payment and attendance apply to these. */
export const ACCEPTED_OUTCOMES: readonly string[] = ['accept', 'registered'];

/**
 * An accepted paper's attendance and presenter: the chair sees it once the paper is accepted, an
 * author once they were told so; nobody sees it on a paper that isn't (or is no longer) accepted.
 */
function registrationOf(
  bundle: PaperBundle,
  view: SubmissionView,
): RegistrationResponse | null {
  const { submission: s, registration: r, authors } = bundle;
  const accepted =
    view === 'chair'
      ? ACCEPTED_OUTCOMES.includes(s.outcome)
      : view === 'author' &&
        s.notifiedOutcome !== null &&
        ACCEPTED_OUTCOMES.includes(s.notifiedOutcome);
  if (!accepted || s.status === 'withdrawn') return null;
  const presenterEmail = r?.presenterEmail ?? null;
  const presenter = presenterEmail
    ? authors.find(
        (a) => a.email?.toLowerCase() === presenterEmail.toLowerCase(),
      )
    : undefined;
  // Each author pays on their own: how far the paper's authors are (an author without a record: not paid).
  const records = bundle.participants;
  return {
    attendance: r?.attendance ?? null,
    presenterEmail,
    presenterName: presenter ? authorName(bundle, presenter) : null,
    note: view === 'chair' ? (r?.note ?? null) : null,
    updatedAt: iso(r?.updatedAt ?? null),
    payments: {
      authors: authors.length,
      paid: records.filter((p) => p.payment === 'paid').length,
      waived: records.filter((p) => p.payment === 'waived').length,
      registered: records.filter((p) => p.registered).length,
    },
  };
}

/** The fields of PaymentResponse as a plain object type, so it can be spread into a response. */
type PaymentFields = { [K in keyof PaymentResponse]: PaymentResponse[K] };

/** The payment part of an author or a participant (a missing row: not registered, not paid). */
export function paymentOf(
  row: PaymentRow | null,
  currency: string | null,
): PaymentFields {
  return {
    registered: row?.registered ?? false,
    registeredOn: row?.registeredOn ?? null,
    payment: row?.payment ?? 'not_paid',
    amount: row?.amount ?? null,
    taxes: row?.amount != null ? taxLines(row.amount, row.taxes) : [],
    total: row?.amount != null ? totalOf(row.amount, row.taxes) : null,
    currency: row?.currency ?? currency,
    method: row?.method ?? null,
    paidOn: row?.paidOn ?? null,
    transactionRef: row?.transactionRef ?? null,
    payerName: row?.payerName ?? null,
    receipt:
      row?.receiptPath && row.receiptName
        ? {
            fileName: row.receiptName,
            sizeBytes: row.receiptSize,
            uploadedAt: iso(row.receiptUploadedAt),
          }
        : null,
    receiptNo: row?.receiptNo ?? null,
    signatureId: row?.signatureId ?? null,
    receiptSentAt: iso(row?.receiptSentAt ?? null),
  };
}

/** A receipt can be drawn for a fee recorded as Paid (it has its number then). */
export const hasReceipt = (
  row: Pick<ParticipantRow, 'payment' | 'receiptNo'>,
) => row.payment === 'paid' && row.receiptNo !== null;

/**
 * The paper's authors' own registrations and payments: chairs see them all while the paper is
 * accepted; an author sees only their own (an author line linked to their account) once told the
 * paper is accepted.
 */
function participantsOf(
  bundle: PaperBundle,
  view: SubmissionView,
  userId: string,
): PaperParticipantResponse[] {
  const { submission: s, authors } = bundle;
  if (s.status === 'withdrawn') return [];
  if (view === 'chair') {
    if (!ACCEPTED_OUTCOMES.includes(s.outcome)) return [];
  } else if (
    view !== 'author' ||
    s.notifiedOutcome === null ||
    !ACCEPTED_OUTCOMES.includes(s.notifiedOutcome)
  ) {
    return [];
  }
  return bundle.participants
    .filter((p) => view === 'chair' || isOwnRecord(p, authors, userId))
    .map((p) => {
      const form = bundle.forms.find((f) => f.participantId === p.id);
      return {
        id: p.id,
        authorId: p.authorId,
        name: p.name,
        email: p.email,
        attendance: p.attendance,
        ...paymentOf(p, bundle.currency),
        note: view === 'chair' ? p.note : null,
        participation: form
          ? {
              mode: form.mode,
              conferenceDate: form.conferenceDate,
              submittedAt: form.createdAt.toISOString(),
              updatedAt: form.updatedAt.toISOString(),
            }
          : null,
        updatedAt: p.updatedAt.toISOString(),
      };
    });
}

/**
 * An author's own record on a paper: its author line is linked to the user's account, or (a line
 * taken off the list, or not linked) its email is one of the user's author lines' emails.
 */
export function isOwnRecord(
  record: Pick<ParticipantRow, 'authorId' | 'email'>,
  authors: readonly Pick<
    PaperBundle['authors'][number],
    'id' | 'userId' | 'email'
  >[],
  userId: string,
): boolean {
  const mine = authors.filter((a) => a.userId === userId);
  return mine.some(
    (a) =>
      a.id === record.authorId ||
      (a.email !== null &&
        a.email.toLowerCase() === record.email.toLowerCase()),
  );
}

/** "ISBM 2026-27" → "ISBM": the prefix of a conference's paper ids. */
export function paperPrefix(acronym: string): string {
  return (
    (acronym.split(/\s+/)[0] || 'PAPER')
      .replace(/[^A-Za-z0-9]/g, '')
      .toUpperCase() || 'PAPER'
  );
}

export const paperId = (acronym: string, paperNo: number) =>
  `${paperPrefix(acronym)}-${paperNo}`;

const iso = (value: Date | null) => value?.toISOString() ?? null;

/** The user's standing on a paper, from data already loaded (no query). */
export function accessFor(
  bundle: PaperBundle,
  conference: ConferenceAccess,
  userId: string,
  reviewMode: SubmissionAccess['reviewMode'],
  assignmentStatus: AssignmentStatus | null = null,
): SubmissionAccess {
  const { submission, authors } = bundle;
  return {
    submissionId: submission.id,
    conference,
    policy: bundle.policy,
    reviewMode,
    status: submission.status,
    outcome: submission.outcome,
    notifiedOutcome: submission.notifiedOutcome,
    isSubmitter: submission.submitterId === userId,
    isListedAuthor: authors.some((a) => a.userId === userId),
    isClaimed: authors.some((a) => a.userId !== null),
    assignmentStatus,
  };
}

export function viewOf(access: SubmissionAccess): SubmissionView {
  if (rules.isChair(access.conference)) {
    return 'chair';
  }
  return rules.isAuthorOf(access) ? 'author' : 'reviewer';
}

/** The chair's open "Ask author to fix", kept in the paper's details. */
function fixRequestOf(
  details: Record<string, unknown>,
): { issue: string; fixBy: string; at: string } | null {
  const f = details.fixRequest;
  if (typeof f !== 'object' || !f) return null;
  const r = f as Record<string, unknown>;
  return typeof r.issue === 'string' && r.issue
    ? {
        issue: r.issue,
        fixBy: typeof r.fixBy === 'string' ? r.fixBy : '',
        at: typeof r.at === 'string' ? r.at : '',
      }
    : null;
}

/** The paper as this user may see it. */
export function toSubmission(
  bundle: PaperBundle,
  conference: { slug: string; acronym: string },
  access: SubmissionAccess,
  userId: string,
): SubmissionResponse {
  const { submission: s, authors, files } = bundle;
  const view = viewOf(access);
  const details = s.details as Record<string, unknown>;
  const text = (key: string) =>
    typeof details[key] === 'string' ? (details[key] as string) : null;
  const paperFiles = files.filter((f) => f.kind !== 'supplementary');

  // Authors see only what they were told: an unsent decision still reads as under review.
  const told = s.notifiedOutcome;
  const authorOutcome =
    told ?? (STAGE_OUTCOMES.includes(s.outcome) ? s.outcome : 'no_decision');

  // The chair's screening record per version, with each version's automatic check.
  const screening =
    view === 'reviewer'
      ? null
      : {
          ...(s.screening as Record<string, unknown>),
          ...Object.fromEntries(
            paperFiles.map((f, i) => {
              const key = String(i + 1);
              const record = (s.screening as Record<string, unknown>)[key];
              return [
                key,
                {
                  ...(typeof record === 'object' && record ? record : {}),
                  ...(view === 'chair' && f.autoCheck
                    ? { auto: f.autoCheck }
                    : {}),
                },
              ];
            }),
          ),
        };

  return {
    id: s.id,
    paperId: paperId(conference.acronym, s.paperNo),
    paperNo: s.paperNo,
    conferenceId: s.conferenceId,
    conferenceSlug: conference.slug,
    conferenceAcronym: conference.acronym,
    view,
    title: s.title,
    abstract: s.abstract,
    keywords: s.keywords,
    track: text('track'),
    presentationType: text('presentationType'),
    responses:
      typeof details.responses === 'object' && details.responses
        ? (details.responses as Record<string, unknown>)
        : {},
    authors: rules.canSeeAuthors(access)
      ? authors.map((a) => ({
          name: authorName(bundle, a),
          email: a.email,
          affiliation: a.affiliation,
          department: a.department,
          city: a.city,
          country: a.country,
          otherAffiliations: a.otherAffiliations,
          corresponding: a.isCorresponding,
          hasAccount: a.userId !== null,
        }))
      : null,
    status: s.status,
    outcome: view === 'author' ? authorOutcome : s.outcome,
    decisionTypeId:
      view === 'author'
        ? told
          ? s.notifiedDecisionTypeId
          : STAGE_OUTCOMES.includes(s.outcome)
            ? s.decisionTypeId
            : null
        : s.decisionTypeId,
    decisionNote:
      view === 'chair'
        ? s.decisionNote
        : view === 'author'
          ? s.notifiedNote
          : null,
    notifiedOutcome: view === 'chair' ? s.notifiedOutcome : null,
    notifiedAt: view === 'reviewer' ? null : iso(s.notifiedAt),
    screening,
    files: files.map((f) => ({
      id: f.id,
      kind: f.kind,
      version: f.version,
      fileName: f.fileName,
      sizeBytes: f.sizeBytes,
      uploadedAt: f.uploadedAt.toISOString(),
      // Added by someone who is not one of the paper's authors: a chair, on their behalf.
      addedByChair:
        view !== 'reviewer' &&
        f.uploadedBy !== null &&
        f.uploadedBy !== s.submitterId &&
        !authors.some((a) => a.userId === f.uploadedBy),
      autoCheck:
        view === 'chair'
          ? (f.autoCheck as Record<string, unknown> | null)
          : null,
    })),
    fixRequest: view === 'reviewer' ? null : fixRequestOf(details),
    registration: registrationOf(bundle, view),
    participants: participantsOf(bundle, view, userId),
    withdrawnAt: iso(s.withdrawnAt),
    withdrawnBy: s.withdrawnBy,
    submittedAt: s.submittedAt.toISOString(),
    updatedAt: s.updatedAt.toISOString(),
    mySubmission: submittedAsAuthor(s, userId),
    myPaper:
      submittedAsAuthor(s, userId) || authors.some((a) => a.userId === userId),
    myCorresponding:
      submittedAsAuthor(s, userId) ||
      authors.some((a) => a.userId === userId && a.isCorresponding),
    can: {
      editDetails: rules.canEditDetails(access),
      editAuthors: rules.canEditAuthors(access),
      withdraw: rules.canWithdraw(access),
      restore: rules.canRestore(access),
      uploadFile: rules.canUploadFile(access),
      decide: rules.canDecide(access),
    },
  };
}
