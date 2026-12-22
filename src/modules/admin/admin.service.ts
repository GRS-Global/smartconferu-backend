import { HttpStatus, Injectable } from '@nestjs/common';
import { AuditService } from '../../core/audit/audit.service.js';
import type { AuthUser } from '../../core/auth/auth-user.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { dayAfter, startOfDay } from '../../core/http/date-range.js';
import {
  and,
  ne,
  count,
  asc,
  desc,
  eq,
  gte,
  ilike,
  inArray,
  isNull,
  lt,
  or,
  sql,
  type AnyColumn,
} from 'drizzle-orm';
import { DatabaseService } from '../../core/database/database.service.js';
import {
  aiUsage,
  auditLog,
  conferenceDeletionRequests,
  conferenceParticipants,
  conferenceMembers,
  conferences,
  decisionTypes,
  emailLog,
  profiles,
  reviewAssignments,
  reviews,
  sessions,
  submissionAuthors,
  submissions,
  userMfa,
  users,
} from '../../core/database/schema/index.js';
import { AppException, ErrorCode } from '../../core/errors/app.exception.js';
import { decodeCursor, keyset, page } from '../../core/http/pagination.js';
import {
  defaultPaperDir,
  reviewHealthOf,
  sortPapers,
  type IndexPaper,
} from './admin-papers.js';
import { paperId, STAGE_OUTCOMES } from '../submissions/submission.mapper.js';
import { totalOf, type TaxValue } from '../submissions/payment.js';
import type {
  ActivityPage,
  MonthlyActivityResponse,
  AdminPaperPage,
  AdminPapersQuery,
  AdminPaperResponse,
  AdminReviewHealthResponse,
  AdminStatsResponse,
  AdminDashboardResponse,
  AdminUserDetailResponse,
  AdminUserPage,
  AdminUserResponse,
  AdminUsersSummary,
  AdminUserWork,
  ActivityQuery,
  UsersQuery,
} from './dto/admin.dto.js';

/** Papers a conference wants reviewed by this many reviewers unless its settings say otherwise. */
const DEFAULT_REVIEWERS_PER_PAPER = 2;

const noWork = (): AdminUserWork => ({
  chairs: 0,
  papers: 0,
  accepted: 0,
  reviews: 0,
  overdue: 0,
});

const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
const name = (
  first: string | null,
  last: string | null,
  email: string | null,
) => [first, last].filter(Boolean).join(' ').trim() || email || '—';

type Stage =
  | 'upload'
  | 'screening'
  | 'needs_reviewers'
  | 'awaiting_response'
  | 'in_review'
  | 'overdue'
  | 'ready'
  | 'decided';

/**
 * Where a paper stands in review, the same stages as the chair's Peer Review list (the app's
 * src/data/platform.js paperStage).
 */
export function paperStage(
  outcome: string,
  active: readonly { status: string; dueAt: Date | null; submitted: boolean }[],
  target: number,
  today: string,
): Stage {
  if (!STAGE_OUTCOMES.includes(outcome)) {
    return 'decided';
  }
  if (outcome === 'upload_pending') {
    return 'upload';
  }
  if (outcome === 'no_decision') {
    return 'screening';
  }
  if (active.length === 0) {
    return 'needs_reviewers';
  }
  const done = active.filter((a) => a.submitted).length;
  if (done === active.length && done >= Math.min(target, active.length)) {
    return 'ready';
  }
  if (active.some((a) => !a.submitted && a.dueAt && day(a.dueAt)! < today)) {
    return 'overdue';
  }
  if (active.some((a) => a.status === 'assigned')) {
    return 'awaiting_response';
  }
  return 'in_review';
}

const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

/**
 * The super-admin console: platform numbers, every user, recent activity, and each conference's
 * review health. Replaces the console's direct reads of every table (src/data/platform.js).
 */
@Injectable()
export class AdminService {
  constructor(
    private readonly database: DatabaseService,
    private readonly audit: AuditService,
  ) {}

  /** "Platform activity": papers submitted and reviews sent per month of `year` (UTC), all conferences. */
  async monthlyActivity(year: number): Promise<MonthlyActivityResponse> {
    const db = this.database.db;
    const from = new Date(Date.UTC(year, 0, 1));
    const to = new Date(Date.UTC(year + 1, 0, 1));
    const month = (col: AnyColumn) =>
      sql<number>`extract(month from ${col} at time zone 'UTC')::int`;
    const papers = await db
      .select({ m: month(submissions.submittedAt), n: count() })
      .from(submissions)
      .where(
        and(
          ne(submissions.status, 'draft'),
          gte(submissions.submittedAt, from),
          lt(submissions.submittedAt, to),
        ),
      )
      .groupBy(sql`1`);
    const sent = await db
      .select({ m: month(reviews.submittedAt), n: count() })
      .from(reviews)
      .where(
        and(
          eq(reviews.status, 'submitted'),
          gte(reviews.submittedAt, from),
          lt(reviews.submittedAt, to),
        ),
      )
      .groupBy(sql`1`);
    const [first] = await db
      .select({
        y: sql<
          number | null
        >`extract(year from min(${submissions.submittedAt}))::int`,
      })
      .from(submissions);
    const now = new Date().getUTCFullYear();
    const start = Math.min(first?.y ?? now, now);
    const at = (rows: { m: number; n: number }[], m: number) =>
      Number(rows.find((r) => Number(r.m) === m)?.n ?? 0);
    return {
      year,
      years: Array.from({ length: now - start + 1 }, (_, i) => now - i),
      months: MONTHS.map((label, i) => ({
        month: label,
        submissions: at(papers, i + 1),
        reviews: at(sent, i + 1),
      })),
    };
  }

  /**
   * The dashboard's figures for the last `days` days, each with the period of the same length before it where a trend
   * makes sense: people, papers, reviews, emails, fees recorded (taxes included, by currency) and AI use.
   */
  async dashboard(days: number): Promise<AdminDashboardResponse> {
    const db = this.database.db;
    const now = Date.now();
    const from = new Date(now - days * 86_400_000);
    // Bound as text: a Date inside a raw sql`` fragment is not mapped to a timestamp by the driver.
    const fromAt = sql`${from.toISOString()}::timestamptz`;
    const beforeAt = sql`${new Date(now - 2 * days * 86_400_000).toISOString()}::timestamptz`;
    const n = sql<number>`count(*)::int`;
    const inPeriod = (col: AnyColumn) =>
      sql<number>`count(*) filter (where ${col} >= ${fromAt})::int`;
    const inBefore = (col: AnyColumn) =>
      sql<number>`count(*) filter (where ${col} >= ${beforeAt} and ${col} < ${fromAt})::int`;

    const [people] = await db
      .select({
        total: n,
        verified: sql<number>`count(*) filter (where ${users.emailVerifiedAt} is not null)::int`,
        suspended: sql<number>`count(*) filter (where ${users.status} = 'disabled')::int`,
        joined: inPeriod(users.createdAt),
        joinedBefore: inBefore(users.createdAt),
        signedIn: inPeriod(users.lastSignInAt),
      })
      .from(users);
    const [twoStep] = await db
      .select({ n })
      .from(userMfa)
      .where(sql`${userMfa.enabledAt} is not null`);
    const [papers] = await db
      .select({
        total: sql<number>`count(*) filter (where ${submissions.status} not in ('draft', 'withdrawn'))::int`,
        withdrawn: sql<number>`count(*) filter (where ${submissions.status} = 'withdrawn')::int`,
        drafts: sql<number>`count(*) filter (where ${submissions.status} = 'draft')::int`,
        now: inPeriod(submissions.submittedAt),
        before: inBefore(submissions.submittedAt),
      })
      .from(submissions)
      .innerJoin(conferences, eq(conferences.id, submissions.conferenceId))
      .where(sql`${conferences.status} <> 'deleted'`);
    const [sent] = await db
      .select({
        total: n,
        now: inPeriod(reviews.submittedAt),
        before: inBefore(reviews.submittedAt),
        due: sql<number>`count(*) filter (where ${reviews.submittedAt} >= ${fromAt} and ${reviewAssignments.dueAt} is not null)::int`,
        onTime: sql<number>`count(*) filter (where ${reviews.submittedAt} >= ${fromAt} and ${reviews.submittedAt} <= ${reviewAssignments.dueAt})::int`,
      })
      .from(reviews)
      .innerJoin(
        reviewAssignments,
        eq(reviewAssignments.id, reviews.assignmentId),
      )
      .where(eq(reviews.status, 'submitted'));
    const emails = await db
      .select({ status: emailLog.status, n })
      .from(emailLog)
      .where(gte(emailLog.createdAt, from))
      .groupBy(emailLog.status);
    const of = (rows: { status: string; n: number }[], status: string) =>
      rows.find((r) => r.status === status)?.n ?? 0;

    // Fees: each payment's total (fee + its taxes), in its own currency (else the conference's).
    const fromDay = from.toISOString().slice(0, 10);
    const today = new Date(now).toISOString().slice(0, 10);
    const paid = await db
      .select({
        conferenceId: conferenceParticipants.conferenceId,
        amount: conferenceParticipants.amount,
        currency: sql<string>`coalesce(${conferenceParticipants.currency}, ${conferences.currency}, 'USD')`,
        taxes: conferenceParticipants.taxes,
        paidOn: conferenceParticipants.paidOn,
      })
      .from(conferenceParticipants)
      .innerJoin(
        conferences,
        eq(conferences.id, conferenceParticipants.conferenceId),
      )
      .where(
        and(
          eq(conferenceParticipants.payment, 'paid'),
          gte(conferenceParticipants.paidOn, fromDay),
          sql`${conferences.status} <> 'deleted'`,
        ),
      );
    const byCurrency = new Map<string, { total: number; payments: number }>();
    for (const p of paid) {
      const c = p.currency.toUpperCase();
      const sum = byCurrency.get(c) ?? { total: 0, payments: 0 };
      sum.total += totalOf(p.amount ?? 0, (p.taxes ?? []) as TaxValue[]);
      sum.payments += 1;
      byCurrency.set(c, sum);
    }

    const [ai] = await db
      .select({
        cost: sql<string>`coalesce(sum(${aiUsage.costUsd}), 0)::text`,
        requests: n,
        failed: sql<number>`count(*) filter (where ${aiUsage.status} <> 'ok')::int`,
      })
      .from(aiUsage)
      .where(gte(aiUsage.createdAt, from));

    const totalPapers = papers?.total ?? 0;
    return {
      days,
      users: {
        total: people?.total ?? 0,
        verified: people?.verified ?? 0,
        suspended: people?.suspended ?? 0,
        joined: { now: people?.joined ?? 0, before: people?.joinedBefore ?? 0 },
        signedIn: people?.signedIn ?? 0,
        twoStepOn: twoStep?.n ?? 0,
      },
      papers: {
        total: totalPapers,
        withdrawn: papers?.withdrawn ?? 0,
        drafts: papers?.drafts ?? 0,
        submitted: { now: papers?.now ?? 0, before: papers?.before ?? 0 },
      },
      reviews: {
        total: sent?.total ?? 0,
        submitted: { now: sent?.now ?? 0, before: sent?.before ?? 0 },
        onTimePercent: sent?.due
          ? Math.round(((sent.onTime ?? 0) / sent.due) * 100)
          : null,
        perPaper: totalPapers
          ? Math.round(((sent?.total ?? 0) / totalPapers) * 10) / 10
          : 0,
      },
      emails: {
        sent: of(emails, 'sent'),
        failed: of(emails, 'failed'),
        waiting: of(emails, 'queued') + of(emails, 'sending'),
      },
      fees: {
        byCurrency: [...byCurrency]
          .map(([currency, v]) => ({
            currency,
            total: Math.round(v.total * 100) / 100,
            payments: v.payments,
          }))
          .sort((a, b) => b.payments - a.payments),
        conferences: new Set(paid.map((p) => p.conferenceId)).size,
        today: paid.filter((p) => p.paidOn === today).length,
      },
      ai: {
        costUsd: Math.round(Number(ai?.cost ?? 0) * 100) / 100,
        requests: ai?.requests ?? 0,
        failed: ai?.failed ?? 0,
      },
    };
  }

  async stats(): Promise<AdminStatsResponse> {
    const db = this.database.db;
    const count = sql<number>`count(*)::int`;
    const byStatus = await db
      .select({ status: conferences.status, n: count })
      .from(conferences)
      .groupBy(conferences.status);
    const papers = await db
      .select({ status: submissions.status, n: count })
      .from(submissions)
      .innerJoin(conferences, eq(conferences.id, submissions.conferenceId))
      .where(sql`${conferences.status} <> 'deleted'`)
      .groupBy(submissions.status);
    const [people] = await db
      .select({
        total: count,
        disabled: sql<number>`count(*) filter (where ${users.status} = 'disabled')::int`,
        superAdmins: sql<number>`count(*) filter (where ${users.isSuperAdmin})::int`,
        newThisWeek: sql<number>`count(*) filter (where ${users.createdAt} > now() - interval '7 days')::int`,
      })
      .from(users);
    const [reviewCount] = await db
      .select({ n: count })
      .from(reviews)
      .where(eq(reviews.status, 'submitted'));
    const [deletions] = await db
      .select({ n: count })
      .from(conferenceDeletionRequests)
      .where(eq(conferenceDeletionRequests.status, 'pending'));
    const emails = await db
      .select({ status: emailLog.status, n: count })
      .from(emailLog)
      .where(sql`${emailLog.createdAt} > now() - interval '7 days'`)
      .groupBy(emailLog.status);
    const of = (rows: { status: string; n: number }[], status: string) =>
      rows.find((r) => r.status === status)?.n ?? 0;
    return {
      conferences: {
        pendingApproval: of(byStatus, 'pending_approval'),
        active: of(byStatus, 'active'),
        archived: of(byStatus, 'archived'),
        rejected: of(byStatus, 'rejected'),
        deleted: of(byStatus, 'deleted'),
        pendingDeletion: deletions?.n ?? 0,
      },
      papers: {
        submitted: of(papers, 'submitted'),
        withdrawn: of(papers, 'withdrawn'),
        drafts: of(papers, 'draft'),
      },
      users: {
        total: people?.total ?? 0,
        disabled: people?.disabled ?? 0,
        superAdmins: people?.superAdmins ?? 0,
        newThisWeek: people?.newThisWeek ?? 0,
      },
      reviewsSubmitted: reviewCount?.n ?? 0,
      emailsLastWeek: {
        sent: of(emails, 'sent'),
        queued: of(emails, 'queued') + of(emails, 'sending'),
        failed: of(emails, 'failed'),
      },
    };
  }

  /** Everyone with an account, newest first, with the roles their memberships and papers give them. */
  async users(query: UsersQuery): Promise<AdminUserPage> {
    const db = this.database.db;
    const limit = query.limit ?? 50;
    const order = keyset(
      users.createdAt,
      users.id,
      decodeCursor(query.cursor),
      'newest-first',
    );
    const search = query.search?.trim();
    const like = search ? `%${search.replace(/[%_\\]/g, '\\$&')}%` : undefined;
    const rows = await db
      .select({
        id: users.id,
        email: users.email,
        status: users.status,
        isSuperAdmin: users.isSuperAdmin,
        createdAt: users.createdAt,
        lastSignInAt: users.lastSignInAt,
        emailVerifiedAt: users.emailVerifiedAt,
        firstName: profiles.firstName,
        lastName: profiles.lastName,
        affiliation: profiles.affiliation,
        country: profiles.country,
        photoPath: profiles.photoPath,
        mfa: sql<boolean>`${userMfa.enabledAt} is not null`,
      })
      .from(users)
      .leftJoin(profiles, eq(profiles.id, users.id))
      .leftJoin(userMfa, eq(userMfa.userId, users.id))
      .where(
        and(
          ...this.userFilters(query),
          like
            ? or(
                ilike(users.email, like),
                ilike(
                  sql`${profiles.firstName} || ' ' || ${profiles.lastName}`,
                  like,
                ),
                ilike(profiles.affiliation, like),
              )
            : undefined,
          order.where,
        ),
      )
      .orderBy(...order.orderBy)
      .limit(limit + 1);
    const result = page(rows, limit, (u) => ({ at: u.createdAt, id: u.id }));
    const ids = result.data.map((u) => u.id);
    const [roles, work] =
      ids.length > 0
        ? await Promise.all([this.rolesOf(ids), this.workOf(ids)])
        : [new Map<string, string[]>(), new Map<string, AdminUserWork>()];
    return {
      data: result.data.map((u) => ({
        id: u.id,
        name: name(u.firstName, u.lastName, u.email),
        email: u.email,
        affiliation: u.affiliation,
        country: u.country,
        roles: [
          ...(u.isSuperAdmin ? ['super_admin'] : []),
          ...(roles.get(u.id) ?? []),
        ],
        status: u.status,
        emailVerified: u.emailVerifiedAt !== null,
        twoStepOn: u.mfa,
        createdAt: u.createdAt.toISOString(),
        lastSignInAt: u.lastSignInAt?.toISOString() ?? null,
        photoPath: u.photoPath,
        work: work.get(u.id) ?? noWork(),
      })),
      nextCursor: result.nextCursor,
    };
  }

  /** One account: what the users list shows, plus their conferences and recent activity. */
  async user(id: string): Promise<AdminUserDetailResponse> {
    const summary = await this.userSummary(id);
    const db = this.database.db;
    const memberships = await db
      .select({
        id: conferences.id,
        slug: conferences.slug,
        acronym: conferences.acronym,
        title: conferences.title,
        status: conferences.status,
        role: conferenceMembers.role,
      })
      .from(conferenceMembers)
      .innerJoin(
        conferences,
        eq(conferences.id, conferenceMembers.conferenceId),
      )
      .where(
        and(
          eq(conferenceMembers.userId, id),
          eq(conferenceMembers.status, 'active'),
        ),
      )
      .orderBy(asc(conferences.acronym));
    const authored = await db
      .select({
        id: conferences.id,
        slug: conferences.slug,
        acronym: conferences.acronym,
        title: conferences.title,
        status: conferences.status,
        papers: sql<number>`count(distinct ${submissions.id})::int`,
      })
      .from(submissions)
      .innerJoin(conferences, eq(conferences.id, submissions.conferenceId))
      .leftJoin(
        submissionAuthors,
        eq(submissionAuthors.submissionId, submissions.id),
      )
      .where(
        or(eq(submissions.submitterId, id), eq(submissionAuthors.userId, id)),
      )
      .groupBy(conferences.id)
      .orderBy(asc(conferences.acronym));
    const byConference = new Map<
      string,
      AdminUserDetailResponse['conferences'][number]
    >();
    const entry = (c: {
      id: string;
      slug: string;
      acronym: string;
      title: string;
      status: string;
    }) => {
      let e = byConference.get(c.id);
      if (!e) {
        e = {
          id: c.id,
          slug: c.slug,
          acronym: c.acronym,
          title: c.title,
          status: c.status,
          roles: [],
          papers: 0,
        };
        byConference.set(c.id, e);
      }
      return e;
    };
    for (const m of memberships) {
      const role = m.role === 'track_chair' ? 'chair' : m.role;
      const e = entry(m);
      if (!e.roles.includes(role)) e.roles.push(role);
    }
    for (const a of authored) {
      const e = entry(a);
      e.roles.push('author');
      e.papers = a.papers;
    }
    const activity = await this.activity({ actorId: id, limit: 20 });
    return Object.assign({}, summary, {
      conferences: [...byConference.values()],
      recentActivity: activity.data,
    });
  }

  /**
   * Suspends (status disabled: every session ends, signing in is refused) or reactivates an
   * account. A super admin can't suspend themself or another super admin.
   */
  async setUserStatus(
    admin: AuthUser,
    id: string,
    status: 'active' | 'disabled',
    reason: string | undefined,
    client: ClientInfo,
  ): Promise<AdminUserResponse> {
    await this.database.transaction(async (tx) => {
      const [target] = await tx
        .select({
          id: users.id,
          status: users.status,
          isSuperAdmin: users.isSuperAdmin,
        })
        .from(users)
        .where(eq(users.id, id))
        .for('update');
      if (!target) {
        throw AppException.notFound('User');
      }
      if (
        status === 'disabled' &&
        (target.id === admin.id || target.isSuperAdmin)
      ) {
        throw new AppException(
          HttpStatus.UNPROCESSABLE_ENTITY,
          ErrorCode.BUSINESS_RULE,
          target.id === admin.id
            ? "You can't suspend your own account."
            : "A super admin's account can't be suspended here.",
        );
      }
      if (target.status === status) {
        return;
      }
      if (target.status === 'deleted' && status === 'disabled') {
        throw AppException.businessRule(
          'This account was deleted by its owner. Restore it first if it should be suspended.',
        );
      }
      await tx.update(users).set({ status }).where(eq(users.id, id));
      if (status === 'disabled') {
        await tx
          .update(sessions)
          .set({ revokedAt: new Date(), revokedReason: 'suspended' })
          .where(and(eq(sessions.userId, id), isNull(sessions.revokedAt)));
      }
      await this.audit.record(
        {
          action:
            status === 'disabled'
              ? 'admin.user_suspended'
              : target.status === 'deleted'
                ? 'admin.user_restored'
                : 'admin.user_reactivated',
          actorId: admin.id,
          entityType: 'user',
          entityId: id,
          client,
          data: reason ? { reason } : {},
        },
        tx,
      );
    });
    return this.userSummary(id);
  }

  private async userSummary(id: string): Promise<AdminUserResponse> {
    const [u] = await this.database.db
      .select({
        id: users.id,
        email: users.email,
        status: users.status,
        isSuperAdmin: users.isSuperAdmin,
        createdAt: users.createdAt,
        lastSignInAt: users.lastSignInAt,
        emailVerifiedAt: users.emailVerifiedAt,
        firstName: profiles.firstName,
        lastName: profiles.lastName,
        affiliation: profiles.affiliation,
        country: profiles.country,
        photoPath: profiles.photoPath,
        mfa: sql<boolean>`${userMfa.enabledAt} is not null`,
      })
      .from(users)
      .leftJoin(profiles, eq(profiles.id, users.id))
      .leftJoin(userMfa, eq(userMfa.userId, users.id))
      .where(eq(users.id, id));
    if (!u) {
      throw AppException.notFound('User');
    }
    const [roleMap, work] = await Promise.all([
      this.rolesOf([id]),
      this.workOf([id]),
    ]);
    const roles = roleMap.get(id) ?? [];
    return {
      id: u.id,
      name: name(u.firstName, u.lastName, u.email),
      email: u.email,
      affiliation: u.affiliation,
      country: u.country,
      roles: [...(u.isSuperAdmin ? ['super_admin'] : []), ...roles],
      status: u.status,
      emailVerified: u.emailVerifiedAt !== null,
      twoStepOn: u.mfa,
      createdAt: u.createdAt.toISOString(),
      lastSignInAt: u.lastSignInAt?.toISOString() ?? null,
      photoPath: u.photoPath,
      work: work.get(id) ?? noWork(),
    };
  }

  /** The users list's filters, as SQL conditions on `users`. */
  private userFilters(query: UsersQuery) {
    const isChair = sql`exists (select 1 from ${conferenceMembers} m where m.user_id = ${users.id} and m.status = 'active' and m.role in ('chair', 'track_chair'))`;
    const isReviewer = sql`exists (select 1 from ${conferenceMembers} m where m.user_id = ${users.id} and m.status = 'active' and m.role = 'reviewer')`;
    const isAuthor = sql`(exists (select 1 from ${submissions} s where s.submitter_id = ${users.id}) or exists (select 1 from ${submissionAuthors} a where a.user_id = ${users.id}))`;
    const role = {
      chair: isChair,
      reviewer: isReviewer,
      author: isAuthor,
    } as const;
    const ago = (days: number) => new Date(Date.now() - days * 86_400_000);
    const lastSeen = {
      week: gte(users.lastSignInAt, ago(7)),
      quiet30: or(isNull(users.lastSignInAt), lt(users.lastSignInAt, ago(30))),
      quiet90: or(isNull(users.lastSignInAt), lt(users.lastSignInAt, ago(90))),
      never: isNull(users.lastSignInAt),
    } as const;
    const state = {
      active: and(
        eq(users.status, 'active'),
        sql`${users.emailVerifiedAt} is not null`,
      ),
      unverified: and(
        eq(users.status, 'active'),
        isNull(users.emailVerifiedAt),
      ),
      suspended: eq(users.status, 'disabled'),
      deleted: eq(users.status, 'deleted'),
    } as const;
    return [
      // Admins are listed on the Admins page, not here.
      eq(users.isSuperAdmin, false),
      query.role ? role[query.role] : undefined,
      query.state ? state[query.state] : undefined,
      query.joinedDays
        ? gte(
            users.createdAt,
            new Date(Date.now() - query.joinedDays * 86_400_000),
          )
        : undefined,
      query.joinedFrom
        ? gte(users.createdAt, startOfDay(query.joinedFrom))
        : undefined,
      query.joinedTo
        ? lt(users.createdAt, dayAfter(query.joinedTo))
        : undefined,
      query.lastSeen ? lastSeen[query.lastSeen] : undefined,
    ];
  }

  /** The counts above the users list: everyone, new this week, each role, and the account states. */
  async usersSummary(): Promise<AdminUsersSummary> {
    const db = this.database.db;
    const weekAgo = new Date(Date.now() - 7 * 86_400_000).toISOString();
    const yearAgo = new Date(Date.now() - 365 * 86_400_000).toISOString();
    const [u] = await db
      .select({
        total: sql<number>`count(*)::int`,
        joinedWeek: sql<number>`count(*) filter (where ${users.createdAt} >= ${weekAgo}::timestamptz)::int`,
        unverified: sql<number>`count(*) filter (where ${users.status} = 'active' and ${users.emailVerifiedAt} is null)::int`,
        suspended: sql<number>`count(*) filter (where ${users.status} = 'disabled')::int`,
      })
      .from(users)
      .where(eq(users.isSuperAdmin, false));
    const [m] = await db
      .select({
        chairs: sql<number>`count(distinct ${conferenceMembers.userId}) filter (where ${conferenceMembers.role} in ('chair', 'track_chair'))::int`,
        reviewers: sql<number>`count(distinct ${conferenceMembers.userId}) filter (where ${conferenceMembers.role} = 'reviewer')::int`,
      })
      .from(conferenceMembers)
      .innerJoin(users, eq(users.id, conferenceMembers.userId))
      .where(
        and(
          eq(conferenceMembers.status, 'active'),
          eq(users.isSuperAdmin, false),
        ),
      );
    const [r] = await db
      .select({
        n: sql<number>`count(distinct ${reviewAssignments.reviewerId})::int`,
      })
      .from(reviewAssignments)
      .innerJoin(reviews, eq(reviews.assignmentId, reviewAssignments.id))
      .innerJoin(users, eq(users.id, reviewAssignments.reviewerId))
      .where(
        and(
          eq(users.isSuperAdmin, false),
          eq(reviews.status, 'submitted'),
          gte(reviews.submittedAt, sql`${yearAgo}::timestamptz`),
        ),
      );
    const [a] = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from (select submitter_id as id from ${submissions} union select user_id from ${submissionAuthors} where user_id is not null) x join ${users} u on u.id = x.id and not u.is_super_admin`,
    );
    return {
      total: u?.total ?? 0,
      joinedWeek: u?.joinedWeek ?? 0,
      chairs: m?.chairs ?? 0,
      reviewers: m?.reviewers ?? 0,
      activeReviewers: r?.n ?? 0,
      authors: Number(a?.n ?? 0),
      unverified: u?.unverified ?? 0,
      suspended: u?.suspended ?? 0,
    };
  }

  /** What each person does: conferences chaired, papers (and accepted), reviews handed in and overdue. */
  private async workOf(userIds: string[]): Promise<Map<string, AdminUserWork>> {
    const db = this.database.db;
    const out = new Map<string, AdminUserWork>();
    const of = (id: string) => {
      let w = out.get(id);
      if (!w) {
        w = noWork();
        out.set(id, w);
      }
      return w;
    };
    const chairs = await db
      .select({
        id: conferenceMembers.userId,
        n: sql<number>`count(distinct ${conferenceMembers.conferenceId})::int`,
      })
      .from(conferenceMembers)
      .innerJoin(
        conferences,
        eq(conferences.id, conferenceMembers.conferenceId),
      )
      .where(
        and(
          inArray(conferenceMembers.userId, userIds),
          eq(conferenceMembers.status, 'active'),
          inArray(conferenceMembers.role, ['chair', 'track_chair']),
          ne(conferences.status, 'deleted'),
        ),
      )
      .groupBy(conferenceMembers.userId);
    for (const c of chairs) {
      if (c.id) {
        of(c.id).chairs = c.n;
      }
    }
    const papers = await db.execute<{
      id: string;
      papers: number;
      accepted: number;
    }>(sql`
      select x.uid as id, count(distinct s.id)::int as papers,
        count(distinct s.id) filter (where s.status = 'submitted' and s.outcome in ('accept', 'registered'))::int as accepted
      from (
        select id as sid, submitter_id as uid from ${submissions} where submitter_id in ${userIds}
        union select submission_id, user_id from ${submissionAuthors} where user_id in ${userIds}
      ) x join ${submissions} s on s.id = x.sid
      where s.status <> 'draft'
      group by x.uid`);
    for (const p of papers) {
      Object.assign(of(p.id), {
        papers: Number(p.papers),
        accepted: Number(p.accepted),
      });
    }
    const assigned = await db
      .select({
        id: reviewAssignments.reviewerId,
        done: sql<number>`count(*) filter (where ${reviewAssignments.status} = 'submitted')::int`,
        overdue: sql<number>`count(*) filter (where ${reviewAssignments.status} in ('assigned', 'accepted') and ${reviewAssignments.dueAt} < now())::int`,
      })
      .from(reviewAssignments)
      .where(inArray(reviewAssignments.reviewerId, userIds))
      .groupBy(reviewAssignments.reviewerId);
    for (const r of assigned) {
      Object.assign(of(r.id), { reviews: r.done, overdue: r.overdue });
    }
    return out;
  }

  /** Chair / reviewer / cfp manager from active memberships, author from papers. */
  private async rolesOf(userIds: string[]): Promise<Map<string, string[]>> {
    const db = this.database.db;
    const members = await db
      .selectDistinct({
        userId: conferenceMembers.userId,
        role: conferenceMembers.role,
      })
      .from(conferenceMembers)
      .where(
        and(
          inArray(conferenceMembers.userId, userIds),
          eq(conferenceMembers.status, 'active'),
        ),
      );
    const authors = await db
      .selectDistinct({ userId: submissions.submitterId })
      .from(submissions)
      .where(inArray(submissions.submitterId, userIds))
      .union(
        db
          .selectDistinct({ userId: sql<string>`${submissionAuthors.userId}` })
          .from(submissionAuthors)
          .where(inArray(submissionAuthors.userId, userIds)),
      );
    const out = new Map<string, Set<string>>();
    const add = (id: string | null, role: string) => {
      if (id) {
        out.set(id, (out.get(id) ?? new Set()).add(role));
      }
    };
    for (const m of members) {
      add(m.userId, m.role === 'track_chair' ? 'chair' : m.role);
    }
    for (const a of authors) {
      add(a.userId, 'author');
    }
    const order = ['chair', 'cfp_manager', 'reviewer', 'author'];
    return new Map(
      [...out.entries()].map(([id, set]) => [
        id,
        order.filter((r) => set.has(r)),
      ]),
    );
  }

  /** What happened on the platform, newest first (from the audit log). */
  async activity(query: ActivityQuery): Promise<ActivityPage> {
    const limit = query.limit ?? 50;
    const rows = await this.database.db
      .select({
        id: auditLog.id,
        occurredAt: auditLog.occurredAt,
        action: auditLog.action,
        entityType: auditLog.entityType,
        entityId: auditLog.entityId,
        data: auditLog.data,
        actorId: auditLog.actorId,
        actorEmail: users.email,
        firstName: profiles.firstName,
        lastName: profiles.lastName,
      })
      .from(auditLog)
      .leftJoin(users, eq(users.id, auditLog.actorId))
      .leftJoin(profiles, eq(profiles.id, auditLog.actorId))
      .where(
        and(
          query.before ? lt(auditLog.id, query.before) : undefined,
          query.action
            ? sql`${auditLog.action} like ${`${query.action}%`}`
            : undefined,
          query.actorId ? eq(auditLog.actorId, query.actorId) : undefined,
          query.entityId ? eq(auditLog.entityId, query.entityId) : undefined,
          query.from
            ? gte(auditLog.occurredAt, new Date(`${query.from}T00:00:00Z`))
            : undefined,
          query.to
            ? lt(
                auditLog.occurredAt,
                new Date(
                  new Date(`${query.to}T00:00:00Z`).getTime() + 86_400_000,
                ),
              )
            : undefined,
          query.q?.trim()
            ? sql`(${auditLog.action} || ' ' || ${auditLog.data}::text || ' ' || coalesce(${users.email}, '') || ' ' || coalesce(${profiles.firstName}, '') || ' ' || coalesce(${profiles.lastName}, '')) ilike ${`%${query.q.trim().replace(/[%_\\]/g, '\\$&')}%`}`
            : undefined,
        ),
      )
      .orderBy(desc(auditLog.id))
      .limit(limit + 1);
    const data = rows.slice(0, limit);
    return {
      data: data.map((r) => ({
        id: r.id,
        occurredAt: r.occurredAt.toISOString(),
        action: r.action,
        entityType: r.entityType,
        entityId: r.entityId,
        actor: r.actorId
          ? {
              id: r.actorId,
              name: name(r.firstName, r.lastName, r.actorEmail),
              email: r.actorEmail,
            }
          : null,
        data: r.data as Record<string, unknown>,
      })),
      nextBefore: rows.length > limit ? (data.at(-1)?.id ?? null) : null,
    };
  }

  /** A conference's papers with where each stands in review and who reviews it. */
  /** The conference's acronym and how many reviewers a paper wants. */
  private async paperContext(
    conferenceId: string,
  ): Promise<{ acronym: string; target: number }> {
    const [conference] = await this.database.db
      .select({
        acronym: conferences.acronym,
        settings: conferences.settings,
      })
      .from(conferences)
      .where(eq(conferences.id, conferenceId));
    if (!conference) {
      throw AppException.notFound('The conference');
    }
    const settings = conference.settings as Record<string, unknown>;
    return {
      acronym: conference.acronym,
      target:
        typeof settings.reviewersPerPaper === 'number' &&
        settings.reviewersPerPaper > 0
          ? settings.reviewersPerPaper
          : DEFAULT_REVIEWERS_PER_PAPER,
    };
  }

  /**
   * Every paper of the conference without its authors and reviewer names: what the page's
   * figures and the table's sort need. Two plain queries, whatever the number of papers.
   */
  private async paperIndex(
    conferenceId: string,
  ): Promise<{ acronym: string; target: number; rows: IndexPaper[] }> {
    const { acronym, target } = await this.paperContext(conferenceId);
    const db = this.database.db;
    const papers = await db
      .select({
        id: submissions.id,
        paperNo: submissions.paperNo,
        status: submissions.status,
        outcome: submissions.outcome,
        submittedAt: submissions.submittedAt,
        decision: decisionTypes.label,
      })
      .from(submissions)
      .leftJoin(decisionTypes, eq(decisionTypes.id, submissions.decisionTypeId))
      .where(eq(submissions.conferenceId, conferenceId));
    const assignments = await db
      .select({
        submissionId: reviewAssignments.submissionId,
        status: reviewAssignments.status,
        dueAt: reviewAssignments.dueAt,
        reviewStatus: reviews.status,
        score: reviews.score,
      })
      .from(reviewAssignments)
      .innerJoin(
        submissions,
        eq(submissions.id, reviewAssignments.submissionId),
      )
      .leftJoin(reviews, eq(reviews.assignmentId, reviewAssignments.id))
      .where(eq(submissions.conferenceId, conferenceId));
    const bySubmission = new Map<string, typeof assignments>();
    for (const a of assignments) {
      if (a.status === 'declined' || a.status === 'removed') {
        continue;
      }
      const list = bySubmission.get(a.submissionId) ?? [];
      list.push(a);
      bySubmission.set(a.submissionId, list);
    }
    const today = new Date().toISOString().slice(0, 10);
    const rows = papers.map((p): IndexPaper => {
      const active = (bySubmission.get(p.id) ?? []).map((a) => ({
        status: a.status,
        dueAt: a.dueAt,
        submitted: a.reviewStatus === 'submitted',
        score: a.score,
      }));
      const scores = active
        .filter((a) => a.submitted && typeof a.score === 'number')
        .map((a) => a.score!);
      return {
        id: p.id,
        paperNo: p.paperNo,
        status: p.status,
        decision: STAGE_OUTCOMES.includes(p.outcome)
          ? null
          : (p.decision ?? p.outcome),
        submittedAt: p.submittedAt,
        stage:
          p.status === 'submitted'
            ? paperStage(p.outcome, active, target, today)
            : null,
        reviewersWanted: target,
        reviewsIn: scores.length,
        averageScore:
          scores.length > 0
            ? Math.round(
                (scores.reduce((a, b) => a + b, 0) / scores.length) * 10,
              ) / 10
            : null,
        active,
      };
    });
    return { acronym, target, rows };
  }

  /** The counts on a conference's page (over every paper). */
  async paperHealth(conferenceId: string): Promise<AdminReviewHealthResponse> {
    const { rows } = await this.paperIndex(conferenceId);
    return reviewHealthOf(rows, new Date().toISOString().slice(0, 10));
  }

  /** One page of a conference's submitted papers; authors and reviewers are read for these rows only. */
  async paperPage(
    conferenceId: string,
    query: AdminPapersQuery,
  ): Promise<AdminPaperPage> {
    const { acronym, target, rows } = await this.paperIndex(conferenceId);
    const sort = query.sort ?? 'submitted';
    const matches = sortPapers(
      rows.filter(
        (p) => p.stage !== null && (!query.stage || p.stage === query.stage),
      ),
      sort,
      query.dir ?? defaultPaperDir(sort),
    );
    const offset = query.offset ?? 0;
    const ids = matches
      .slice(offset, offset + (query.limit ?? 50))
      .map((p) => p.id);
    const full = await this.hydratePapers(conferenceId, acronym, target, ids);
    const byId = new Map(full.map((p) => [p.id, p]));
    return {
      rows: ids.map((id) => byId.get(id)!),
      total: matches.length,
    };
  }

  /** One paper with its authors and reviewers (the paper page). */
  async onePaper(
    conferenceId: string,
    submissionId: string,
  ): Promise<AdminPaperResponse> {
    const { acronym, target } = await this.paperContext(conferenceId);
    const [paper] = await this.hydratePapers(conferenceId, acronym, target, [
      submissionId,
    ]);
    if (!paper) {
      throw AppException.notFound('The paper');
    }
    return paper;
  }

  /** The papers with the given ids, with their authors and reviewers. */
  private async hydratePapers(
    conferenceId: string,
    acronym: string,
    target: number,
    wanted: string[],
  ): Promise<AdminPaperResponse[]> {
    if (wanted.length === 0) {
      return [];
    }
    const db = this.database.db;
    const conference = { acronym };
    const papers = await db
      .select({
        id: submissions.id,
        paperNo: submissions.paperNo,
        title: submissions.title,
        status: submissions.status,
        outcome: submissions.outcome,
        notifiedOutcome: submissions.notifiedOutcome,
        details: submissions.details,
        submittedAt: submissions.submittedAt,
        updatedAt: submissions.updatedAt,
        decision: decisionTypes.label,
      })
      .from(submissions)
      .leftJoin(decisionTypes, eq(decisionTypes.id, submissions.decisionTypeId))
      .where(
        and(
          eq(submissions.conferenceId, conferenceId),
          inArray(submissions.id, wanted),
        ),
      )
      .orderBy(asc(submissions.paperNo));
    if (papers.length === 0) {
      return [];
    }
    const ids = papers.map((p) => p.id);
    const assignments = await db
      .select({
        submissionId: reviewAssignments.submissionId,
        status: reviewAssignments.status,
        dueAt: reviewAssignments.dueAt,
        assignedAt: reviewAssignments.assignedAt,
        assignedBy: reviewAssignments.assignedBy,
        declineReason: reviewAssignments.declineReason,
        reviewerId: reviewAssignments.reviewerId,
        email: users.email,
        firstName: profiles.firstName,
        lastName: profiles.lastName,
        reviewStatus: reviews.status,
        score: reviews.score,
        recommendation: reviews.recommendation,
        reviewSubmittedAt: reviews.submittedAt,
      })
      .from(reviewAssignments)
      .innerJoin(users, eq(users.id, reviewAssignments.reviewerId))
      .leftJoin(profiles, eq(profiles.id, reviewAssignments.reviewerId))
      .leftJoin(reviews, eq(reviews.assignmentId, reviewAssignments.id))
      .where(inArray(reviewAssignments.submissionId, ids))
      .orderBy(asc(reviewAssignments.assignedAt));
    const authors = await db
      .select({
        submissionId: submissionAuthors.submissionId,
        name: submissionAuthors.name,
        email: submissionAuthors.email,
        affiliation: submissionAuthors.affiliation,
        corresponding: submissionAuthors.isCorresponding,
      })
      .from(submissionAuthors)
      .where(inArray(submissionAuthors.submissionId, ids))
      .orderBy(asc(submissionAuthors.position));

    const today = new Date().toISOString().slice(0, 10);
    return papers.map((p) => {
      const mine = assignments.filter((a) => a.submissionId === p.id);
      const active = mine.filter(
        (a) => a.status !== 'declined' && a.status !== 'removed',
      );
      const scores = active
        .filter(
          (a) => a.reviewStatus === 'submitted' && typeof a.score === 'number',
        )
        .map((a) => a.score!);
      const details = p.details as Record<string, unknown>;
      return {
        id: p.id,
        paperId: paperId(conference.acronym, p.paperNo),
        title: p.title,
        status: p.status,
        outcome: p.outcome,
        notifiedOutcome: p.notifiedOutcome,
        decision: STAGE_OUTCOMES.includes(p.outcome)
          ? null
          : (p.decision ?? p.outcome),
        track: typeof details.track === 'string' ? details.track : null,
        stage:
          p.status === 'submitted'
            ? paperStage(
                p.outcome,
                active.map((a) => ({
                  status: a.status,
                  dueAt: a.dueAt,
                  submitted: a.reviewStatus === 'submitted',
                })),
                target,
                today,
              )
            : null,
        reviewersWanted: target,
        reviewsIn: scores.length,
        averageScore:
          scores.length > 0
            ? Math.round(
                (scores.reduce((a, b) => a + b, 0) / scores.length) * 10,
              ) / 10
            : null,
        split:
          scores.length > 1 && Math.max(...scores) - Math.min(...scores) >= 2,
        authors: authors
          .filter((a) => a.submissionId === p.id)
          .map((a) => ({
            name: a.name,
            email: a.email,
            affiliation: a.affiliation,
            corresponding: a.corresponding,
          })),
        reviewers: mine.map((a) => ({
          userId: a.reviewerId,
          name: name(a.firstName, a.lastName, a.email),
          status: a.status,
          byChair: a.assignedBy === null,
          dueAt: a.dueAt?.toISOString() ?? null,
          assignedAt: a.assignedAt.toISOString(),
          declineReason: a.declineReason,
          reviewStatus: a.reviewStatus,
          score: a.reviewStatus === 'submitted' ? a.score : null,
          recommendation:
            a.reviewStatus === 'submitted' ? a.recommendation : null,
          submittedAt: a.reviewSubmittedAt?.toISOString() ?? null,
        })),
        submittedAt: p.submittedAt.toISOString(),
        updatedAt: p.updatedAt.toISOString(),
      };
    });
  }
}
