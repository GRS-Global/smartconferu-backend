import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUrl,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';
import {
  conferenceStatus,
  reviewMode,
} from '../../../core/database/schema/index.js';
import { DAY, DAY_MESSAGE } from '../../../core/http/date-range.js';
import { QueueCounts } from '../../../core/http/queue-page.js';
import { IsJsonObjectOfSize } from '../../../core/validation/validators.js';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;
/** Blank optional text is stored as null. */
const trimToNull = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() || null : value;

/** A link a chair enters: http(s) with a real host. */
const LINK = {
  protocols: ['http', 'https'],
  require_protocol: true,
  require_tld: true,
};

export const CONFERENCE_MODES = ['in_person', 'virtual', 'hybrid'] as const;
export type ConferenceMode = (typeof CONFERENCE_MODES)[number];
export type ConferenceStatus = (typeof conferenceStatus.enumValues)[number];
export type ReviewMode = (typeof reviewMode.enumValues)[number];

/** Free-form extra details (topics, organizer, timezone…), shown on the conference pages. */
export const CONFERENCE_DETAILS_MAX_BYTES = 20_000;
/** Chair-only settings (email template edits, screening, review timeline, setup progress). */
export const CONFERENCE_SETTINGS_MAX_BYTES = 200_000;

/** Fields shared by "request a conference" and "edit conference details". */
class ConferenceFieldsDto {
  @ApiPropertyOptional({ maxLength: 5000, nullable: true, type: String })
  @IsOptional()
  @Transform(trimToNull)
  @IsString()
  @MaxLength(5000)
  about?: string | null;

  @ApiPropertyOptional({ enum: CONFERENCE_MODES, nullable: true })
  @IsOptional()
  @IsIn(CONFERENCE_MODES)
  mode?: ConferenceMode | null;

  @ApiPropertyOptional({ maxLength: 200, nullable: true, type: String })
  @IsOptional()
  @Transform(trimToNull)
  @IsString()
  @MaxLength(200)
  venue?: string | null;

  @ApiPropertyOptional({ maxLength: 100, nullable: true, type: String })
  @IsOptional()
  @Transform(trimToNull)
  @IsString()
  @MaxLength(100)
  city?: string | null;

  @ApiPropertyOptional({ maxLength: 100, nullable: true, type: String })
  @IsOptional()
  @Transform(trimToNull)
  @IsString()
  @MaxLength(100)
  state?: string | null;

  @ApiPropertyOptional({ maxLength: 100, nullable: true, type: String })
  @IsOptional()
  @Transform(trimToNull)
  @IsString()
  @MaxLength(100)
  country?: string | null;

  @ApiPropertyOptional({ maxLength: 300, nullable: true, type: String })
  @IsOptional()
  @Transform(trimToNull)
  @ValidateIf((_, value) => value !== null)
  @IsUrl(
    { protocols: ['http', 'https'], require_protocol: true },
    { message: 'Enter a web address that starts with http:// or https://.' },
  )
  @MaxLength(300)
  webPage?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  @IsOptional()
  @Transform(trimToNull)
  @ValidateIf((_, value) => value !== null)
  @IsEmail({}, { message: 'Enter a valid contact email address.' })
  @MaxLength(254)
  contactEmail?: string | null;

  @ApiPropertyOptional({ maxLength: 200, nullable: true, type: String })
  @IsOptional()
  @Transform(trimToNull)
  @IsString()
  @MaxLength(200)
  primaryArea?: string | null;

  @ApiPropertyOptional({ maxLength: 200, nullable: true, type: String })
  @IsOptional()
  @Transform(trimToNull)
  @IsString()
  @MaxLength(200)
  secondaryArea?: string | null;

  @ApiPropertyOptional({ example: '2027-03-15', nullable: true, type: String })
  @IsOptional()
  @Transform(trimToNull)
  @ValidateIf((_, value) => value !== null)
  @IsISO8601({ strict: true }, { message: 'startDate must be a date' })
  startDate?: string | null;

  @ApiPropertyOptional({ example: '2027-03-17', nullable: true, type: String })
  @IsOptional()
  @Transform(trimToNull)
  @ValidateIf((_, value) => value !== null)
  @IsISO8601({ strict: true }, { message: 'endDate must be a date' })
  endDate?: string | null;

  @ApiPropertyOptional({
    description:
      'Extra details (topics, organizer, timezone, …). Keys sent are merged into the stored ones.',
    type: 'object',
    additionalProperties: true,
    example: { topics: ['information systems'], organizer: 'GR Conferences' },
  })
  @IsOptional()
  @IsJsonObjectOfSize(CONFERENCE_DETAILS_MAX_BYTES)
  details?: Record<string, unknown>;
}

/** A chair asks for a new conference; it waits for a super admin's approval. */
export class CreateConferenceDto extends ConferenceFieldsDto {
  @ApiProperty({
    example: 'ISBM 2027',
    description: 'Also the URL id (e.g. isbm2027) and the paper-id prefix.',
  })
  @Transform(trim)
  @IsString()
  @MinLength(2)
  @MaxLength(40)
  acronym: string;

  @ApiProperty({
    example:
      'World Conference on Information Systems for Business Management 2027',
  })
  @Transform(trim)
  @IsString()
  @MinLength(3)
  @MaxLength(300)
  title: string;
}

/** Conference details a chair edits. Omitted fields are left as they are. */
export class UpdateConferenceDto extends ConferenceFieldsDto {
  @ApiPropertyOptional({ maxLength: 300 })
  @ValidateIf((_, value) => value !== undefined)
  @Transform(trim)
  @IsString()
  @MinLength(3)
  @MaxLength(300)
  title?: string;

  @ApiPropertyOptional({
    example: '2027-01-31T23:59:59Z',
    nullable: true,
    type: String,
  })
  @IsOptional()
  @Transform(trimToNull)
  @ValidateIf((_, value) => value !== null)
  @IsISO8601({ strict: true })
  submissionDeadline?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  @IsOptional()
  @Transform(trimToNull)
  @ValidateIf((_, value) => value !== null)
  @IsISO8601({ strict: true })
  reviewDeadline?: string | null;

  @ApiPropertyOptional({ example: '2027-02-20', nullable: true, type: String })
  @IsOptional()
  @Transform(trimToNull)
  @ValidateIf((_, value) => value !== null)
  @IsISO8601({ strict: true })
  notificationDate?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  @IsOptional()
  @Transform(trimToNull)
  @ValidateIf((_, value) => value !== null)
  @IsISO8601({ strict: true })
  cameraReadyDeadline?: string | null;

  @ApiPropertyOptional({ enum: reviewMode.enumValues })
  @IsOptional()
  @IsIn(reviewMode.enumValues)
  reviewMode?: ReviewMode;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    example: 'https://conference.example.org/register',
    description:
      'Where authors of accepted papers register and pay. Needed before acceptances can be sent; it goes in the acceptance email.',
  })
  @IsOptional()
  @Transform(trimToNull)
  @ValidateIf((_, value) => value !== null)
  @IsUrl(LINK, { message: 'Enter the full registration link (https://…).' })
  @MaxLength(500)
  registrationUrl?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description:
      'Where participants without a paper register (Standard, Student, Co-author).',
  })
  @IsOptional()
  @Transform(trimToNull)
  @ValidateIf((_, value) => value !== null)
  @IsUrl(LINK, {
    message: 'Enter the full participant registration link (https://…).',
  })
  @MaxLength(500)
  participantRegistrationUrl?: string | null;

  @ApiPropertyOptional({ example: '2027-02-28', nullable: true, type: String })
  @IsOptional()
  @Transform(trimToNull)
  @ValidateIf((_, value) => value !== null)
  @IsISO8601(
    { strict: true },
    { message: 'registrationDeadline must be a date' },
  )
  registrationDeadline?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    example: 'INR',
    description:
      'ISO 4217 code of every amount recorded in the conference. Can only change while no amount is recorded.',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toUpperCase() || null : value,
  )
  @ValidateIf((_, value) => value !== null)
  @Matches(/^[A-Z]{3}$/, {
    message: 'Use the 3-letter currency code, e.g. INR or USD.',
  })
  currency?: string | null;
}

export class UpdateSettingsDto {
  @ApiProperty({
    description:
      'Top-level keys to replace (e.g. screening, reviewTimeline); other keys are kept. A key set to null is removed.',
    type: 'object',
    additionalProperties: true,
    example: { reviewTimeline: { days: 21, reminders: [7, 2] } },
  })
  @IsJsonObjectOfSize(CONFERENCE_SETTINGS_MAX_BYTES)
  settings: Record<string, unknown>;
}

export class SetupProgressDto {
  @ApiProperty({
    description: "The signed-in chair's own setup-guide progress.",
    type: 'object',
    additionalProperties: true,
    example: { welcomeSeen: true, step: 3, skipped: ['tracks'] },
  })
  @IsJsonObjectOfSize(10_000)
  progress: Record<string, unknown>;
}

export class ReasonDto {
  @ApiProperty({ maxLength: 2000 })
  @Transform(trim)
  @IsString()
  @MinLength(1, { message: 'Please give a reason.' })
  @MaxLength(2000)
  reason: string;
}

export class CancelRequestDto {
  @ApiPropertyOptional({ maxLength: 2000 })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(2000)
  reason?: string;
}

export class DecisionDto {
  @ApiProperty({ description: 'true approves, false declines.' })
  @IsBoolean()
  approve: boolean;

  @ApiPropertyOptional({
    maxLength: 300,
    description:
      'The email subject as edited in the popup (placeholders allowed).',
  })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(300)
  emailSubject?: string;

  @ApiPropertyOptional({
    maxLength: 10000,
    description:
      'The email body as plain text (a blank line starts a paragraph; {{placeholders}} allowed).',
  })
  @IsOptional()
  @IsString()
  @MaxLength(10000)
  emailBody?: string;

  @ApiPropertyOptional({
    description: 'Keep the edited text as the default for the next decisions.',
  })
  @IsOptional()
  @IsBoolean()
  saveEmailAsDefault?: boolean;

  @ApiPropertyOptional({
    maxLength: 2000,
    description: 'Shown to the chair, e.g. why a request was declined.',
    nullable: true,
    type: String,
  })
  @IsOptional()
  @Transform(trimToNull)
  @IsString()
  @MaxLength(2000)
  note?: string | null;
}

export class ConferenceStatusQuery {
  @ApiPropertyOptional({ enum: conferenceStatus.enumValues })
  @IsOptional()
  @IsIn(conferenceStatus.enumValues)
  status?: ConferenceStatus;
}

export const CONFERENCE_GROUPS = [
  'all',
  'live',
  'trial',
  'waiting',
  'finished',
  'closed',
] as const;
export const CONFERENCE_STAGES = [
  'any',
  'setup',
  'open',
  'review',
  'now',
  'over',
] as const;
export const CONFERENCE_LICENSES = [
  'any',
  'week',
  'soon',
  'trial',
  'ended',
] as const;
export const CONFERENCE_SORTS = [
  'created',
  'conference',
  'dates',
  'papers',
  'reviews',
  'registered',
  'license',
] as const;

/** The Super Admin's Conferences list: one page, filtered and sorted on the server. */
export class AdminConferencePageQuery {
  @ApiPropertyOptional({
    enum: CONFERENCE_GROUPS,
    description: 'The tiles on top. Default all (everything but deleted).',
  })
  @IsOptional()
  @IsIn(CONFERENCE_GROUPS)
  group?: (typeof CONFERENCE_GROUPS)[number];

  @ApiPropertyOptional({
    enum: CONFERENCE_STAGES,
    description: 'Where a live conference stands, from its dates.',
  })
  @IsOptional()
  @IsIn(CONFERENCE_STAGES)
  stage?: (typeof CONFERENCE_STAGES)[number];

  @ApiPropertyOptional({ enum: CONFERENCE_LICENSES })
  @IsOptional()
  @IsIn(CONFERENCE_LICENSES)
  license?: (typeof CONFERENCE_LICENSES)[number];

  @ApiPropertyOptional({ description: 'Exact country name.' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  country?: string;

  @ApiPropertyOptional({
    example: '2026-01-01',
    description:
      'Only conferences created on or after this day (YYYY-MM-DD, UTC).',
  })
  @IsOptional()
  @Matches(DAY, { message: DAY_MESSAGE })
  createdFrom?: string;

  @ApiPropertyOptional({
    example: '2026-12-31',
    description:
      'Only conferences created on or before this day (YYYY-MM-DD, UTC).',
  })
  @IsOptional()
  @Matches(DAY, { message: DAY_MESSAGE })
  createdTo?: string;

  @ApiPropertyOptional({
    example: '2027-01-01',
    description:
      'Only conferences that START on or after this day (YYYY-MM-DD).',
  })
  @IsOptional()
  @Matches(DAY, { message: DAY_MESSAGE })
  startFrom?: string;

  @ApiPropertyOptional({
    example: '2027-03-31',
    description:
      'Only conferences that START on or before this day (YYYY-MM-DD).',
  })
  @IsOptional()
  @Matches(DAY, { message: DAY_MESSAGE })
  startTo?: string;

  @ApiPropertyOptional({
    description:
      'Matches the title, acronym, the chair, their institution or the place.',
  })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Only the conferences this person asked for.',
  })
  @IsOptional()
  @IsUUID()
  requesterId?: string;

  @ApiPropertyOptional({
    enum: CONFERENCE_SORTS,
    description: 'Default created (newest first).',
  })
  @IsOptional()
  @IsIn(CONFERENCE_SORTS)
  sort?: (typeof CONFERENCE_SORTS)[number];

  @ApiPropertyOptional({ enum: ['asc', 'desc'] })
  @IsOptional()
  @IsIn(['asc', 'desc'])
  dir?: 'asc' | 'desc';

  @ApiPropertyOptional({ description: 'Default 50, at most 200.' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;

  @ApiPropertyOptional({ description: 'Rows to skip. Default 0.' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

// Responses -----------------------------------------------------------------------------------

/** What anyone may see about an active conference (the CFP directory, the submission link). */
export class PublicConferenceResponse {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty() slug: string;
  @ApiProperty() acronym: string;
  @ApiProperty() title: string;
  @ApiProperty({ nullable: true, type: String }) about: string | null;
  @ApiProperty({ enum: CONFERENCE_MODES, nullable: true })
  mode: ConferenceMode | null;
  @ApiProperty({ nullable: true, type: String }) venue: string | null;
  @ApiProperty({ nullable: true, type: String }) city: string | null;
  @ApiProperty({ nullable: true, type: String }) state: string | null;
  @ApiProperty({ nullable: true, type: String }) country: string | null;
  @ApiProperty({ nullable: true, type: String }) webPage: string | null;
  @ApiProperty({ nullable: true, type: String }) contactEmail: string | null;
  @ApiProperty({ nullable: true, type: String }) primaryArea: string | null;
  @ApiProperty({ nullable: true, type: String }) secondaryArea: string | null;
  @ApiProperty({ nullable: true, type: String, example: '2027-03-15' })
  startDate: string | null;
  @ApiProperty({ nullable: true, type: String }) endDate: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' })
  submissionDeadline: string | null;
  @ApiProperty({ enum: reviewMode.enumValues }) reviewMode: ReviewMode;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Where authors of accepted papers register and pay.',
  })
  registrationUrl: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Where participants without a paper register.',
  })
  participantRegistrationUrl: string | null;
  @ApiProperty({ nullable: true, type: String, example: '2027-02-28' })
  registrationDeadline: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    example: 'INR',
    description: 'Currency of the registration fees.',
  })
  currency: string | null;
  @ApiProperty({ type: 'object', additionalProperties: true })
  details: Record<string, unknown>;
  @ApiProperty({
    enum: ['draft', 'in_review', 'published', 'rejected', 'closed'],
    description: 'Submissions are open only while the CFP is published.',
  })
  cfpStatus: string;
}

/** What the New Submission page shows: the chair's choices for the form (empty lists = the app's defaults). */
export class SubmissionFormResponse {
  @ApiProperty({ type: [String] }) tracks: string[];
  @ApiProperty({
    description:
      'False when the chair switched Tracks off: the form has no track field.',
  })
  tracksOn: boolean;
  @ApiProperty({
    description:
      'False when the chair switched Presentation types off: the form does not ask for one.',
  })
  typesOn: boolean;
  @ApiProperty({
    description:
      'True when authors may register a paper with its title and abstract first and upload the full paper later.',
  })
  abstractFirst: boolean;
  @ApiProperty({
    nullable: true,
    type: String,
    description:
      "Why new submissions are not taken now (the chair's switch or the opening date), or null when they are.",
  })
  closedReason: string | null;
  @ApiProperty({ type: [String] }) presentationTypes: string[];
  @ApiProperty({
    description:
      "The chair's extra questions (stored as the chair saved them).",
    type: 'array',
    items: { type: 'object', additionalProperties: true },
  })
  extras: Record<string, unknown>[];
  @ApiProperty() guidelines: string;
}

/** The full record, for the conference's team, its creator and super admins. */
export class ConferenceResponse extends PublicConferenceResponse {
  @ApiProperty({ enum: conferenceStatus.enumValues }) status: ConferenceStatus;
  @ApiProperty({ nullable: true, type: String }) adminNote: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' })
  reviewDeadline: string | null;
  @ApiProperty({ nullable: true, type: String }) notificationDate:
    string | null;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' })
  cameraReadyDeadline: string | null;
  @ApiProperty({ nullable: true, type: String }) logoPath: string | null;
  @ApiProperty({
    description: "The signed-in user's roles: chair, reviewer, author, …",
    type: [String],
  })
  myRoles: string[];
  @ApiProperty({
    description: 'Chair-only settings; null for everyone else.',
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  settings: Record<string, unknown> | null;
  @ApiProperty({
    enum: ['numeric', 'prefixed'],
    description:
      "How the chair wants paper ids written on screen: 'numeric' (#5, the default) or 'prefixed' (ICTIS-5). Only the label; ids and links stay ICTIS-5.",
  })
  paperIdFormat: 'numeric' | 'prefixed';
  @ApiProperty({
    description:
      'The latest deletion request (pending or rejected) seen by chairs; null otherwise.',
    nullable: true,
    type: 'object',
    additionalProperties: true,
  })
  deletionRequest: DeletionRequestSummary | null;
  @ApiProperty({ format: 'uuid' }) createdBy: string;
  @ApiProperty({ format: 'date-time' }) createdAt: string;
  @ApiProperty({ format: 'date-time' }) updatedAt: string;
}

export interface DeletionRequestSummary {
  id: string;
  status: string;
  reason: string;
  adminNote: string | null;
  createdAt: string;
}

export class MyConferencesResponse {
  @ApiProperty({
    type: [ConferenceResponse],
    description:
      'Live and archived conferences where the user has a role or a paper.',
  })
  conferences: ConferenceResponse[];

  @ApiProperty({
    type: [ConferenceResponse],
    description:
      'Every conference the user asked for, whatever its status: waiting, approved, declined or cancelled.',
  })
  requests: ConferenceResponse[];
}

/** An archived conference's submission link says so instead of "not found". */
export class ArchivedConferenceNotice {
  @ApiProperty({ example: 'archived' }) status: 'archived';
  @ApiProperty() acronym: string;
  @ApiProperty() title: string;
}

export class AdminConferenceResponse extends ConferenceResponse {
  @ApiProperty({
    description: 'Who asked for the conference.',
    type: 'object',
    additionalProperties: true,
  })
  requester: {
    id: string;
    name: string;
    email: string | null;
    affiliation: string | null;
  };

  @ApiProperty({ description: 'Submitted papers (drafts not counted).' })
  papers: number;

  @ApiProperty({
    format: 'date',
    description:
      'When the license ends: the date a Super Admin set, else 30 days after the conference was created.',
  })
  licenseExpiry: string;

  @ApiProperty({
    description:
      'No license date set yet: the conference is on its 30-day trial.',
  })
  onTrial: boolean;

  @ApiProperty({
    description:
      'Suspended by a Super Admin: read-only for everyone else until reactivated.',
  })
  suspended: boolean;
}

class ConferenceReviewCount {
  @ApiProperty({ description: 'Reviews handed in.' }) done: number;
  @ApiProperty({
    description: 'Reviews asked for (declined and removed ones left out).',
  })
  total: number;
  @ApiProperty({ description: 'Not handed in, and past their due date.' })
  overdue: number;
}

class ConferenceRegistrationCount {
  @ApiProperty({ description: 'People marked Registered.' }) total: number;
  @ApiProperty({ description: 'Fees recorded as Paid.' }) paid: number;
}

class ConferenceFee {
  @ApiProperty({ example: 'USD' }) currency: string;
  @ApiProperty({ description: 'Taxes included.' }) total: number;
  @ApiProperty() payments: number;
}

/** What a conference is doing: its papers, reviews, registrations and fees. */
export class ConferenceFigures {
  @ApiProperty({ description: 'Accepted papers (not withdrawn).' })
  accepted: number;
  @ApiProperty() withdrawn: number;
  @ApiProperty({ type: ConferenceReviewCount }) reviews: ConferenceReviewCount;
  @ApiProperty({ type: ConferenceRegistrationCount })
  registrations: ConferenceRegistrationCount;
  @ApiProperty({
    type: [ConferenceFee],
    description: 'Fees recorded as Paid, by currency, largest first.',
  })
  fees: ConferenceFee[];
  @ApiProperty({ description: 'People who chair it (track chairs included).' })
  chairs: number;
}

/** A row of the console's conference list. */
export class AdminConferenceRow extends AdminConferenceResponse {
  @ApiProperty({ type: ConferenceFigures }) figures: ConferenceFigures;
}

export class AdminConferenceCounts {
  @ApiProperty() all: number;
  @ApiProperty() live: number;
  @ApiProperty() trial: number;
  @ApiProperty() waiting: number;
  @ApiProperty() finished: number;
  @ApiProperty() closed: number;
  @ApiProperty({
    description: 'Live conferences whose license ends within 30 days.',
  })
  endingSoon: number;
}

class ExpiringConference {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty() acronym: string;
  @ApiProperty() title: string;
  @ApiProperty({ description: 'Submitted papers.' }) papers: number;
  @ApiProperty() onTrial: boolean;
  @ApiProperty({ format: 'date' }) licenseExpiry: string;
}

class ConferenceStageCounts {
  @ApiProperty() setup: number;
  @ApiProperty() open: number;
  @ApiProperty() review: number;
  @ApiProperty() now: number;
  @ApiProperty() over: number;
}

/** The Super Admin dashboard's conference figures, so it need not read every conference. */
export class AdminConferenceOverviewResponse {
  @ApiProperty({ description: 'Active and not suspended.' }) live: number;
  @ApiProperty({ description: 'Of the live ones, still on the 30-day trial.' })
  onTrial: number;
  @ApiProperty() waitingApproval: number;
  @ApiProperty({
    type: ConferenceStageCounts,
    description: 'Live conferences by where their dates put them.',
  })
  stages: ConferenceStageCounts;
  @ApiProperty({
    description: 'Live conferences whose license ends within 7 days.',
  })
  endingThisWeek: number;
  @ApiProperty({
    type: [ExpiringConference],
    description: 'The five live conferences whose license ends first.',
  })
  expiring: ExpiringConference[];
}

export class AdminConferencePageResponse {
  @ApiProperty({ type: [AdminConferenceRow] }) rows: AdminConferenceRow[];
  @ApiProperty({ description: 'Conferences matching the filters (all pages).' })
  total: number;
  @ApiProperty({
    type: AdminConferenceCounts,
    description: 'The tiles: every conference, whatever the filters.',
  })
  counts: AdminConferenceCounts;
  @ApiProperty({
    type: [String],
    description: 'Every country a conference is in, for the filter.',
  })
  countries: string[];
}

/** A conference in CFP Page Review: also the CFP's own page address and when it was sent for approval. */
export class AdminCfpResponse extends AdminConferenceResponse {
  @ApiProperty({
    nullable: true,
    type: String,
    description:
      'The page the chair chose: <APP_URL>/cfp/<cfpPage> (APP_URL = the web app address).',
  })
  cfpPage: string | null;

  @ApiProperty({
    nullable: true,
    type: String,
    format: 'date-time',
    description: 'When the CFP was (last) sent for approval.',
  })
  cfpSubmittedAt: string | null;
}

/** One page of Conference Requests (every conference that is not deleted; waiting = pending approval). */
/** One conference request or Call for Papers waiting for a decision, reduced to what the sidebar badges, the bell and the dashboard show. */
export class PendingItemResponse {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty() acronym: string;
  @ApiProperty() title: string;
  @ApiProperty({ description: 'Who asked.' }) person: string;
  @ApiProperty({ description: 'Since when it waits (ISO).' }) since: string;
}

export class PendingItemsResponse {
  @ApiProperty({ type: [PendingItemResponse] }) requests: PendingItemResponse[];
  @ApiProperty({ type: [PendingItemResponse] }) cfps: PendingItemResponse[];
}

export class AdminRequestPageResponse {
  @ApiProperty({ type: [AdminConferenceResponse] })
  rows: AdminConferenceResponse[];
  @ApiProperty({ description: 'Requests on this tab matching the search.' })
  total: number;
  @ApiProperty({ type: QueueCounts }) counts: QueueCounts;
}

/** One page of CFP Page Review (waiting = sent for approval; resolved = published or sent back). */
export class AdminCfpPageResponse {
  @ApiProperty({ type: [AdminCfpResponse] }) rows: AdminCfpResponse[];
  @ApiProperty({ description: 'Pages on this tab matching the search.' })
  total: number;
  @ApiProperty({ type: QueueCounts }) counts: QueueCounts;
}

export class SuspendDto {
  @ApiPropertyOptional({
    maxLength: 2000,
    nullable: true,
    type: String,
    description: 'Why (shown to the chairs).',
  })
  @IsOptional()
  @Transform(trimToNull)
  @IsString()
  @MaxLength(2000)
  reason?: string | null;
}

export class AskInfoDto {
  @ApiProperty({
    maxLength: 2000,
    description: 'The message to the chair who asked.',
  })
  @Transform(trimToNull)
  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  message: string;
}

export class LicenseExpiryDto {
  @ApiProperty({ format: 'date', example: '2027-06-30' })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'Use a date like 2027-06-30.' })
  expiry: string;
}

export class DeletionRequestResponse {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ format: 'uuid' }) conferenceId: string;
  @ApiProperty() acronym: string;
  @ApiProperty() title: string;
  @ApiProperty({ enum: ['pending', 'approved', 'rejected', 'cancelled'] })
  status: string;
  @ApiProperty() reason: string;
  @ApiProperty({ nullable: true, type: String }) adminNote: string | null;
  @ApiProperty({
    description:
      'Submitted papers the conference holds (what deleting would hide).',
  })
  papers: number;
  @ApiProperty({ type: 'object', additionalProperties: true })
  requestedBy: { id: string; name: string; email: string | null };
  @ApiProperty({ format: 'date-time' }) createdAt: string;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' })
  decidedAt: string | null;
}
