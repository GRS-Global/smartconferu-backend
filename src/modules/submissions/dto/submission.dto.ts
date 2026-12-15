import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEmail,
  IsIn,
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  IsJsonObjectOfSize,
  MaxDecimals,
} from '../../../core/validation/validators.js';
import {
  MAX_TAXES,
  MAX_TAX_NAME,
  PAYMENT_METHODS,
  type PaymentMethod,
} from '../payment.js';
import {
  VERSION_CHOICE_FORMAT,
  VERSION_CHOICES,
} from '../../../core/email/template-fields.js';

export { PAYMENT_METHODS, type PaymentMethod };

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;
const trimToNull = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() || null : value;
const cleanKeywords = ({ value }: { value: unknown }) =>
  Array.isArray(value)
    ? [
        ...new Set(
          value
            .map((v) => (typeof v === 'string' ? v.trim() : v))
            .filter((v) => v !== ''),
        ),
      ]
    : value;

// Requests ----------------------------------------------------------------------------------

/** One affiliation of an author who belongs to more than one institution. */
export class AuthorPlaceDto {
  @ApiPropertyOptional({ nullable: true, type: String })
  @IsOptional()
  @Transform(trimToNull)
  @IsString()
  @MaxLength(300)
  affiliation?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  @IsOptional()
  @Transform(trimToNull)
  @IsString()
  @MaxLength(300)
  department?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  @IsOptional()
  @Transform(trimToNull)
  @IsString()
  @MaxLength(120)
  city?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  @IsOptional()
  @Transform(trimToNull)
  @IsString()
  @MaxLength(100)
  country?: string | null;
}

export class AuthorDto {
  @ApiProperty({ example: 'Ada Lovelace' })
  @Transform(trim)
  @IsString()
  @IsNotEmpty({ message: 'Every author needs a name.' })
  @MaxLength(200)
  name: string;

  @ApiPropertyOptional({
    example: 'ada@university.edu',
    nullable: true,
    type: String,
    description:
      'Empty while it is still to come ("Will add later"). The corresponding authors always need one; an author submitting gives their own and at least one co-author\'s (when the paper has co-authors).',
  })
  @IsOptional()
  @Transform(trimToNull)
  @IsEmail({}, { message: "That isn't a valid email address." })
  @MaxLength(254)
  email?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  @IsOptional()
  @Transform(trimToNull)
  @IsString()
  @MaxLength(300)
  affiliation?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  @IsOptional()
  @Transform(trimToNull)
  @IsString()
  @MaxLength(300)
  department?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  @IsOptional()
  @Transform(trimToNull)
  @IsString()
  @MaxLength(120)
  city?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  @IsOptional()
  @Transform(trimToNull)
  @IsString()
  @MaxLength(100)
  country?: string | null;

  @ApiPropertyOptional({
    type: [AuthorPlaceDto],
    description:
      'The other affiliations of an author who belongs to more than one institution (the fields above are the primary one). One entry per affiliation, never a second author entry.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5)
  @ValidateNested({ each: true })
  @Type(() => AuthorPlaceDto)
  otherAffiliations?: AuthorPlaceDto[];

  @ApiPropertyOptional({
    default: false,
    description: 'Gets every email update about the paper.',
  })
  @IsOptional()
  @IsBoolean()
  corresponding?: boolean;
}

class PaperDetailsDto {
  @ApiProperty({ example: 'Graph neural networks for protein folding' })
  @Transform(trim)
  @IsString()
  @IsNotEmpty({ message: "The title can't be empty." })
  @MaxLength(500)
  title: string;

  @ApiProperty({ example: 'We show that…' })
  @Transform(trim)
  @IsString()
  @IsNotEmpty({ message: "The abstract can't be empty." })
  @MaxLength(10_000)
  abstract: string;

  @ApiProperty({
    type: [String],
    example: ['GNN', 'proteins'],
    description: 'At least one keyword is needed.',
  })
  @Transform(cleanKeywords)
  @IsArray({ message: 'Add at least one keyword.' })
  @ArrayMinSize(1, { message: 'Add at least one keyword.' })
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(100, { each: true })
  keywords: string[];
}

export class AuthorListDto {
  @ApiProperty({
    type: [AuthorDto],
    description:
      'In order. At least one author, each email once, at least one corresponding author, and every corresponding author has an email.',
  })
  @IsArray()
  @ArrayMinSize(1, { message: 'A paper needs at least one author.' })
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => AuthorDto)
  authors: AuthorDto[];
}

export class CreateSubmissionDto extends PaperDetailsDto {
  @ApiProperty({ type: [AuthorDto] })
  @IsArray()
  @ArrayMinSize(1, { message: 'A paper needs at least one author.' })
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => AuthorDto)
  authors: AuthorDto[];

  @ApiPropertyOptional({ example: 'General Track' })
  @IsOptional()
  @Transform(trimToNull)
  @IsString()
  @MaxLength(200)
  track?: string | null;

  @ApiPropertyOptional({ example: 'Paper Presentation' })
  @IsOptional()
  @Transform(trimToNull)
  @IsString()
  @MaxLength(200)
  presentationType?: string | null;

  @ApiPropertyOptional({
    description: "Answers to the conference's own submission questions.",
    type: 'object',
    additionalProperties: true,
  })
  @IsOptional()
  @IsJsonObjectOfSize(50_000)
  responses?: Record<string, unknown>;

  @ApiPropertyOptional({
    default: false,
    description:
      'A chair submitting for an author (Chair › Submissions › Submit on behalf). The authors are emailed "Submitted on your behalf".',
  })
  @IsOptional()
  @IsBoolean()
  onBehalf?: boolean;
}

export class UpdateDetailsDto extends PaperDetailsDto {
  @ApiPropertyOptional({
    example: 'Machine Learning',
    description:
      'Moves the paper to another track. Left out (or empty), the track stays as it is.',
  })
  @IsOptional()
  @Transform(trimToNull)
  @IsString()
  @MaxLength(200)
  track?: string | null;
}

export class ConferencePapersQuery {
  @ApiPropertyOptional({
    description:
      'Only the paper with this number in the conference (the 12 of "ICX-12").',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  paperNo?: number;

  @ApiPropertyOptional({
    description:
      'Only the papers I am an author of (My Submissions). A chair then gets their own papers, not the whole conference; a reviewer does not get the papers given to them.',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    value === true || value === 'true' || value === '1'
      ? true
      : value === false || value === 'false' || value === '0'
        ? false
        : value,
  )
  @IsBoolean()
  mine?: boolean;
}

export class DuplicateQuery {
  @ApiProperty()
  @Transform(trim)
  @IsString()
  @MaxLength(500)
  title: string;
}

export class AuthorLookupQuery {
  @ApiProperty({ example: 'ben@example.org' })
  @Transform(trim)
  @IsEmail({}, { message: "That isn't a valid email address." })
  @MaxLength(254)
  email: string;
}

export class ResendOnBehalfDto {
  @ApiPropertyOptional({
    type: [String],
    description:
      'Only these authors (e.g. after correcting an address); all corresponding authors when left out.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsEmail({}, { each: true })
  emails?: string[];
}

export class ScreeningRecordDto {
  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description:
      "The chair's screening record of this version, as the screening tables keep it: { check, correction, ithenticate, report, outcome, paths }.",
  })
  @IsJsonObjectOfSize(100_000)
  record: Record<string, unknown>;
}

export const SCREENING_STAGES = [
  'correction',
  'revision',
  'reject',
  'clear',
] as const;
export const SCREENING_KINDS = ['main', 'reminder', 'last', 'final'] as const;

export class ScreeningNoticeDto {
  @ApiProperty({
    enum: SCREENING_STAGES,
    description:
      'correction = fix and upload again (Initial Check), revision = rewrite (Plagiarism Check), reject = not accepted at screening, clear = the paper passed the Plagiarism Check (the optional "Plagiarism check passed" email).',
  })
  @IsIn(SCREENING_STAGES)
  stage: (typeof SCREENING_STAGES)[number];

  @ApiPropertyOptional({ enum: SCREENING_KINDS, default: 'main' })
  @IsOptional()
  @IsIn(SCREENING_KINDS)
  kind?: (typeof SCREENING_KINDS)[number];

  @ApiPropertyOptional({
    default: false,
    description: 'Also email the co-authors who are not corresponding.',
  })
  @IsOptional()
  @IsBoolean()
  coAuthors?: boolean;

  @ApiPropertyOptional({
    type: [String],
    description:
      'Names of report files (as kept on the version) to leave out of this email. The files stay on the version and on the author’s paper page.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  @MaxLength(300, { each: true })
  skipFiles?: string[];

  @ApiPropertyOptional({
    default: false,
    description:
      'Plagiarism check passed email only: also send the plagiarism report(s) added to this version (off by default).',
  })
  @IsOptional()
  @IsBoolean()
  attachReport?: boolean;

  @ApiPropertyOptional({
    description:
      'An email with versions (Plagiarism Check revision: similarity / ai / both / other; Initial Check correction: several / editable / english / scope / layout / pages / other, or "x_<id>" of a reason the conference added): the version to send. Without it, the version the paper was last sent, else the one that fits. A version the email does not have answers 400.',
  })
  @IsOptional()
  @Matches(VERSION_CHOICE_FORMAT)
  version?: string;
}

export class ScreeningPreviewDto {
  @ApiProperty({ enum: SCREENING_STAGES })
  @IsIn(SCREENING_STAGES)
  stage: (typeof SCREENING_STAGES)[number];

  @ApiPropertyOptional({ enum: SCREENING_KINDS, default: 'main' })
  @IsOptional()
  @IsIn(SCREENING_KINDS)
  kind?: (typeof SCREENING_KINDS)[number];

  @ApiPropertyOptional({
    description:
      'The new-version due date the chair is choosing and has not saved yet (YYYY-MM-DD).',
  })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  deadline?: string;

  @ApiPropertyOptional({
    default: false,
    description:
      'Plagiarism check passed email only: also send the plagiarism report(s) added to this version (off by default).',
  })
  @IsOptional()
  @IsBoolean()
  attachReport?: boolean;

  @ApiPropertyOptional({
    description:
      'An email with versions (Plagiarism Check revision: similarity / ai / both / other; Initial Check correction: several / editable / english / scope / layout / pages / other, or "x_<id>" of a reason the conference added): the version to send. Without it, the version the paper was last sent, else the one that fits. A version the email does not have answers 400.',
  })
  @IsOptional()
  @Matches(VERSION_CHOICE_FORMAT)
  version?: string;
}

export class ScreeningVersionChoice {
  @ApiProperty({ enum: VERSION_CHOICES })
  id: string;
  @ApiProperty({ example: 'AI content too high' }) label: string;
  @ApiProperty() hint: string;
}

export class ScreeningReportFigures {
  @ApiProperty({
    nullable: true,
    type: Number,
    description: 'Similarity % read from the report; null when not read.',
  })
  similarity: number | null;
  @ApiProperty({
    nullable: true,
    type: Number,
    description: 'AI-paraphrased % read from the report; null when not read.',
  })
  ai: number | null;
  @ApiProperty() similarityLimit: number;
  @ApiProperty() aiLimit: number;
}

export class ScreeningPreviewResponse {
  @ApiProperty({ description: 'The subject as it would be sent.' })
  subject: string;

  @ApiProperty({
    description: 'The whole email (with the platform frame) as HTML.',
  })
  html: string;

  @ApiProperty({ description: 'The message as plain text.' })
  text: string;

  @ApiProperty({
    example: 'screeningRevision__ai',
    description:
      'The template whose words these are: the email, or the version of it that fits this paper (e.g. "screeningRevision__ai"). What "Change the wording" opens.',
  })
  templateKey: string;

  @ApiPropertyOptional({
    type: () => [ScreeningVersionChoice],
    description:
      'Plagiarism Check revision emails: the versions the chair can pick, which one is shown, which one the report suggests, and the report figures behind the suggestion.',
  })
  versions?: ScreeningVersionChoice[];
  @ApiPropertyOptional({ enum: VERSION_CHOICES })
  version?: string;
  @ApiPropertyOptional({ enum: VERSION_CHOICES })
  suggestedVersion?: string;
  @ApiPropertyOptional({
    description:
      'Why that version is suggested, in a line (Initial Check: which checks failed).',
  })
  suggestionNote?: string;
  @ApiPropertyOptional({
    type: [String],
    description:
      "Names of the files that go with this email (the author's latest paper, when the conference sends it with the email).",
  })
  attachments?: string[];
  @ApiPropertyOptional({
    description:
      'Whether the conference sends the author\'s paper with this email (its "Attach the paper" switch in Email Templates).',
  })
  attachPaper?: boolean;
  @ApiPropertyOptional({ type: () => ScreeningReportFigures })
  figures?: ScreeningReportFigures;

  @ApiProperty({
    description:
      'True when the conference turned this email off (nothing would be sent).',
  })
  off: boolean;
}

export class RecordDecisionDto {
  @ApiProperty({ description: "One of the conference's decision types." })
  @IsUUID()
  decisionTypeId: string;

  @ApiPropertyOptional({ nullable: true, type: String })
  @IsOptional()
  @Transform(trimToNull)
  @IsString()
  @MaxLength(5000)
  note?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: 'For a reject at screening (desk rejection): why.',
  })
  @IsOptional()
  @Transform(trimToNull)
  @IsString()
  @MaxLength(2000)
  deskRejectReason?: string | null;
}

export const PAYMENT_STATUSES = ['not_paid', 'paid', 'waived'] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];
export const ATTENDANCE_MODES = ['physical', 'virtual'] as const;
export type AttendanceMode = (typeof ATTENDANCE_MODES)[number];

/**
 * A registration fee as the chair records it. The details are filled in only when the fee is
 * paid (the amount then is required); send null otherwise.
 */
/** A tax on a payment: any name and its rate in percent. */
export class TaxDto {
  @ApiProperty({ example: 'GST', maxLength: MAX_TAX_NAME })
  @Transform(trim)
  @IsString()
  @IsNotEmpty({ message: 'Give each tax a name, e.g. GST or VAT.' })
  @MaxLength(MAX_TAX_NAME)
  name: string;

  @ApiProperty({
    example: 18,
    description: 'Percent, above 0 and up to 100 (3 decimals at most).',
  })
  @IsNumber(
    { allowNaN: false, allowInfinity: false },
    { message: 'A tax rate is a number with at most 3 decimals.' },
  )
  @MaxDecimals(3, {
    message: 'A tax rate is a number with at most 3 decimals.',
  })
  rate: number;
}

/** A tax as shown back: its amount worked out on the fee. */
export class TaxLineResponse {
  @ApiProperty({ example: 'GST' }) name: string;
  @ApiProperty({ example: 18 }) rate: number;
  @ApiProperty({
    example: 36,
    description: 'The tax on the fee, rounded to the cent.',
  })
  amount: number;
}

export class PaymentFieldsDto {
  @ApiProperty({ enum: PAYMENT_STATUSES })
  @IsIn(PAYMENT_STATUSES)
  payment: PaymentStatus;

  @ApiProperty({
    nullable: true,
    type: String,
    example: 'USD',
    description:
      "ISO 4217 code of the amount (Paid only); null: the conference's currency.",
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toUpperCase() || null : value,
  )
  @Matches(/^[A-Z]{3}$/, {
    message: 'Use the 3-letter currency code, e.g. INR or USD.',
  })
  currency?: string | null;

  @ApiProperty({
    nullable: true,
    type: Number,
    example: 250,
    description: 'The fee before tax, in the currency (2 decimals at most).',
  })
  @IsOptional()
  @IsNumber(
    { allowNaN: false, allowInfinity: false },
    { message: 'amount must be a number with at most 2 decimals' },
  )
  @MaxDecimals(2, {
    message: 'amount must be a number with at most 2 decimals',
  })
  amount: number | null;

  @ApiPropertyOptional({
    type: [TaxDto],
    description: `Taxes added on top of the amount (Paid only; at most ${MAX_TAXES}). Left out: none.`,
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_TAXES, { message: `Add at most ${MAX_TAXES} taxes.` })
  @ValidateNested({ each: true })
  @Type(() => TaxDto)
  taxes?: TaxDto[];

  @ApiProperty({ enum: PAYMENT_METHODS, nullable: true, type: String })
  @IsOptional()
  @IsIn(PAYMENT_METHODS)
  method: PaymentMethod | null;

  @ApiProperty({ nullable: true, type: String, example: '2026-11-20' })
  @IsOptional()
  @Transform(trimToNull)
  @IsISO8601({ strict: true }, { message: 'paidOn must be a date' })
  @MaxLength(10)
  paidOn: string | null;

  @ApiProperty({ nullable: true, type: String, maxLength: 200 })
  @IsOptional()
  @Transform(trimToNull)
  @IsString()
  @MaxLength(200)
  transactionRef: string | null;

  @ApiProperty({
    nullable: true,
    type: String,
    maxLength: 200,
    description: 'Who paid, as on the receipt.',
  })
  @IsOptional()
  @Transform(trimToNull)
  @IsString()
  @MaxLength(200)
  payerName: string | null;
}

/**
 * An accepted paper's attendance, as the chair records it. Every field is sent each time.
 * Payments are each author's own (the paper's `participants`).
 */
export class SaveRegistrationDto {
  @ApiProperty({
    enum: ATTENDANCE_MODES,
    nullable: true,
    type: String,
    description: 'null: not known yet.',
  })
  @IsOptional()
  @IsIn(ATTENDANCE_MODES)
  attendance: AttendanceMode | null;

  @ApiProperty({
    nullable: true,
    type: String,
    description: "The presenting author: one of the paper's author emails.",
  })
  @IsOptional()
  @Transform(trimToNull)
  @IsEmail()
  @MaxLength(320)
  presenterEmail: string | null;

  @ApiProperty({
    nullable: true,
    type: String,
    description: "The chair's own note. Chairs only.",
  })
  @IsOptional()
  @Transform(trimToNull)
  @IsString()
  @MaxLength(1000)
  note: string | null;
}

// Responses ---------------------------------------------------------------------------------

export class ReceiptResponse {
  @ApiProperty() fileName: string;
  @ApiProperty({ nullable: true, type: Number }) sizeBytes: number | null;
  @ApiProperty({ nullable: true, type: String }) uploadedAt: string | null;
}

/** A registration fee and how it was paid (shared by authors and participants). */
export class PaymentResponse {
  @ApiProperty({
    description: 'Registered for the conference, as the chair records it.',
  })
  registered: boolean;
  @ApiProperty({
    nullable: true,
    type: String,
    example: '2026-12-02',
    description: 'The day they registered (null while not registered).',
  })
  registeredOn: string | null;
  @ApiProperty({ enum: PAYMENT_STATUSES }) payment: PaymentStatus;
  @ApiProperty({
    nullable: true,
    type: Number,
    description: 'The fee before tax.',
  })
  amount: number | null;
  @ApiProperty({
    type: [TaxLineResponse],
    description: 'Taxes on the fee (empty: no tax).',
  })
  taxes: TaxLineResponse[];
  @ApiProperty({
    nullable: true,
    type: Number,
    description:
      'What was received: the fee plus its taxes (null without an amount).',
  })
  total: number | null;
  @ApiProperty({
    nullable: true,
    type: String,
    example: 'INR',
    description:
      "The amount's currency: the one recorded, else the conference's (null while neither is set).",
  })
  currency: string | null;
  @ApiProperty({ enum: PAYMENT_METHODS, nullable: true, type: String })
  method: PaymentMethod | null;
  @ApiProperty({ nullable: true, type: String }) paidOn: string | null;
  @ApiProperty({ nullable: true, type: String }) transactionRef: string | null;
  @ApiProperty({ nullable: true, type: String }) payerName: string | null;
  @ApiProperty({
    nullable: true,
    type: ReceiptResponse,
    description: 'A file the chair attached (proof of payment), if any.',
  })
  receipt: ReceiptResponse | null;
  @ApiProperty({
    nullable: true,
    type: Number,
    description:
      'The receipt number (1, 2, 3… per conference), given when the fee is first recorded as Paid. The receipt can be drawn while the fee is Paid.',
  })
  receiptNo: number | null;
  @ApiProperty({
    nullable: true,
    type: String,
    format: 'uuid',
    description: 'The signature printed on the receipt.',
  })
  signatureId: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'The last time the receipt was emailed.',
  })
  receiptSentAt: string | null;
}

/** The participation form, in short (see GET …/participation for the answers). */
export class ParticipationSummary {
  @ApiProperty({ enum: ATTENDANCE_MODES }) mode: AttendanceMode;
  @ApiProperty({ example: '2026-12-07' }) conferenceDate: string;
  @ApiProperty() submittedAt: string;
  @ApiProperty() updatedAt: string;
}

/** An author of the paper with their own registration and payment. */
export class PaperParticipantResponse extends PaymentResponse {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({
    nullable: true,
    type: String,
    format: 'uuid',
    description: 'The author line (null: no longer on the author list).',
  })
  authorId: string | null;
  @ApiProperty() name: string;
  @ApiProperty() email: string;
  @ApiProperty({ enum: ATTENDANCE_MODES, nullable: true, type: String })
  attendance: AttendanceMode | null;
  @ApiProperty({ nullable: true, type: String, description: 'Chairs only.' })
  note: string | null;
  @ApiProperty({
    nullable: true,
    type: ParticipationSummary,
    description: 'The participation form, once filled in.',
  })
  participation: ParticipationSummary | null;
  @ApiProperty() updatedAt: string;
}

/** How far the authors of a paper are with their own payments. */
export class PaperPaymentsSummary {
  @ApiProperty({ description: 'Authors on the paper.' }) authors: number;
  @ApiProperty({ description: 'Records with the fee Paid.' }) paid: number;
  @ApiProperty({ description: 'Records with the fee Waived.' }) waived: number;
  @ApiProperty({ description: 'Records marked Registered.' })
  registered: number;
}

/** An accepted paper's attendance (payments are each author's own: see `participants`). */
export class RegistrationResponse {
  @ApiProperty({ type: PaperPaymentsSummary })
  payments: PaperPaymentsSummary;
  @ApiProperty({ enum: ATTENDANCE_MODES, nullable: true, type: String })
  attendance: AttendanceMode | null;
  @ApiProperty({ nullable: true, type: String }) presenterEmail: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    description: "The presenter's name from the author list.",
  })
  presenterName: string | null;
  @ApiProperty({ nullable: true, type: String, description: 'Chairs only.' })
  note: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Last change (null: nothing recorded yet).',
  })
  updatedAt: string | null;
}

export class AuthorResponse {
  @ApiProperty() name: string;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Null while it is still to come ("Will add later").',
  })
  email: string | null;
  @ApiProperty({ nullable: true, type: String }) affiliation: string | null;
  @ApiProperty({ nullable: true, type: String }) department: string | null;
  @ApiProperty({ nullable: true, type: String }) city: string | null;
  @ApiProperty({ nullable: true, type: String }) country: string | null;
  @ApiProperty({
    type: [AuthorPlaceDto],
    description: 'Further affiliations (the fields above are the primary one).',
  })
  otherAffiliations: AuthorPlaceDto[];
  @ApiProperty() corresponding: boolean;
  @ApiProperty({
    description: 'Has a Smartconferu account linked (has claimed the paper).',
  })
  hasAccount: boolean;
}

export class PaperFileResponse {
  @ApiProperty() id: string;
  @ApiProperty() kind: string;
  @ApiProperty() version: number;
  @ApiProperty() fileName: string;
  @ApiProperty({ nullable: true, type: Number }) sizeBytes: number | null;
  @ApiProperty() uploadedAt: string;
  @ApiProperty({
    description:
      "The file was added by a chair of the conference on the authors' behalf (e.g. the revised paper after a Revision), not by an author. Chairs and authors only.",
  })
  addedByChair: boolean;
  @ApiProperty({
    nullable: true,
    type: 'object',
    additionalProperties: true,
    description: 'The automatic check of the file (chairs only).',
  })
  autoCheck: Record<string, unknown> | null;
}

export class FixRequestResponse {
  @ApiProperty() issue: string;
  @ApiProperty({ example: '2027-02-10' }) fixBy: string;
  @ApiProperty({ format: 'date-time' }) at: string;
}

export const SUBMISSION_VIEWS = ['chair', 'author', 'reviewer'] as const;
export type SubmissionView = (typeof SUBMISSION_VIEWS)[number];

export class SubmissionResponse {
  @ApiProperty() id: string;
  @ApiProperty({ description: 'e.g. ICX-12', example: 'ICX-12' })
  paperId: string;
  @ApiProperty() paperNo: number;
  @ApiProperty() conferenceId: string;
  @ApiProperty() conferenceSlug: string;
  @ApiProperty() conferenceAcronym: string;
  @ApiProperty({
    enum: SUBMISSION_VIEWS,
    description:
      'Whose view this is: a chair sees everything, an author what they were told, a reviewer the paper (authors hidden under double-blind review).',
  })
  view: SubmissionView;
  @ApiProperty() title: string;
  @ApiProperty() abstract: string;
  @ApiProperty({ type: [String] }) keywords: string[];
  @ApiProperty({ nullable: true, type: String }) track: string | null;
  @ApiProperty({ nullable: true, type: String }) presentationType:
    string | null;
  @ApiProperty({ type: 'object', additionalProperties: true })
  responses: Record<string, unknown>;
  @ApiProperty({
    type: [AuthorResponse],
    nullable: true,
    description: 'null when hidden (double-blind review).',
  })
  authors: AuthorResponse[] | null;
  @ApiProperty({ enum: ['draft', 'submitted', 'withdrawn'] }) status: string;
  @ApiProperty({
    description:
      'The stage or decision. Authors see only what they were told: an unsent decision reads as no_decision.',
  })
  outcome: string;
  @ApiProperty({ nullable: true, type: String }) decisionTypeId: string | null;
  @ApiProperty({ nullable: true, type: String }) decisionNote: string | null;
  @ApiProperty({ nullable: true, type: String, description: 'Chairs only.' })
  notifiedOutcome: string | null;
  @ApiProperty({ nullable: true, type: String }) notifiedAt: string | null;
  @ApiProperty({
    nullable: true,
    type: 'object',
    additionalProperties: true,
    description:
      'Screening records per version (chairs and authors), with each version’s automatic check.',
  })
  screening: Record<string, unknown> | null;
  @ApiProperty({ type: [PaperFileResponse] }) files: PaperFileResponse[];
  @ApiProperty({
    nullable: true,
    type: FixRequestResponse,
    description: 'An open "Ask author to fix" (chairs and authors).',
  })
  fixRequest: FixRequestResponse | null;
  @ApiProperty({
    nullable: true,
    type: RegistrationResponse,
    description:
      'Payment and attendance of an accepted paper: chairs once it is accepted, authors once they were told it is. null otherwise.',
  })
  registration: RegistrationResponse | null;
  @ApiProperty({
    type: [PaperParticipantResponse],
    description:
      'Each author’s own registration and payment on this paper: chairs see them all while it is accepted, an author only their own (once told it is accepted).',
  })
  participants: PaperParticipantResponse[];
  @ApiProperty({ nullable: true, type: String }) withdrawnAt: string | null;
  @ApiProperty({ nullable: true, enum: ['author', 'chair'], type: String })
  withdrawnBy: string | null;
  @ApiProperty() submittedAt: string;
  @ApiProperty() updatedAt: string;
  @ApiProperty({
    description:
      'The signed-in account submitted it as an author (a chair who submitted it on behalf of an author did not).',
  })
  mySubmission: boolean;
  @ApiProperty({
    description:
      "One of the signed-in account's papers as an author: listed among its authors, or mySubmission. What My Submissions lists.",
  })
  myPaper: boolean;
  @ApiProperty({
    description:
      'The signed-in account gets the email updates as an author (mySubmission, or a corresponding author).',
  })
  myCorresponding: boolean;
  @ApiProperty({
    description: 'What the signed-in account may do now.',
    example: {
      editDetails: true,
      editAuthors: true,
      withdraw: true,
      restore: false,
      decide: false,
    },
  })
  can: {
    editDetails: boolean;
    editAuthors: boolean;
    withdraw: boolean;
    restore: boolean;
    uploadFile: boolean;
    decide: boolean;
  };
}

export class DuplicateResponse {
  @ApiProperty({
    description: 'A paper with this title is already in the conference.',
  })
  found: boolean;
  @ApiProperty({ description: 'The signed-in account is one of its authors.' })
  mine: boolean;
}

export class AuthorLookupAffiliation {
  @ApiProperty() institution: string;
  @ApiProperty() department: string;
  @ApiProperty() city: string;
  @ApiProperty() country: string;
  @ApiProperty({ description: "The account's primary affiliation." })
  primary: boolean;
}

export class AuthorLookupResponse {
  @ApiProperty({
    description: 'The address belongs to a Smartconferu account.',
  })
  found: boolean;
  @ApiProperty({ nullable: true, type: String }) name: string | null;
  @ApiProperty({
    type: [AuthorLookupAffiliation],
    description:
      'The current affiliations on that account, primary first (empty when not found). More than one: the person submitting chooses.',
  })
  affiliations: AuthorLookupAffiliation[];
}

export class EmailsQueuedResponse {
  @ApiProperty() queued: number;
  @ApiProperty({
    description: 'Turned off by the conference, or duplicate addresses.',
  })
  skipped: number;
}

export class FixRequestDto {
  @ApiProperty({
    description: 'What the authors have to fix.',
    maxLength: 2000,
  })
  @Transform(trim)
  @IsString()
  @IsNotEmpty({ message: 'Say what needs fixing.' })
  @MaxLength(2000)
  issue: string;

  @ApiProperty({
    example: '2027-02-10',
    description: 'By when (YYYY-MM-DD, not in the past).',
  })
  @IsDateString({ strict: true }, { message: 'Choose a date.' })
  fixBy: string;
}

export class PaperEmailDto {
  @ApiProperty({
    type: [String],
    description: 'Email addresses of authors of this paper (at most 50).',
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @IsEmail({}, { each: true })
  to: string[];

  @ApiProperty({ maxLength: 300, description: 'May use {{first_name}}...' })
  @Transform(trim)
  @IsString()
  @IsNotEmpty({ message: 'The email needs a subject.' })
  @MaxLength(300)
  subject: string;

  @ApiProperty({ maxLength: 50000, description: 'HTML, with placeholders.' })
  @IsString()
  @IsNotEmpty({ message: 'The email needs a message.' })
  @MaxLength(50000)
  body: string;
}

export class PaperEmailQueuedResponse {
  @ApiProperty() queued: number;
  @ApiProperty() skipped: number;
}

export class PaperIdsDto {
  @ApiProperty({
    type: [String],
    description: 'Papers of this conference (at most 500).',
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @IsUUID('all', { each: true })
  ids: string[];
}

export class ChangeTrackDto extends PaperIdsDto {
  @ApiProperty({ example: 'AI Track' })
  @Transform(trim)
  @IsString()
  @IsNotEmpty({ message: 'Choose a track.' })
  @MaxLength(200)
  track: string;
}

export class CountResponse {
  @ApiProperty({ description: 'How many papers were changed or removed.' })
  count: number;
}
