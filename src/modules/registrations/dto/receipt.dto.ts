import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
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
  TaxLineResponse,
  type AttendanceMode,
} from '../../submissions/dto/submission.dto.js';
import {
  PAYMENT_METHODS,
  type PaymentMethod,
} from '../../submissions/payment.js';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;
const trimToNull = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() || null : value;

/** The most receipts one send takes. */
export const MAX_RECEIPTS_PER_SEND = 500;

// Registration settings ----------------------------------------------------------------------

export class SaveRegistrationSettingsDto {
  @ApiProperty({
    nullable: true,
    type: String,
    maxLength: 200,
    description: 'The organiser printed on receipts; null: no organiser.',
  })
  @IsOptional()
  @Transform(trimToNull)
  @IsString()
  @MaxLength(200)
  organiserName: string | null;

  @ApiProperty({
    nullable: true,
    type: String,
    format: 'uuid',
    description:
      "The organiser's logo, a picture of the conference's library (certificate pictures); null: none.",
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsUUID()
  organiserLogoId: string | null;

  @ApiProperty({
    description:
      'Paid and waived authors may fill in the participation form on their paper page.',
  })
  @IsBoolean()
  participationFormOpen: boolean;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    maxLength: 60,
    description:
      "The organiser's tax registration number (GSTIN, VAT no.…), printed only on receipts that include tax. Left out: kept as it is; null: none.",
  })
  @IsOptional()
  @Transform(trimToNull)
  @IsString()
  @MaxLength(60)
  taxRegistrationNo?: string | null;
}

export class RegistrationSettingsResponse {
  @ApiProperty({ nullable: true, type: String }) organiserName: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'uuid' })
  organiserLogoId: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    format: 'uuid',
    description:
      'The receipt design in use (Registration Settings › Receipt designs); null: none made yet.',
  })
  activeDesignId: string | null;
  @ApiProperty() participationFormOpen: boolean;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Printed only on receipts that include tax.',
  })
  taxRegistrationNo: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Last change (null: never saved, the defaults apply).',
  })
  updatedAt: string | null;
}

// Receipts -------------------------------------------------------------------------------------

export class ReceiptConference {
  @ApiProperty() title: string;
  @ApiProperty() acronym: string;
  @ApiProperty({ nullable: true, type: String }) startDate: string | null;
  @ApiProperty({ nullable: true, type: String }) endDate: string | null;
  @ApiProperty({ nullable: true, type: String }) venue: string | null;
  @ApiProperty({ nullable: true, type: String }) city: string | null;
  @ApiProperty({ nullable: true, type: String }) country: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Read the picture with GET /files/public?path=.',
  })
  logoPath: string | null;
}

export class ReceiptOrganiser {
  @ApiProperty({ nullable: true, type: String }) name: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    format: 'uuid',
    description: 'Read the picture with GET /certificates/asset-image/{id}.',
  })
  logoId: string | null;
}

export class ReceiptSignature {
  @ApiProperty({ format: 'uuid' })
  id: string;
  @ApiProperty() name: string;
  @ApiProperty() designation: string;
  @ApiProperty({
    description:
      'The picture, by a signed link that expires within the hour (ask for the receipt again for a fresh one).',
  })
  imageUrl: string;
}

/** The receipt design in use, as the receipt needs it. */
export class ReceiptDesignRef {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty() name: string;
  @ApiProperty() templateKey: string;
  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description: "The design studio's document.",
  })
  design: Record<string, unknown>;
}

/** Everything a receipt shows; the web app draws it with the conference's design in use. */
export class ReceiptDataResponse {
  @ApiProperty({ format: 'uuid' }) participantId: string;
  @ApiProperty({
    nullable: true,
    type: ReceiptDesignRef,
    description:
      "The conference's design in use; null: none made yet (the web app draws its Classic template).",
  })
  design: ReceiptDesignRef | null;
  @ApiProperty({
    nullable: true,
    type: String,
    example: 'Author',
    description: 'Author, Standard or Student.',
  })
  category: string;
  @ApiProperty({ nullable: true, type: String, enum: ['physical', 'virtual'] })
  attendance: 'physical' | 'virtual' | null;
  @ApiProperty({ example: 1597 }) receiptNo: number;
  @ApiProperty({
    example: '1597',
    description: 'The number as printed: at least 4 digits (7 → "0007").',
  })
  receiptNumber: string;
  @ApiProperty({
    example: '2026-11-18',
    description: 'The payment date (the day it was recorded when none).',
  })
  date: string;
  @ApiProperty({
    example: 306.8,
    description: 'What was received: the fee plus its taxes.',
  })
  amount: number;
  @ApiProperty({ example: 260, description: 'The fee before tax.' })
  fee: number;
  @ApiProperty({
    type: [TaxLineResponse],
    description:
      'Each tax on the fee; empty: no tax (the receipt shows no tax section).',
  })
  taxes: TaxLineResponse[];
  @ApiProperty({
    example: 46.8,
    description: 'All the taxes together (0: none).',
  })
  taxTotal: number;
  @ApiProperty({
    nullable: true,
    type: String,
    description:
      "The organiser's tax registration number, only when the receipt includes tax.",
  })
  taxRegistrationNo: string | null;
  @ApiProperty({ example: 'USD' }) currency: string;
  @ApiProperty({
    example: 'Three Hundred And Six And Eighty Cents',
    description: 'The amount received in words.',
  })
  amountInWords: string;
  @ApiProperty({ enum: PAYMENT_METHODS, nullable: true, type: String })
  method: PaymentMethod | null;
  @ApiProperty({ example: 'Online Payment', nullable: true, type: String })
  methodLabel: string | null;
  @ApiProperty({ nullable: true, type: String, example: '20262786' })
  reference: string | null;
  @ApiProperty({
    description:
      'The name printed (M/S): the participation form’s receipt name, else the payer, else the person.',
  })
  name: string;
  @ApiProperty({ nullable: true, type: String, example: 'APME-12' })
  paperId: string | null;
  @ApiProperty({ nullable: true, type: Number, example: 12 })
  paperNo: number | null;
  @ApiProperty({
    enum: ['numeric', 'prefixed'],
    description:
      'How the conference writes its paper ids (Conference Settings › Submissions): #12 or APME-12.',
  })
  paperIdFormat: 'numeric' | 'prefixed';
  @ApiProperty({ nullable: true, type: String }) paperTitle: string | null;
  @ApiProperty({ type: ReceiptConference }) conference: ReceiptConference;
  @ApiProperty({ nullable: true, type: ReceiptOrganiser })
  organiser: ReceiptOrganiser | null;
  @ApiProperty({
    nullable: true,
    type: ReceiptSignature,
    description: 'The signature chosen for it, else the library’s default.',
  })
  signature: ReceiptSignature | null;
}

export class SendReceiptsDto {
  @ApiProperty({ type: [String], format: 'uuid' })
  @IsArray()
  @ArrayMinSize(1, { message: 'Choose at least one receipt to send.' })
  @ArrayMaxSize(MAX_RECEIPTS_PER_SEND, {
    message: `Send at most ${MAX_RECEIPTS_PER_SEND} receipts at once.`,
  })
  @IsUUID('all', { each: true })
  participantIds: string[];
}

export class ReceiptNotSent {
  @ApiProperty({ format: 'uuid' }) participantId: string;
  @ApiProperty() name: string;
  @ApiProperty({ example: 'The fee is not recorded as Paid.' })
  reason: string;
}

export class SendReceiptsResponse {
  @ApiProperty({ description: 'Receipts emailed.' }) sent: number;
  @ApiProperty({ type: [ReceiptNotSent] }) notSent: ReceiptNotSent[];
}

// Participation form ---------------------------------------------------------------------------

/**
 * The participation form, as the author sends it (multipart, with `photo`; the photo may be left
 * out when one was sent before). Travelling from is for Physical only.
 */
export class SaveParticipationDto {
  @ApiProperty({
    enum: ATTENDANCE_MODES,
    description: 'physical, or virtual (Digital).',
  })
  @IsIn(ATTENDANCE_MODES, { message: 'Choose Physical or Digital.' })
  mode: AttendanceMode;

  @ApiProperty({ example: '2026-12-07' })
  @Transform(trim)
  @IsISO8601({ strict: true }, { message: 'Choose the conference date.' })
  @MaxLength(10)
  conferenceDate: string;

  @ApiProperty({ maxLength: 200 })
  @Transform(trim)
  @IsString()
  @MinLength(1, { message: 'Enter your full name.' })
  @MaxLength(200)
  fullName: string;

  @ApiProperty({ maxLength: 320 })
  @Transform(trim)
  @IsEmail({}, { message: 'Enter a valid email address.' })
  @MaxLength(320)
  email: string;

  @ApiProperty({ maxLength: 300 })
  @Transform(trim)
  @IsString()
  @MinLength(1, { message: 'Enter your organization.' })
  @MaxLength(300)
  organization: string;

  @ApiProperty({ maxLength: 200 })
  @Transform(trim)
  @IsString()
  @MinLength(1, { message: 'Enter your designation.' })
  @MaxLength(200)
  designation: string;

  @ApiProperty({ maxLength: 100 })
  @Transform(trim)
  @IsString()
  @MinLength(1, { message: 'Choose your country.' })
  @MaxLength(100)
  country: string;

  @ApiProperty({ maxLength: 40, example: '+91 98765 43210' })
  @Transform(trim)
  @IsString()
  @MinLength(6, { message: 'Enter your contact number with the country code.' })
  @MaxLength(40)
  contactNumber: string;

  @ApiProperty({ maxLength: 200, description: 'Printed on the receipt.' })
  @Transform(trim)
  @IsString()
  @MinLength(1, { message: 'Enter the name to print on the receipt.' })
  @MaxLength(200)
  receiptName: string;

  @ApiProperty({
    nullable: true,
    type: String,
    maxLength: 200,
    description: 'City, country (Physical only).',
  })
  @IsOptional()
  @Transform(trimToNull)
  @IsString()
  @MaxLength(200)
  travellingFrom: string | null;
}

export class ParticipationAnswers {
  @ApiProperty({ enum: ATTENDANCE_MODES }) mode: AttendanceMode;
  @ApiProperty() conferenceDate: string;
  @ApiProperty() fullName: string;
  @ApiProperty() email: string;
  @ApiProperty() organization: string;
  @ApiProperty() designation: string;
  @ApiProperty() country: string;
  @ApiProperty() contactNumber: string;
  @ApiProperty() receiptName: string;
  @ApiProperty({ nullable: true, type: String }) travellingFrom: string | null;
  @ApiProperty() photoName: string;
  @ApiProperty() photoSize: number;
  @ApiProperty() submittedAt: string;
  @ApiProperty() updatedAt: string;
}

export class ParticipationPrefill {
  @ApiProperty() fullName: string;
  @ApiProperty() email: string;
  @ApiProperty({ nullable: true, type: String }) organization: string | null;
  @ApiProperty({ nullable: true, type: String }) country: string | null;
  @ApiProperty({ nullable: true, type: String }) receiptName: string | null;
}

/** The author's participation form on their paper page. */
export class ParticipationResponse {
  @ApiProperty({ description: 'The chair opened the form.' }) open: boolean;
  @ApiProperty({
    description:
      'The author may fill it in: the form is open and their own fee is Paid or Waived.',
  })
  canFill: boolean;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Why the author can’t fill it in (null when they can).',
  })
  reason: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'uuid' })
  participantId: string | null;
  @ApiProperty({ example: 'APME-12' }) paperId: string;
  @ApiProperty() paperTitle: string;
  @ApiProperty({
    nullable: true,
    type: Number,
    example: 2026,
    description: 'Set by the organisers (the year the conference starts).',
  })
  conferenceYear: number | null;
  @ApiProperty({ nullable: true, type: String }) startDate: string | null;
  @ApiProperty({ nullable: true, type: String }) endDate: string | null;
  @ApiProperty({ type: ParticipationPrefill }) prefill: ParticipationPrefill;
  @ApiProperty({
    nullable: true,
    type: ParticipationAnswers,
    description: 'The form as sent (null: not filled in yet).',
  })
  form: ParticipationAnswers | null;
}

// Receipt signatures -------------------------------------------------------------------------

/** A new receipt signature (multipart, with the picture as `file`). */
export class CreateReceiptSignatureDto {
  @ApiProperty({ maxLength: 200, example: 'Dr. R. Sharma' })
  @Transform(trim)
  @IsString()
  @MinLength(1, { message: 'Enter the signatory’s name.' })
  @MaxLength(200)
  name: string;

  @ApiProperty({
    required: false,
    maxLength: 200,
    example: 'Conference Secretary',
  })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(200)
  designation?: string;
}

export class ReceiptSignatureResponse {
  @ApiProperty({ format: 'uuid' })
  id: string;
  @ApiProperty() name: string;
  @ApiProperty() designation: string;
  @ApiProperty({
    description:
      'Printed on receipts whose payment has no signature chosen (the first one added).',
  })
  isDefault: boolean;
  @ApiProperty() createdAt: string;
  @ApiProperty({
    description:
      'The picture, by a signed link that expires within the hour (ask for the list again for a fresh one).',
  })
  imageUrl: string;
}

// Receipt designs ----------------------------------------------------------------------------

/** The most a design document may weigh (pictures are references, never inside it). */
export const MAX_RECEIPT_DESIGN_BYTES = 2 * 1024 * 1024;

export class CreateReceiptDesignDto {
  @ApiProperty({ maxLength: 120, example: 'Default' })
  @Transform(trim)
  @IsString()
  @MinLength(1, { message: 'Name the design.' })
  @MaxLength(120)
  name: string;

  @ApiProperty({
    maxLength: 60,
    example: 'classic',
    description: 'The built-in template it starts from.',
  })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  templateKey: string;

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description: "The design studio's document.",
  })
  @IsObject()
  design: Record<string, unknown>;

  @ApiProperty({ required: false, description: 'Make it the design in use.' })
  @IsOptional()
  @IsBoolean()
  use?: boolean;
}

export class UpdateReceiptDesignDto {
  @ApiProperty({ required: false, maxLength: 120 })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(1, { message: 'Name the design.' })
  @MaxLength(120)
  name?: string;

  @ApiProperty({ required: false, maxLength: 60 })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  templateKey?: string;

  @ApiProperty({
    required: false,
    type: Object,
    description: "The design studio's document.",
  })
  @IsOptional()
  @IsObject()
  design?: Record<string, unknown>;
}

export class ReceiptDesignResponse extends ReceiptDesignRef {
  @ApiProperty({
    description: 'The design every receipt of the conference uses.',
  })
  inUse: boolean;
  @ApiProperty({ nullable: true, type: String }) updatedByName: string | null;
  @ApiProperty() createdAt: string;
  @ApiProperty() updatedAt: string;
}
