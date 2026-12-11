import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { certificateAssets } from './certificates.js';
import { createdAt, timestamptz, updatedAt } from './columns.js';
import { conferences, decisionTypes, tracks } from './conferences.js';
import {
  attendanceMode,
  decisionOutcome,
  fileKind,
  participantCategory,
  paymentMethod,
  paymentStatus,
  submissionStatus,
} from './enums.js';
import { users } from './identity.js';

export const submissions = pgTable(
  'submissions',
  {
    id: uuid().primaryKey().defaultRandom(),
    conferenceId: uuid('conference_id')
      .notNull()
      .references(() => conferences.id, { onDelete: 'cascade' }),
    /** Sequential per conference; shown with the conference acronym as the paper id. */
    paperNo: integer('paper_no').notNull(),
    trackId: uuid('track_id').references(() => tracks.id, {
      onDelete: 'set null',
    }),
    submitterId: uuid('submitter_id')
      .notNull()
      .references(() => users.id),
    title: text().notNull(),
    abstract: text().notNull().default(''),
    keywords: text()
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    details: jsonb().notNull().default({}),
    status: submissionStatus().notNull().default('submitted'),
    screening: jsonb().notNull().default({}),
    // The current decision. Authors only see it once notified (the notified_* columns).
    outcome: decisionOutcome().notNull().default('upload_pending'),
    decisionTypeId: uuid('decision_type_id').references(
      () => decisionTypes.id,
      { onDelete: 'set null' },
    ),
    decisionNote: text('decision_note'),
    deskRejected: boolean('desk_rejected').notNull().default(false),
    deskRejectReason: text('desk_reject_reason'),
    decidedAt: timestamptz('decided_at'),
    decidedBy: uuid('decided_by').references(() => users.id),
    notifiedOutcome: decisionOutcome('notified_outcome'),
    notifiedDecisionTypeId: uuid('notified_decision_type_id').references(
      () => decisionTypes.id,
      { onDelete: 'set null' },
    ),
    notifiedNote: text('notified_note'),
    notifiedAt: timestamptz('notified_at'),
    /** The review round the paper is in: 1, then 2 ... each time a revised version goes back to the reviewers. */
    reviewRound: integer('review_round').notNull().default(1),
    /** The paper version the current round reviews (null: no reviewer was ever given the paper). */
    reviewRoundVersion: integer('review_round_version'),
    /** A new version arrived after a Revision decision: it is being screened, and the next round starts when it clears. */
    roundPending: boolean('round_pending').notNull().default(false),
    withdrawnAt: timestamptz('withdrawn_at'),
    withdrawnBy: text('withdrawn_by'),
    submittedAt: timestamptz('submitted_at').notNull().defaultNow(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('submissions_conference_paper_no_key').on(t.conferenceId, t.paperNo),
    index('submissions_conference_idx').on(t.conferenceId),
    index('submissions_submitter_idx').on(t.submitterId),
    check(
      'submissions_withdrawn_by_check',
      sql`${t.withdrawnBy} in ('author', 'chair')`,
    ),
  ],
);

/**
 * The author list of a submission, in order. `user_id` is set when the author's email belongs to
 * an account (now or later), which is what gives co-authors access.
 */
/** One affiliation of an author: the institution, then its department, city and country. */
export interface AuthorPlace {
  affiliation: string | null;
  department: string | null;
  city: string | null;
  country: string | null;
}

export const submissionAuthors = pgTable(
  'submission_authors',
  {
    id: uuid().primaryKey().defaultRandom(),
    submissionId: uuid('submission_id')
      .notNull()
      .references(() => submissions.id, { onDelete: 'cascade' }),
    position: integer().notNull().default(0),
    userId: uuid('user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    name: text().notNull(),
    /** Null while the author's email is still to come ("Will add later"); they get no emails until it is added. */
    email: text(),
    /** The institution only (no department, city or country: those have their own fields). */
    affiliation: text(),
    department: text(),
    city: text(),
    country: text(),
    /**
     * Further affiliations of an author who belongs to more than one institution. The affiliation,
     * department, city and country above are the primary one; each entry here has the same four
     * fields. Empty for most authors.
     */
    otherAffiliations: jsonb('other_affiliations')
      .$type<AuthorPlace[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    isCorresponding: boolean('is_corresponding').notNull().default(false),
  },
  (t) => [
    index('submission_authors_submission_idx').on(t.submissionId),
    index('submission_authors_user_idx').on(t.userId),
    index('submission_authors_email_idx').on(sql`lower(${t.email})`),
  ],
);

/**
 * A registration fee and how it was paid, as the chair records it (the payment happens on the
 * conference's own site). The details are filled in only when the fee is paid; the amount is in
 * the conference's currency. The receipt is an optional file the chair uploads for the payer.
 */
const paymentColumns = () => ({
  payment: paymentStatus().notNull().default('not_paid'),
  amount: numeric({ precision: 12, scale: 2, mode: 'number' }),
  method: paymentMethod(),
  paidOn: date('paid_on', { mode: 'string' }),
  transactionRef: text('transaction_ref'),
  payerName: text('payer_name'),
  /** Object key in storage; every uploaded receipt stays in storage, this is the current one. */
  receiptPath: text('receipt_path'),
  receiptName: text('receipt_name'),
  receiptSize: bigint('receipt_size', { mode: 'number' }),
  receiptUploadedAt: timestamptz('receipt_uploaded_at'),
});

/**
 * An accepted paper's attendance, recorded by hand by a chair: whether it is presented in person
 * or online, and who presents it. One row per paper, created on the first change. The payments
 * are each author's own (conference_participants, category author). The presenter is kept by
 * email, so editing the author list never loses it.
 */
export const submissionRegistrations = pgTable('submission_registrations', {
  submissionId: uuid('submission_id')
    .primaryKey()
    .references(() => submissions.id, { onDelete: 'cascade' }),
  attendance: attendanceMode(),
  presenterEmail: text('presenter_email'),
  /** The chair's own note. Never shown to authors. */
  note: text(),
  updatedBy: uuid('updated_by').references(() => users.id, {
    onDelete: 'set null',
  }),
  updatedAt: updatedAt(),
});

/**
 * The signatures a conference prints on its payment receipts (its own, not the certificates'): a signatory's picture, name and
 * designation. A chair adds one the first time it is needed and reuses it; the first one added is the default. The picture is in
 * file storage (`storagePath`) under an unguessable id.
 */
export const receiptSignatures = pgTable(
  'receipt_signatures',
  {
    id: uuid().primaryKey().defaultRandom(),
    conferenceId: uuid('conference_id')
      .notNull()
      .references(() => conferences.id, { onDelete: 'cascade' }),
    name: text().notNull(),
    designation: text().notNull().default(''),
    storagePath: text('storage_path').notNull(),
    contentType: text('content_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    isDefault: boolean('is_default').notNull().default(false),
    createdBy: uuid('created_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: createdAt(),
  },
  (t) => [
    index('receipt_signatures_conference_idx').on(t.conferenceId),
    // At most one default signature per conference.
    uniqueIndex('receipt_signatures_one_default')
      .on(t.conferenceId)
      .where(sql`${t.isDefault}`),
  ],
);

/**
 * Someone who registers for the conference, with their own payment: an author of an accepted
 * paper (main author or co-author; every author of a paper pays on their own, all under the same
 * paper), or a Standard or Student participant without a paper. The chair records them by hand or
 * by import. One row per email per conference, or per email per paper for authors.
 */
export const conferenceParticipants = pgTable(
  'conference_participants',
  {
    id: uuid().primaryKey().defaultRandom(),
    conferenceId: uuid('conference_id')
      .notNull()
      .references(() => conferences.id, { onDelete: 'cascade' }),
    category: participantCategory().notNull(),
    /** The paper of an author (null for the other categories). */
    submissionId: uuid('submission_id').references(() => submissions.id, {
      onDelete: 'cascade',
    }),
    /** The author line on that paper; null once the author is taken off the paper (the record stays). */
    authorId: uuid('author_id').references(() => submissionAuthors.id, {
      onDelete: 'set null',
    }),
    /** Registered for the conference, as the chair records it. */
    registered: boolean().notNull().default(false),
    /** The day they registered: set when Registered is first turned on (the chair can change it); null while not registered. */
    registeredOn: date('registered_on', { mode: 'string' }),
    name: text().notNull(),
    email: text().notNull(),
    affiliation: text(),
    country: text(),
    attendance: attendanceMode(),
    ...paymentColumns(),
    /** ISO 4217 code of the amount; null: the conference's currency. */
    currency: text(),
    /**
     * The taxes on this payment, as the chair records them (Paid only): each a name and a rate in percent, e.g.
     * [{ "name": "GST", "rate": 18 }]. Added on top of `amount` (the fee before tax); empty: no tax.
     */
    taxes: jsonb()
      .$type<{ name: string; rate: number }[]>()
      .notNull()
      .default([]),
    /** The receipt's number, given when the fee is first recorded as Paid: 1, 2, 3… per conference. Never changes. */
    receiptNo: integer('receipt_no'),
    /** The signature printed on the receipt (the conference's receipt signatures; null: its default one). */
    signatureId: uuid('signature_id').references(() => receiptSignatures.id, {
      onDelete: 'set null',
    }),
    /** The last time the receipt was emailed. */
    receiptSentAt: timestamptz('receipt_sent_at'),
    /** Random key of the receipt's link in the email (opens without signing in), made on the first send. */
    receiptToken: text('receipt_token'),
    /** The chair's own note. Never shown to the participant. */
    note: text(),
    createdBy: uuid('created_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: createdAt(),
    updatedBy: uuid('updated_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('conference_participants_conference_idx').on(t.conferenceId),
    index('conference_participants_submission_idx').on(t.submissionId),
    uniqueIndex('conference_participants_email_key')
      .on(t.conferenceId, sql`lower(${t.email})`)
      .where(sql`${t.submissionId} is null`),
    uniqueIndex('conference_participants_paper_email_key')
      .on(t.submissionId, sql`lower(${t.email})`)
      .where(sql`${t.submissionId} is not null`),
    uniqueIndex('conference_participants_author_key').on(t.authorId),
    uniqueIndex('conference_participants_receipt_token_key').on(t.receiptToken),
    uniqueIndex('conference_participants_receipt_no_key').on(
      t.conferenceId,
      t.receiptNo,
    ),
    check(
      'conference_participants_paper_check',
      sql`(${t.category} = 'author') = (${t.submissionId} is not null)`,
    ),
    check(
      'conference_participants_currency_check',
      sql`${t.currency} is null or ${t.currency} ~ '^[A-Z]{3}$'`,
    ),
  ],
);

/**
 * The participation form a paid (or waived) author fills in on the portal to confirm their seat,
 * once the chair opened it. One per author record. Paper id and title come from the paper.
 */
export const participationForms = pgTable('participation_forms', {
  participantId: uuid('participant_id')
    .primaryKey()
    .references(() => conferenceParticipants.id, { onDelete: 'cascade' }),
  /** Physical or Digital (virtual). */
  mode: attendanceMode().notNull(),
  conferenceDate: date('conference_date', { mode: 'string' }).notNull(),
  fullName: text('full_name').notNull(),
  email: text().notNull(),
  organization: text().notNull(),
  designation: text().notNull(),
  country: text().notNull(),
  contactNumber: text('contact_number').notNull(),
  photoPath: text('photo_path').notNull(),
  photoName: text('photo_name').notNull(),
  photoSize: bigint('photo_size', { mode: 'number' }).notNull(),
  /** Printed on the receipt in place of the payer's name. */
  receiptName: text('receipt_name').notNull(),
  /** Physical only. */
  travellingFrom: text('travelling_from'),
  submittedBy: uuid('submitted_by').references(() => users.id, {
    onDelete: 'set null',
  }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const submissionFiles = pgTable(
  'submission_files',
  {
    id: uuid().primaryKey().defaultRandom(),
    submissionId: uuid('submission_id')
      .notNull()
      .references(() => submissions.id, { onDelete: 'cascade' }),
    kind: fileKind().notNull().default('paper'),
    version: integer().notNull().default(1),
    /** Object key in the papers bucket. */
    storagePath: text('storage_path').notNull(),
    fileName: text('file_name').notNull(),
    sizeBytes: bigint('size_bytes', { mode: 'number' }),
    uploadedBy: uuid('uploaded_by')
      .notNull()
      .references(() => users.id),
    uploadedAt: timestamptz('uploaded_at').notNull().defaultNow(),
    /** Result of the automatic checks run on upload (page count, format, …). */
    autoCheck: jsonb('auto_check'),
  },
  (t) => [
    unique('submission_files_storage_path_key').on(t.storagePath),
    index('submission_files_submission_idx').on(t.submissionId),
  ],
);

/**
 * A conference's payment-receipt designs, made in the same design studio as certificates: `design` is the studio's JSON document (page,
 * paper, elements with {{fields}} and picture slots), `templateKey` the built-in template it started from. The conference's Default design
 * is created from the Classic template the first time Registration is opened; the chair customises, duplicates or adds others, and the one
 * in use is `registration_settings.active_design_id`. Receipts are drawn with the design in use.
 */
export const receiptDesigns = pgTable(
  'receipt_designs',
  {
    id: uuid().primaryKey().defaultRandom(),
    conferenceId: uuid('conference_id')
      .notNull()
      .references(() => conferences.id, { onDelete: 'cascade' }),
    name: text().notNull(),
    templateKey: text('template_key').notNull(),
    design: jsonb().notNull(),
    createdBy: uuid('created_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    updatedBy: uuid('updated_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('receipt_designs_conference_idx').on(t.conferenceId)],
);

/**
 * A conference's registration settings (chairs): who issues its receipts, the receipt design in use, and
 * whether paid authors may fill in the participation form. One row, created on the first save.
 */
export const registrationSettings = pgTable('registration_settings', {
  conferenceId: uuid('conference_id')
    .primaryKey()
    .references(() => conferences.id, { onDelete: 'cascade' }),
  /** The organiser printed on receipts; null: no organiser block. */
  organiserName: text('organiser_name'),
  /** The organiser's logo, from the conference's picture library. */
  organiserLogoId: uuid('organiser_logo_id').references(
    () => certificateAssets.id,
    { onDelete: 'set null' },
  ),
  /** The organiser's tax registration number (GSTIN, VAT no.…), printed only on receipts that include tax. */
  taxRegistrationNo: text('tax_registration_no'),
  /** The receipt design in use (null: none made yet; the web app draws the Classic template). */
  activeDesignId: uuid('active_design_id').references(() => receiptDesigns.id, {
    onDelete: 'set null',
  }),
  /** Paid and waived authors may fill in the participation form. */
  participationFormOpen: boolean('participation_form_open')
    .notNull()
    .default(false),
  updatedBy: uuid('updated_by').references(() => users.id, {
    onDelete: 'set null',
  }),
  updatedAt: updatedAt(),
});
