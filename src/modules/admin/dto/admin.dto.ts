import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  MinLength,
  Min,
} from 'class-validator';
import { DAY, DAY_MESSAGE } from '../../../core/http/date-range.js';
import { PageQuery } from '../../../core/http/pagination.js';
import { PAPER_SORTS, PAPER_STAGES } from '../admin-papers.js';

export const USER_SEEN = ['week', 'quiet30', 'quiet90', 'never'] as const;

export class UsersQuery extends PageQuery {
  @ApiPropertyOptional({
    maxLength: 200,
    description: 'Part of a name, email or institution.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  search?: string;

  @ApiPropertyOptional({
    enum: ['chair', 'reviewer', 'author'],
    description:
      'Only people with this role: chair (track chairs too) or reviewer on any conference, or author of any paper.',
  })
  @IsOptional()
  @IsIn(['chair', 'reviewer', 'author'])
  role?: 'chair' | 'reviewer' | 'author';

  @ApiPropertyOptional({
    enum: ['active', 'unverified', 'suspended', 'deleted'],
    description:
      'active: can sign in and the email is confirmed; unverified: the email is not confirmed yet; suspended.',
  })
  @IsOptional()
  @IsIn(['active', 'unverified', 'suspended', 'deleted'])
  state?: 'active' | 'unverified' | 'suspended' | 'deleted';

  @ApiPropertyOptional({
    minimum: 1,
    maximum: 366,
    description: 'Only people who joined in the last this many days.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(366)
  joinedDays?: number;

  @ApiPropertyOptional({
    example: '2026-12-01',
    description:
      'Only people who joined on or after this day (YYYY-MM-DD, UTC).',
  })
  @IsOptional()
  @Matches(DAY, { message: DAY_MESSAGE })
  joinedFrom?: string;

  @ApiPropertyOptional({
    example: '2026-12-31',
    description:
      'Only people who joined on or before this day (YYYY-MM-DD, UTC).',
  })
  @IsOptional()
  @Matches(DAY, { message: DAY_MESSAGE })
  joinedTo?: string;

  @ApiPropertyOptional({
    enum: USER_SEEN,
    description:
      'When they last signed in: week = in the last 7 days; quiet30 / quiet90 = not for 30 / 90 days (or never); never = never signed in.',
  })
  @IsOptional()
  @IsIn(USER_SEEN)
  lastSeen?: (typeof USER_SEEN)[number];
}

export class ActivityQuery {
  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({
    description: 'The `nextBefore` of the previous page.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  before?: number;

  @ApiPropertyOptional({
    example: 'submission.',
    description: 'Actions starting with this, e.g. "auth." or "review.".',
  })
  @IsOptional()
  @Matches(/^[a-z_.]{1,60}$/)
  action?: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Only what this user did.',
  })
  @IsOptional()
  @IsUUID()
  actorId?: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Only entries about this thing (e.g. a conference id).',
  })
  @IsOptional()
  @IsUUID()
  entityId?: string;

  @ApiPropertyOptional({
    format: 'date',
    example: '2026-11-01',
    description: 'From this day (inclusive, UTC).',
  })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  from?: string;

  @ApiPropertyOptional({
    format: 'date',
    example: '2026-11-30',
    description: 'Up to this day (inclusive, UTC).',
  })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  to?: string;

  @ApiPropertyOptional({
    maxLength: 100,
    description: 'Words in the action, its details, or who did it.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;
}

class ConferenceCounts {
  @ApiProperty() pendingApproval: number;
  @ApiProperty() active: number;
  @ApiProperty() archived: number;
  @ApiProperty() rejected: number;
  @ApiProperty() deleted: number;
  @ApiProperty() pendingDeletion: number;
}
class PaperCounts {
  @ApiProperty() submitted: number;
  @ApiProperty() withdrawn: number;
  @ApiProperty() drafts: number;
}
class UserCounts {
  @ApiProperty() total: number;
  @ApiProperty() disabled: number;
  @ApiProperty() superAdmins: number;
  @ApiProperty() newThisWeek: number;
}
class EmailCounts {
  @ApiProperty() sent: number;
  @ApiProperty() queued: number;
  @ApiProperty() failed: number;
}

export class AdminStatsResponse {
  @ApiProperty({ type: ConferenceCounts }) conferences: ConferenceCounts;
  @ApiProperty({ type: PaperCounts }) papers: PaperCounts;
  @ApiProperty({ type: UserCounts }) users: UserCounts;
  @ApiProperty() reviewsSubmitted: number;
  @ApiProperty({ type: EmailCounts, description: 'Emails of the last 7 days.' })
  emailsLastWeek: EmailCounts;
}

/** What someone does on the platform. */
export class AdminUserWork {
  @ApiProperty({ description: 'Conferences they chair (track chair too).' })
  chairs: number;
  @ApiProperty({
    description: 'Papers they submitted or are an author of (drafts left out).',
  })
  papers: number;
  @ApiProperty({ description: 'Of those, accepted.' }) accepted: number;
  @ApiProperty({ description: 'Reviews they handed in.' }) reviews: number;
  @ApiProperty({
    description: 'Reviews asked of them, not handed in and past due.',
  })
  overdue: number;
}

export class AdminUserResponse {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty() name: string;
  @ApiProperty({ nullable: true, type: String }) email: string | null;
  @ApiProperty({ nullable: true, type: String }) affiliation: string | null;
  @ApiProperty({ nullable: true, type: String }) country: string | null;
  @ApiProperty({
    type: [String],
    example: ['chair', 'author'],
    description: 'super_admin, chair, cfp_manager, reviewer, author.',
  })
  roles: string[];
  @ApiProperty({ enum: ['active', 'disabled', 'deleted'] }) status: string;
  @ApiProperty() emailVerified: boolean;
  @ApiProperty() twoStepOn: boolean;
  @ApiProperty({ format: 'date-time' }) createdAt: string;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' })
  lastSignInAt: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Their profile picture (GET /files/public?path=…).',
  })
  photoPath: string | null;
  @ApiProperty({ type: AdminUserWork }) work: AdminUserWork;
}

/** The counts above the users list. */
export class AdminUsersSummary {
  @ApiProperty() total: number;
  @ApiProperty({ description: 'Joined in the last 7 days.' })
  joinedWeek: number;
  @ApiProperty() chairs: number;
  @ApiProperty() reviewers: number;
  @ApiProperty({
    description: 'Reviewers who handed in a review in the last 365 days.',
  })
  activeReviewers: number;
  @ApiProperty() authors: number;
  @ApiProperty({ description: 'Email not confirmed yet.' }) unverified: number;
  @ApiProperty() suspended: number;
}

class AdminUserConference {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty() slug: string;
  @ApiProperty() acronym: string;
  @ApiProperty() title: string;
  @ApiProperty({ example: 'active' }) status: string;
  @ApiProperty({
    type: [String],
    example: ['chair'],
    description: 'chair, cfp_manager, reviewer, author.',
  })
  roles: string[];
  @ApiProperty({ description: 'Papers they submitted or are an author of.' })
  papers: number;
}

export class AdminUserDetailResponse extends AdminUserResponse {
  @ApiProperty({ type: [AdminUserConference] })
  conferences: AdminUserConference[];
  @ApiProperty({
    type: () => [ActivityEntry],
    description: 'The last 20 things they did.',
  })
  recentActivity: ActivityEntry[];
}

export class SetUserStatusDto {
  @ApiPropertyOptional({
    example: 'Spam submissions',
    description: 'Why (kept in the activity log).',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class AdminUserPage {
  @ApiProperty({ type: [AdminUserResponse] }) data: AdminUserResponse[];
  @ApiProperty({ nullable: true, type: String }) nextCursor: string | null;
}

class ActivityActor {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty() name: string;
  @ApiProperty({ nullable: true, type: String }) email: string | null;
}

export class ActivityEntry {
  @ApiProperty() id: number;
  @ApiProperty({ format: 'date-time' }) occurredAt: string;
  @ApiProperty({ example: 'submission.created' }) action: string;
  @ApiProperty({ nullable: true, type: String }) entityType: string | null;
  @ApiProperty({ nullable: true, type: String }) entityId: string | null;
  @ApiProperty({ nullable: true, type: ActivityActor })
  actor: ActivityActor | null;
  @ApiProperty({ type: 'object', additionalProperties: true })
  data: Record<string, unknown>;
}

export class ActivityPage {
  @ApiProperty({ type: [ActivityEntry] }) data: ActivityEntry[];
  @ApiProperty({ nullable: true, type: Number }) nextBefore: number | null;
}

class AdminPaperAuthor {
  @ApiProperty() name: string;
  @ApiProperty({ nullable: true, type: String }) email: string | null;
  @ApiProperty({ nullable: true, type: String }) affiliation: string | null;
  @ApiProperty() corresponding: boolean;
}

class AdminPaperReviewer {
  @ApiProperty({ format: 'uuid' }) userId: string;
  @ApiProperty() name: string;
  @ApiProperty() status: string;
  @ApiProperty() byChair: boolean;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' })
  dueAt: string | null;
  @ApiProperty({ format: 'date-time' }) assignedAt: string;
  @ApiProperty({ nullable: true, type: String }) declineReason: string | null;
  @ApiProperty({ nullable: true, type: String }) reviewStatus: string | null;
  @ApiProperty({ nullable: true, type: Number }) score: number | null;
  @ApiProperty({ nullable: true, type: String }) recommendation: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' })
  submittedAt: string | null;
}

export class AdminPaperResponse {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty() paperId: string;
  @ApiProperty() title: string;
  @ApiProperty() status: string;
  @ApiProperty() outcome: string;
  @ApiProperty({ nullable: true, type: String }) notifiedOutcome: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'The decision label.',
  })
  decision: string | null;
  @ApiProperty({ nullable: true, type: String }) track: string | null;
  @ApiProperty({
    nullable: true,
    enum: [
      'upload',
      'screening',
      'needs_reviewers',
      'awaiting_response',
      'in_review',
      'overdue',
      'ready',
      'decided',
    ],
    description: 'Where it stands in review (null when withdrawn or a draft).',
  })
  stage: string | null;
  @ApiProperty() reviewersWanted: number;
  @ApiProperty() reviewsIn: number;
  @ApiProperty({ nullable: true, type: Number }) averageScore: number | null;
  @ApiProperty({ description: 'Scores 2 or more apart.' }) split: boolean;
  @ApiProperty({ type: [AdminPaperAuthor] }) authors: AdminPaperAuthor[];
  @ApiProperty({ type: [AdminPaperReviewer] }) reviewers: AdminPaperReviewer[];
  @ApiProperty({ format: 'date-time' }) submittedAt: string;
  @ApiProperty({ format: 'date-time' }) updatedAt: string;
}

/** One page of a conference's papers on the console (the conference page's table). */
export class AdminPapersQuery {
  @ApiPropertyOptional({
    enum: PAPER_STAGES,
    description: 'Only papers at this review stage.',
  })
  @IsOptional()
  @IsIn(PAPER_STAGES)
  stage?: (typeof PAPER_STAGES)[number];

  @ApiPropertyOptional({
    enum: PAPER_SORTS,
    description: 'Default submitted (newest first).',
  })
  @IsOptional()
  @IsIn(PAPER_SORTS)
  sort?: (typeof PAPER_SORTS)[number];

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

export class AdminPaperPage {
  @ApiProperty({ type: [AdminPaperResponse] }) rows: AdminPaperResponse[];
  @ApiProperty({
    description: 'Submitted papers matching the stage (all pages).',
  })
  total: number;
}

class AdminStageCounts {
  @ApiProperty() upload: number;
  @ApiProperty() screening: number;
  @ApiProperty() needs_reviewers: number;
  @ApiProperty() awaiting_response: number;
  @ApiProperty() in_review: number;
  @ApiProperty() overdue: number;
  @ApiProperty() ready: number;
  @ApiProperty() decided: number;
}

/** The counts on a conference's page: papers by stage, reviewer coverage, late reviews. Over every paper. */
export class AdminReviewHealthResponse {
  @ApiProperty({
    description:
      'Submitted papers (drafts and withdrawn left out of the stages).',
  })
  papers: number;
  @ApiProperty() drafts: number;
  @ApiProperty() withdrawn: number;
  @ApiProperty({ type: AdminStageCounts }) byStage: AdminStageCounts;
  @ApiProperty({
    description: 'Papers in review that have all the reviewers wanted.',
  })
  fullyAssigned: number;
  @ApiProperty({
    description:
      'Papers that can have reviewers now (not waiting for upload or the plagiarism check, not decided).',
  })
  reviewable: number;
  @ApiProperty({ description: 'Reviewers wanted per paper.' }) target: number;
  @ApiProperty() overdueReviews: number;
  @ApiProperty({
    description: 'Assignments the reviewer has not accepted yet.',
  })
  unanswered: number;
  @ApiProperty() reviewsIn: number;
  @ApiProperty() reviewsExpected: number;
  @ApiProperty({
    nullable: true,
    type: String,
    format: 'date',
    description: 'The earliest due date among reviews still open.',
  })
  reviewDue: string | null;
}

export class AdminSessionResponse {
  @ApiProperty({ format: 'uuid', description: 'The sign-in (session family).' })
  id: string;
  @ApiProperty({ format: 'date-time' }) signedInAt: string;
  @ApiProperty({ format: 'date-time' }) lastActiveAt: string;
  @ApiProperty({ nullable: true, type: String }) userAgent: string | null;
  @ApiProperty({ nullable: true, type: String }) ipAddress: string | null;
}

export class MergeUsersDto {
  @ApiProperty({
    format: 'uuid',
    description: 'The account to merge into this one (it is closed).',
  })
  @IsUUID()
  otherUserId: string;
}

export class ViewAsDto {
  @ApiProperty({
    maxLength: 500,
    description: 'Why (kept in the activity log), e.g. a ticket number.',
  })
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason: string;
}

class ViewAsUser {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty() name: string;
  @ApiProperty({ nullable: true, type: String }) email: string | null;
}

export class ViewAsResponse {
  @ApiProperty({
    description:
      'A read-only access token for the user app as this person; it cannot be refreshed.',
  })
  accessToken: string;
  @ApiProperty({ format: 'date-time' }) expiresAt: string;
  @ApiProperty({ type: ViewAsUser }) user: ViewAsUser;
}

export class YearQuery {
  @ApiPropertyOptional({ example: 2026, description: 'Default: this year.' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(2000)
  @Max(2100)
  year?: number;
}

class MonthActivity {
  @ApiProperty({ example: 'Jan' }) month: string;
  @ApiProperty() submissions: number;
  @ApiProperty() reviews: number;
}

export class MonthlyActivityResponse {
  @ApiProperty() year: number;
  @ApiProperty({
    type: [Number],
    description: 'Years with data, newest first.',
  })
  years: number[];
  @ApiProperty({ type: [MonthActivity] }) months: MonthActivity[];
}

export class DashboardQuery {
  @ApiPropertyOptional({
    example: 30,
    minimum: 1,
    maximum: 366,
    description:
      'The period the figures cover, in days back from now. Default: 30.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(366)
  days?: number;
}

/** A figure for the period, with the one before it (same length) to show the trend. */
class PeriodCount {
  @ApiProperty({ description: 'In the period.' }) now: number;
  @ApiProperty({ description: 'In the period of the same length before it.' })
  before: number;
}
class DashboardUsers {
  @ApiProperty() total: number;
  @ApiProperty({ description: 'Accounts with a verified email address.' })
  verified: number;
  @ApiProperty() suspended: number;
  @ApiProperty({ type: PeriodCount, description: 'New accounts.' })
  joined: PeriodCount;
  @ApiProperty({
    description: 'Different people who signed in during the period.',
  })
  signedIn: number;
  @ApiProperty({ description: 'Accounts with two-step verification on.' })
  twoStepOn: number;
}
class DashboardPapers {
  @ApiProperty({ description: 'Every paper submitted and not withdrawn.' })
  total: number;
  @ApiProperty() withdrawn: number;
  @ApiProperty() drafts: number;
  @ApiProperty({ type: PeriodCount }) submitted: PeriodCount;
}
class DashboardReviews {
  @ApiProperty() total: number;
  @ApiProperty({ type: PeriodCount }) submitted: PeriodCount;
  @ApiProperty({
    nullable: true,
    type: Number,
    description:
      'Of the reviews sent in the period with a due date, the share sent by it (0–100).',
  })
  onTimePercent: number | null;
  @ApiProperty({ description: 'Reviews sent per paper submitted (all time).' })
  perPaper: number;
}
class DashboardEmails {
  @ApiProperty() sent: number;
  @ApiProperty() failed: number;
  @ApiProperty({ description: 'Queued or being sent now.' }) waiting: number;
}
class FeeTotal {
  @ApiProperty({ example: 'USD' }) currency: string;
  @ApiProperty({ description: 'Fees received, taxes included.' })
  total: number;
  @ApiProperty() payments: number;
}
class DashboardFees {
  @ApiProperty({ type: [FeeTotal], description: 'Largest first.' })
  byCurrency: FeeTotal[];
  @ApiProperty({ description: 'Conferences with a payment in the period.' })
  conferences: number;
  @ApiProperty({ description: 'Payments recorded today (UTC).' })
  today: number;
}
class DashboardAi {
  @ApiProperty() costUsd: number;
  @ApiProperty() requests: number;
  @ApiProperty() failed: number;
}

export class AdminDashboardResponse {
  @ApiProperty() days: number;
  @ApiProperty({ type: DashboardUsers }) users: DashboardUsers;
  @ApiProperty({ type: DashboardPapers }) papers: DashboardPapers;
  @ApiProperty({ type: DashboardReviews }) reviews: DashboardReviews;
  @ApiProperty({ type: DashboardEmails }) emails: DashboardEmails;
  @ApiProperty({ type: DashboardFees }) fees: DashboardFees;
  @ApiProperty({ type: DashboardAi }) ai: DashboardAi;
}
