import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  Matches,
  Max,
  Min,
  IsISO8601,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';
import {
  ATTENDANCE_MODES,
  ParticipationSummary,
  PaymentFieldsDto,
  PaymentResponse,
  type AttendanceMode,
} from '../../submissions/dto/submission.dto.js';
import {
  PARTICIPANT_CATEGORIES,
  type ParticipantCategory,
} from '../../submissions/payment.js';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;
const trimToNull = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() || null : value;

/** The most rows one import takes. */
export const MAX_IMPORT_ROWS = 2000;

/** A participant as the chair enters them. Every field is sent each time. */
export class SaveParticipantDto extends PaymentFieldsDto {
  @ApiProperty({
    enum: PARTICIPANT_CATEGORIES,
    description:
      'author: an author (main or co-author) of an accepted paper (needs submissionId; each author has their own record); standard: a delegate without a paper; student: a full-time student.',
  })
  @IsIn(PARTICIPANT_CATEGORIES)
  category: ParticipantCategory;

  @ApiProperty({
    nullable: true,
    type: String,
    format: 'uuid',
    description:
      'The accepted paper of an author; null for the other categories.',
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsUUID()
  submissionId: string | null;

  @ApiProperty({
    description: 'Registered for the conference (the chair records it).',
  })
  @IsBoolean()
  registered: boolean;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    example: '2026-12-02',
    description:
      'The day they registered (only when registered). Left out or null: kept as recorded, or today when Registered is first turned on.',
  })
  @IsOptional()
  @Transform(trimToNull)
  @IsISO8601({ strict: true }, { message: 'registeredOn must be a date' })
  @MaxLength(10)
  registeredOn?: string | null;

  @ApiProperty({
    nullable: true,
    type: String,
    format: 'uuid',
    description:
      "The signature printed on the receipt, from the conference's signature library (Paid only); null: the library's default.",
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsUUID()
  signatureId: string | null;

  @ApiProperty({ maxLength: 200 })
  @Transform(trim)
  @IsString()
  @MinLength(1, { message: 'Enter the participant’s name.' })
  @MaxLength(200)
  name: string;

  @ApiProperty({ maxLength: 320 })
  @Transform(trim)
  @IsEmail({}, { message: 'Enter a valid email address.' })
  @MaxLength(320)
  email: string;

  @ApiProperty({ nullable: true, type: String, maxLength: 300 })
  @IsOptional()
  @Transform(trimToNull)
  @IsString()
  @MaxLength(300)
  affiliation: string | null;

  @ApiProperty({ nullable: true, type: String, maxLength: 100 })
  @IsOptional()
  @Transform(trimToNull)
  @IsString()
  @MaxLength(100)
  country: string | null;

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
    maxLength: 1000,
    description: "The chair's own note; never shown to the participant.",
  })
  @IsOptional()
  @Transform(trimToNull)
  @IsString()
  @MaxLength(1000)
  note: string | null;
}

export const IMPORT_KINDS = ['papers', 'participants'] as const;
export type ImportKind = (typeof IMPORT_KINDS)[number];

export class RegistrationImportDto {
  @ApiProperty({
    enum: IMPORT_KINDS,
    description:
      'papers: authors of accepted papers (paper ID and the author’s email; the category is Author when the sheet has none). participants: authors and participants without a paper, matched by email (and paper ID for authors).',
  })
  @IsIn(IMPORT_KINDS)
  kind: ImportKind;

  @ApiProperty({
    description: `The sheet's rows (at most ${MAX_IMPORT_ROWS}), as cell text keyed by column: paperId, registered, registeredOn, payment, amount, currency, taxes ("GST 18%; VAT 5%"), method, paidOn, transactionRef, payerName, note; participants also category, name, email, affiliation, country, attendance. A sheet without a taxes column keeps the taxes recorded. "row" is the row number shown back in the preview.`,
    type: 'array',
    items: { type: 'object', additionalProperties: true },
  })
  @IsArray()
  @ArrayMaxSize(MAX_IMPORT_ROWS, {
    message: `An import takes at most ${MAX_IMPORT_ROWS} rows: split the sheet.`,
  })
  @IsObject({ each: true })
  rows: Record<string, unknown>[];

  @ApiProperty({
    description:
      'false: only check the rows (the preview). true: save them, all or none: nothing is saved while any row has an error.',
  })
  @IsBoolean()
  apply: boolean;
}

// Responses ----------------------------------------------------------------------------------

export class ParticipantResponse extends PaymentResponse {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ enum: PARTICIPANT_CATEGORIES }) category: ParticipantCategory;
  @ApiProperty({ nullable: true, type: String, format: 'uuid' })
  submissionId: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    format: 'uuid',
    description:
      "An author's line on the paper (null: not on the author list, or not an author).",
  })
  authorId: string | null;
  @ApiProperty({ nullable: true, type: String, example: 'ICX-12' })
  paperId: string | null;
  @ApiProperty({ nullable: true, type: String }) paperTitle: string | null;
  @ApiProperty({
    nullable: true,
    enum: ['accepted', 'not_accepted', 'withdrawn'],
    type: String,
    description: "Where the author's paper stands now (null: no paper).",
  })
  paperStatus: 'accepted' | 'not_accepted' | 'withdrawn' | null;
  @ApiProperty({
    nullable: true,
    type: Boolean,
    description:
      'An author whose email is on the paper’s author list (false: check it). null: no paper.',
  })
  onAuthorList: boolean | null;
  @ApiProperty() name: string;
  @ApiProperty() email: string;
  @ApiProperty({ nullable: true, type: String }) affiliation: string | null;
  @ApiProperty({ nullable: true, type: String }) country: string | null;
  @ApiProperty({ enum: ATTENDANCE_MODES, nullable: true, type: String })
  attendance: AttendanceMode | null;
  @ApiProperty({ nullable: true, type: String }) note: string | null;
  @ApiProperty({
    nullable: true,
    type: ParticipationSummary,
    description: "An author's participation form, once filled in.",
  })
  participation: ParticipationSummary | null;
  @ApiProperty() createdAt: string;
  @ApiProperty() updatedAt: string;
}

export class ImportChange {
  @ApiProperty({ example: 'amount' }) field: string;
  @ApiProperty({ nullable: true, type: String }) from: string | null;
  @ApiProperty({ nullable: true, type: String }) to: string | null;
}

export class ImportRowResult {
  @ApiProperty({ description: 'The row number in the sheet.' }) row: number;
  @ApiProperty({ enum: ['new', 'update', 'unchanged', 'error'] })
  status: 'new' | 'update' | 'unchanged' | 'error';
  @ApiProperty({
    description: 'What the row is about: "ICX-12", or the email.',
  })
  key: string;
  @ApiProperty({ description: 'The paper title or the participant’s name.' })
  label: string;
  @ApiProperty({ type: [ImportChange] }) changes: ImportChange[];
  @ApiProperty({ type: [String] }) errors: string[];
  @ApiProperty({
    type: [String],
    description: 'Saved anyway, but worth a look.',
  })
  warnings: string[];
}

export class ImportCounts {
  @ApiProperty() new: number;
  @ApiProperty() update: number;
  @ApiProperty() unchanged: number;
  @ApiProperty() error: number;
}

export class RegistrationImportResponse {
  @ApiProperty({ enum: IMPORT_KINDS }) kind: ImportKind;
  @ApiProperty({
    description:
      'The rows were saved. false for a preview, and when any row has an error (then nothing was saved).',
  })
  applied: boolean;
  @ApiProperty({ type: ImportCounts }) counts: ImportCounts;
  @ApiProperty({ type: [ImportRowResult] }) rows: ImportRowResult[];
}

// Registration page: accepted papers with their authors, paged ------------------------------------

export const REGISTRATION_PAYMENT_FILTERS = [
  'all',
  'paid',
  'not_paid',
  'waived',
  'unregistered',
] as const;
export const REGISTRATION_ATTENDS_FILTERS = [
  'all',
  'physical',
  'virtual',
  'unknown',
] as const;

export class RegistrationRowsQuery {
  @ApiPropertyOptional({ description: 'Paper id, title, author name or email' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(200)
  q?: string;

  @ApiPropertyOptional({ enum: REGISTRATION_PAYMENT_FILTERS })
  @IsOptional()
  @IsIn(REGISTRATION_PAYMENT_FILTERS)
  payment?: (typeof REGISTRATION_PAYMENT_FILTERS)[number];

  @ApiPropertyOptional({ enum: REGISTRATION_ATTENDS_FILTERS })
  @IsOptional()
  @IsIn(REGISTRATION_ATTENDS_FILTERS)
  attends?: (typeof REGISTRATION_ATTENDS_FILTERS)[number];

  @ApiPropertyOptional({ description: 'Registered on or after (YYYY-MM-DD)' })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  from?: string;

  @ApiPropertyOptional({ description: 'Registered on or before (YYYY-MM-DD)' })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  to?: string;

  @ApiPropertyOptional({ description: 'Papers per page (default 25)' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({ description: 'Papers to skip (default 0)' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

export class RegistrationAuthorResponse {
  @ApiProperty() position: number;
  @ApiProperty() name: string;
  @ApiProperty() email: string;
  @ApiProperty() affiliation: string;
  @ApiProperty() country: string;
  @ApiProperty() corresponding: boolean;
  @ApiProperty({ type: ParticipantResponse, nullable: true })
  record: ParticipantResponse | null;
  @ApiProperty({
    description: 'Whether the search and filters keep this author',
  })
  match: boolean;
}

export class RegistrationPaperResponse {
  @ApiProperty({ format: 'uuid' }) submissionId: string;
  @ApiProperty() paperId: string;
  @ApiProperty() paperTitle: string;
  @ApiProperty({ type: [RegistrationAuthorResponse] })
  authors: RegistrationAuthorResponse[];
}

export class RegistrationFacets {
  @ApiProperty({ description: 'Authors of every accepted paper' })
  authors: number;
  @ApiProperty() registered: number;
  @ApiProperty() paid: number;
  @ApiProperty() waived: number;
  @ApiProperty({ description: 'Participation forms received' }) forms: number;
  @ApiProperty({ description: 'Authors whose fee is Paid or Waived' })
  settled: number;
  @ApiProperty({ description: 'Authors the search and filters keep' })
  matching: number;
  @ApiProperty({ description: 'Paid fees with tax, by currency' })
  received: { currency: string; total: number }[];
  @ApiProperty({
    description: 'The taxes already used on the fees of this conference',
  })
  taxes: { name: string; rate: number }[];
}

export class RegistrationRowsResponse {
  @ApiProperty({ type: [RegistrationPaperResponse] })
  papers: RegistrationPaperResponse[];
  @ApiProperty({ description: 'Papers with an author the filters keep' })
  total: number;
  @ApiProperty({ type: RegistrationFacets }) facets: RegistrationFacets;
}
