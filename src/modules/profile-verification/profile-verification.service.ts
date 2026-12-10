import { Injectable } from '@nestjs/common';
import {
  and,
  asc,
  desc,
  eq,
  gte,
  ilike,
  inArray,
  lt,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { dayAfter, startOfDay } from '../../core/http/date-range.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { AuthUser } from '../../core/auth/auth-user.js';
import { DatabaseService } from '../../core/database/database.service.js';
import type { Executor } from '../../core/database/database.types.js';
import {
  profileDetails,
  profiles,
  profileVerifications,
  users,
} from '../../core/database/schema/index.js';
import {
  EmailQueueService,
  type WrittenEmail,
} from '../../core/email/email-queue.service.js';
import { EmailRecipientsService } from '../../core/email/email-recipients.service.js';
import { escapeHtml, firstName } from '../../core/email/email-render.js';
import { AppException } from '../../core/errors/app.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { NotificationsService } from '../../core/notifications/notifications.service.js';
import type {
  MyVerificationResponse,
  RejectVerificationDto,
  RequestVerificationDto,
  VerificationPageResponse,
  VerificationResponse,
  VerificationRowsQuery,
} from './dto/profile-verification.dto.js';

const record = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/**
 * "Verify my profile": the member asks, the Super Admin approves (green tick on the profile) or
 * rejects with a reason. The member is emailed either way.
 */
@Injectable()
export class ProfileVerificationService {
  constructor(
    private readonly database: DatabaseService,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService,
    private readonly emailQueue: EmailQueueService,
    private readonly recipients: EmailRecipientsService,
  ) {}

  /** Where the member's own request stands. An approval stays; otherwise the latest request counts. */
  mine(user: AuthUser): Promise<MyVerificationResponse> {
    return this.statusOf(this.database.db, user.id);
  }

  async statusOf(
    executor: Executor,
    userId: string,
  ): Promise<MyVerificationResponse> {
    const rows = await executor
      .select()
      .from(profileVerifications)
      .where(
        and(
          eq(profileVerifications.userId, userId),
          inArray(profileVerifications.status, [
            'pending',
            'approved',
            'rejected',
          ]),
        ),
      )
      .orderBy(desc(profileVerifications.createdAt));
    const row = rows.find((r) => r.status === 'approved') ?? rows[0];
    if (!row) {
      return {
        status: 'none',
        requestedAt: null,
        resolvedAt: null,
        reason: null,
      };
    }
    return {
      status:
        row.status === 'approved'
          ? 'verified'
          : (row.status as 'pending' | 'rejected'),
      requestedAt: row.createdAt.toISOString(),
      resolvedAt: row.resolvedAt?.toISOString() ?? null,
      reason: row.status === 'rejected' ? row.reason : null,
    };
  }

  async request(
    user: AuthUser,
    dto: RequestVerificationDto,
    client: ClientInfo,
  ): Promise<MyVerificationResponse> {
    await this.database.transaction(async (tx) => {
      const current = await this.statusOf(tx, user.id);
      if (current.status === 'verified') {
        throw AppException.conflict('Your profile is already verified.');
      }
      if (current.status === 'pending') {
        throw AppException.conflict(
          'Your verification request is already waiting for review.',
        );
      }
      const [profile] = await tx
        .select({
          firstName: profiles.firstName,
          lastName: profiles.lastName,
          designation: profiles.designation,
          affiliation: profiles.affiliation,
          orcidId: profiles.orcidId,
          details: profileDetails.data,
        })
        .from(profiles)
        .leftJoin(profileDetails, eq(profileDetails.userId, profiles.id))
        .where(eq(profiles.id, user.id));
      if (
        !profile?.firstName ||
        !profile.lastName ||
        !profile.affiliation ||
        !profile.designation
      ) {
        throw AppException.businessRule(
          'Add your name, designation and affiliation to your profile first, so there is something to verify.',
        );
      }
      // Something to check against: two profiles elsewhere ("Find me on") and a society membership.
      const evidence = verificationEvidence(profile.orcidId, profile.details);
      if (evidence.links < 2 || evidence.memberships < 1) {
        throw AppException.businessRule(
          [
            evidence.links < 2 &&
              `add at least 2 profile links (ORCID, Google Scholar, ResearchGate, LinkedIn…; you have ${evidence.links})`,
            evidence.memberships < 1 && 'add at least 1 membership',
          ]
            .filter(Boolean)
            .join(' and ')
            .replace(/^./, (x) => `To ask for verification, ${x}`) + '.',
        );
      }
      const [row] = await tx
        .insert(profileVerifications)
        .values({ userId: user.id, note: dto.note?.trim() || null })
        .returning({ id: profileVerifications.id });
      await this.notifications.notifySuperAdmins(tx, {
        kind: 'profile_verification_request',
        title: `Profile verification: ${profile.firstName} ${profile.lastName}`,
        body: 'A member asked for their profile to be verified.',
        link: '/super-admin/profile-verification',
      });
      await this.audit.record(
        {
          action: 'profile.verification_requested',
          actorId: user.id,
          entityType: 'profile_verification',
          entityId: row.id,
          client,
          data: {},
        },
        tx,
      );
    });
    return this.mine(user);
  }

  async withdraw(user: AuthUser): Promise<MyVerificationResponse> {
    await this.database.db
      .update(profileVerifications)
      .set({ status: 'withdrawn', resolvedAt: new Date() })
      .where(
        and(
          eq(profileVerifications.userId, user.id),
          eq(profileVerifications.status, 'pending'),
        ),
      );
    return this.mine(user);
  }

  // Super Admin -----------------------------------------------------------------------------------

  /** One page of the queue: tab, search, sort and counts are worked out in the database. */
  async page(q: VerificationRowsQuery): Promise<VerificationPageResponse> {
    const tab = q.tab ?? 'pending';
    const sortKey = q.sort ?? 'waiting';
    const sorts: Record<string, SQL | undefined> = {
      waiting: undefined,
      name: sql`lower(coalesce(${profiles.firstName}, '') || ' ' || coalesce(${profiles.lastName}, ''))`,
      affiliation: sql`lower(coalesce(${profiles.affiliation}, ''))`,
      since: sql`${profileVerifications.createdAt}`,
    };
    if (!(sortKey in sorts)) {
      throw AppException.validation(`Unknown sort "${sortKey}".`);
    }
    const pendingOnly = eq(profileVerifications.status, 'pending');
    const resolvedOnly = inArray(profileVerifications.status, [
      'approved',
      'rejected',
    ]);
    const needle = (q.search ?? '').replace(/[%_\\]/g, (m) => `\\${m}`);
    const search = needle
      ? or(
          ilike(profiles.firstName, `%${needle}%`),
          ilike(profiles.lastName, `%${needle}%`),
          sql`(coalesce(${profiles.firstName}, '') || ' ' || coalesce(${profiles.lastName}, '')) ilike ${`%${needle}%`}`,
          ilike(users.email, `%${needle}%`),
          ilike(profiles.affiliation, `%${needle}%`),
        )
      : undefined;
    // The day it was asked (the tab counts ignore the dates, like the search).
    const asked = and(
      q.from
        ? gte(profileVerifications.createdAt, startOfDay(q.from))
        : undefined,
      q.to ? lt(profileVerifications.createdAt, dayAfter(q.to)) : undefined,
    );
    const tabWhere =
      tab === 'pending'
        ? pendingOnly
        : tab === 'resolved'
          ? resolvedOnly
          : or(pendingOnly, resolvedOnly);
    const countRows = async (where: SQL | undefined) => {
      const [r] = await this.database.db
        .select({ n: sql<number>`count(*)::int` })
        .from(profileVerifications)
        .innerJoin(users, eq(users.id, profileVerifications.userId))
        .leftJoin(profiles, eq(profiles.id, profileVerifications.userId))
        .where(where);
      return r?.n ?? 0;
    };
    const [pending, resolved, total] = await Promise.all([
      countRows(pendingOnly),
      countRows(resolvedOnly),
      countRows(and(tabWhere, search, asked)),
    ]);
    const dir = q.dir === 'desc' ? desc : asc;
    const order =
      sortKey === 'waiting' && !q.dir
        ? tab === 'pending'
          ? [asc(profileVerifications.createdAt)]
          : tab === 'resolved'
            ? [desc(profileVerifications.resolvedAt)]
            : [
                sql`(${profileVerifications.status} = 'pending') desc`,
                sql`case when ${profileVerifications.status} = 'pending' then ${profileVerifications.createdAt} end asc`,
                desc(profileVerifications.resolvedAt),
              ]
        : [
            dir(
              sortKey === 'waiting'
                ? sql`coalesce(${profileVerifications.resolvedAt}, ${profileVerifications.createdAt})`
                : (sorts[sortKey] as SQL),
            ),
            asc(profileVerifications.createdAt),
          ];
    const rows = await this.selectRows(
      and(tabWhere, search, asked),
      order,
      q.limit ?? 50,
      q.offset ?? 0,
    );
    return {
      rows,
      total,
      counts: { pending, resolved, all: pending + resolved },
    };
  }

  /** One request (a Super Admin opening it from a link). */
  async one(id: string): Promise<VerificationResponse> {
    const [row] = await this.selectRows(
      eq(profileVerifications.id, id),
      [asc(profileVerifications.createdAt)],
      1,
      0,
    );
    if (!row) throw AppException.notFound('That request');
    return row;
  }

  async list(status: 'pending' | 'resolved'): Promise<VerificationResponse[]> {
    return this.selectRows(
      status === 'pending'
        ? eq(profileVerifications.status, 'pending')
        : inArray(profileVerifications.status, ['approved', 'rejected']),
      [
        status === 'pending'
          ? asc(profileVerifications.createdAt)
          : desc(profileVerifications.resolvedAt),
      ],
      undefined,
      0,
    );
  }

  private async selectRows(
    where: SQL | undefined,
    order: SQL[],
    limit: number | undefined,
    offset: number,
  ): Promise<VerificationResponse[]> {
    const query = this.database.db
      .select({
        v: profileVerifications,
        firstName: profiles.firstName,
        lastName: profiles.lastName,
        designation: profiles.designation,
        affiliation: profiles.affiliation,
        country: profiles.country,
        orcidId: profiles.orcidId,
        email: users.email,
        emailVerifiedAt: users.emailVerifiedAt,
        details: profileDetails.data,
      })
      .from(profileVerifications)
      .innerJoin(users, eq(users.id, profileVerifications.userId))
      .leftJoin(profiles, eq(profiles.id, profileVerifications.userId))
      .leftJoin(
        profileDetails,
        eq(profileDetails.userId, profileVerifications.userId),
      )
      .where(where)
      .orderBy(...order)
      .$dynamic();
    const rows = await (limit === undefined
      ? query
      : query.limit(limit).offset(offset));
    return rows.map((r) => {
      const details = record(r.details);
      const pro = record(record(details.emails).professional);
      return {
        id: r.v.id,
        status: r.v.status as VerificationResponse['status'],
        note: r.v.note,
        reason: r.v.reason,
        createdAt: r.v.createdAt.toISOString(),
        resolvedAt: r.v.resolvedAt?.toISOString() ?? null,
        person: {
          id: r.v.userId,
          name:
            [r.firstName, r.lastName].filter(Boolean).join(' ') ||
            r.email ||
            'A member',
          email: r.email,
          emailVerified: r.emailVerifiedAt != null,
          designation: r.designation,
          affiliation: r.affiliation,
          country: r.country,
          orcidId: r.orcidId,
          institutionalEmail: text(pro.value) || null,
          institutionalEmailVerified:
            pro.status === 'verified' && Boolean(text(pro.value)),
          webPage: text(details.webPage) || null,
        },
      };
    });
  }

  approve(admin: AuthUser, id: string, client: ClientInfo): Promise<void> {
    return this.decide(admin, id, client, { approved: true });
  }

  reject(
    admin: AuthUser,
    id: string,
    dto: RejectVerificationDto,
    client: ClientInfo,
  ): Promise<void> {
    return this.decide(admin, id, client, {
      approved: false,
      reason: dto.reason,
    });
  }

  private async decide(
    admin: AuthUser,
    id: string,
    client: ClientInfo,
    outcome: { approved: true } | { approved: false; reason: string },
  ): Promise<void> {
    await this.database.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(profileVerifications)
        .where(eq(profileVerifications.id, id))
        .for('update');
      if (!row) throw AppException.notFound('That request');
      if (row.status !== 'pending') {
        throw AppException.conflict(
          'This request was already answered (or withdrawn).',
        );
      }
      await tx
        .update(profileVerifications)
        .set({
          status: outcome.approved ? 'approved' : 'rejected',
          reason: outcome.approved ? null : outcome.reason,
          resolvedBy: admin.id,
          resolvedAt: new Date(),
        })
        .where(eq(profileVerifications.id, id));

      await this.notifications.notify(
        tx,
        [row.userId],
        outcome.approved
          ? {
              kind: 'profile_verification_approved',
              title: 'Your profile is verified',
              body: 'The green tick now shows on your profile.',
              link: '/profile',
            }
          : {
              kind: 'profile_verification_rejected',
              title: 'Your profile could not be verified',
              body: outcome.reason,
              link: '/profile',
            },
      );

      const people = await this.recipients.people(tx, [row.userId]);
      const profileLink = this.recipients.link('/profile');
      const link = `<p><a href="${escapeHtml(profileLink)}" style="color:#4F46E5">${escapeHtml(profileLink)}</a></p>`;
      const emails = [...people.values()].map((person): WrittenEmail => {
        const hi = `<p>Hi ${escapeHtml(firstName(person.name, person.email))},</p>`;
        return {
          key: outcome.approved
            ? 'profileVerificationApproved'
            : 'profileVerificationRejected',
          label: outcome.approved ? 'Profile verified' : 'Profile not verified',
          recipientType: 'Member',
          to: person,
          subject: outcome.approved
            ? 'Your profile is verified'
            : 'Your profile could not be verified',
          body: outcome.approved
            ? `${hi}<p>Good news: our team verified your profile. The green tick now shows next to your name.</p>${link}`
            : `${hi}<p>We could not verify your profile this time:</p><p>“${escapeHtml(outcome.reason)}”</p><p>You can update your profile and ask again.</p>${link}`,
        };
      });
      await this.emailQueue.enqueue(
        tx,
        outcome.approved
          ? 'profile_verification_approved'
          : 'profile_verification_rejected',
        emails,
        { sentBy: admin.id },
      );
      await this.audit.record(
        {
          action: outcome.approved
            ? 'admin.profile_verification_approved'
            : 'admin.profile_verification_rejected',
          actorId: admin.id,
          entityType: 'profile_verification',
          entityId: id,
          client,
          data: {
            userId: row.userId,
            ...(outcome.approved ? {} : { reason: outcome.reason }),
          },
        },
        tx,
      );
    });
  }
}

/** The profile links counted for verification ("Find me on"): ORCID plus the scholar and professional profiles. */
export const VERIFICATION_LINK_KEYS = [
  'researchGateUrl',
  'dblpUrl',
  'googleScholarUrl',
  'scopusId',
  'openAlexUrl',
  'linkedinUrl',
  'youtubeUrl',
  'facebookUrl',
  'twitterUrl',
  'githubUrl',
] as const;

/**
 * What a verification request rests on: how many profile links are filled in (ORCID counts) and how
 * many memberships the profile lists (a society a Super Admin refused does not count).
 */
export function verificationEvidence(
  orcidId: string | null | undefined,
  details: unknown,
): { links: number; memberships: number } {
  const d =
    details && typeof details === 'object'
      ? (details as Record<string, unknown>)
      : {};
  const filled = (v: unknown) => typeof v === 'string' && v.trim() !== '';
  const links =
    (filled(orcidId) ? 1 : 0) +
    VERIFICATION_LINK_KEYS.filter((k) => filled(d[k])).length;
  const timeline = Array.isArray(d.timeline) ? d.timeline : [];
  const memberships = timeline.filter((e) => {
    if (!e || typeof e !== 'object') return false;
    const entry = e as Record<string, unknown>;
    return entry.type === 'membership' && entry.verification !== 'rejected';
  }).length;
  return { links, memberships };
}
