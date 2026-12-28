import { Injectable } from '@nestjs/common';
import {
  and,
  asc,
  eq,
  getTableColumns,
  inArray,
  isNull,
  ne,
  sql,
} from 'drizzle-orm';
import { authoredBy } from '../../core/rbac/authorship.js';
import type { Executor } from '../../core/database/database.types.js';
import {
  conferenceMembers,
  conferences,
  profileDetails,
  profiles,
  reviewAssignments,
  reviews,
  submissions,
  users,
} from '../../core/database/schema/index.js';

export type ProfileRow = typeof profiles.$inferSelect & {
  email: string | null;
  emailVerifiedAt: Date | null;
  isSuperAdmin: boolean;
  adminOnly: boolean;
  termsAcceptedAt: Date | null;
  termsVersion: string | null;
  /** False for accounts created through Google, Microsoft or ORCID that never set a password. */
  hasPassword: boolean;
};
export type ProfileUpdate = Partial<
  Pick<
    typeof profiles.$inferInsert,
    | 'firstName'
    | 'lastName'
    | 'designation'
    | 'affiliation'
    | 'country'
    | 'orcidId'
    | 'photoPath'
  >
>;

/** Database access for the users module. Pass a transaction to make a call part of it. */
@Injectable()
export class UsersRepository {
  async findProfile(
    tx: Executor,
    userId: string,
  ): Promise<ProfileRow | undefined> {
    const [row] = await tx
      .select({
        ...getTableColumns(profiles),
        email: users.email,
        emailVerifiedAt: users.emailVerifiedAt,
        isSuperAdmin: users.isSuperAdmin,
        adminOnly: users.adminOnly,
        termsAcceptedAt: users.termsAcceptedAt,
        termsVersion: users.termsVersion,
        hasPassword: sql<boolean>`${users.passwordHash} is not null`,
      })
      .from(profiles)
      .innerJoin(users, eq(users.id, profiles.id))
      .where(eq(profiles.id, userId));
    return row;
  }

  /**
   * The oldest member with Public profile switched on whose address (first-last name, letters and digits only) is `slug`.
   * Super Admin console accounts are never public.
   */
  async findPublicBySlug(tx: Executor, slug: string) {
    const [row] = await tx
      .select({
        firstName: profiles.firstName,
        lastName: profiles.lastName,
        designation: profiles.designation,
        affiliation: profiles.affiliation,
        country: profiles.country,
        orcidId: profiles.orcidId,
        photoPath: profiles.photoPath,
        createdAt: profiles.createdAt,
        data: profileDetails.data,
      })
      .from(profiles)
      .innerJoin(profileDetails, eq(profileDetails.userId, profiles.id))
      .innerJoin(users, eq(users.id, profiles.id))
      .where(
        and(
          eq(users.adminOnly, false),
          sql`${profileDetails.data}->>'publicProfileEnabled' = 'true'`,
          sql`regexp_replace(lower(coalesce(nullif(${profiles.firstName}, ''), 'your') || '-' || coalesce(nullif(${profiles.lastName}, ''), 'name')), '[^a-z0-9-]', '', 'g') = ${slug}`,
        ),
      )
      .orderBy(asc(profiles.createdAt), asc(profiles.id))
      .limit(1);
    return row;
  }

  async findDetails(
    tx: Executor,
    userId: string,
  ): Promise<Record<string, unknown> | undefined> {
    const [row] = await tx
      .select({ data: profileDetails.data })
      .from(profileDetails)
      .where(eq(profileDetails.userId, userId));
    return row?.data as Record<string, unknown> | undefined;
  }

  /** Returns false if no row was updated (the profile does not exist). */
  async updateProfile(
    tx: Executor,
    userId: string,
    values: ProfileUpdate,
  ): Promise<boolean> {
    const rows = await tx
      .update(profiles)
      .set(values)
      .where(eq(profiles.id, userId))
      .returning({ id: profiles.id });
    return rows.length > 0;
  }

  async updateDetails(
    tx: Executor,
    userId: string,
    data: Record<string, unknown>,
  ): Promise<boolean> {
    const rows = await tx
      .update(profileDetails)
      .set({ data })
      .where(eq(profileDetails.userId, userId))
      .returning({ userId: profileDetails.userId });
    return rows.length > 0;
  }

  /** Records that the user accepted `version` of the Terms, now. */
  async acceptTerms(
    tx: Executor,
    userId: string,
    version: string,
  ): Promise<void> {
    await tx
      .update(users)
      .set({ termsVersion: version, termsAcceptedAt: new Date() })
      .where(eq(users.id, userId));
  }

  /** Saves the user's device time zone (no write when it is unchanged). */
  async setTimeZone(
    tx: Executor,
    userId: string,
    timeZone: string,
  ): Promise<void> {
    await tx
      .update(users)
      .set({ timeZone })
      .where(
        and(
          eq(users.id, userId),
          sql`${users.timeZone} is distinct from ${timeZone}`,
        ),
      );
  }

  listConferences(tx: Executor, userId: string) {
    return tx
      .select({
        conferenceId: conferences.id,
        slug: conferences.slug,
        acronym: conferences.acronym,
        title: conferences.title,
        conferenceStatus: conferences.status,
        role: conferenceMembers.role,
        memberStatus: conferenceMembers.status,
      })
      .from(conferenceMembers)
      .innerJoin(
        conferences,
        eq(conferences.id, conferenceMembers.conferenceId),
      )
      .where(
        and(
          eq(conferenceMembers.userId, userId),
          ne(conferenceMembers.status, 'removed'),
        ),
      )
      .orderBy(asc(conferences.acronym), asc(conferenceMembers.role));
  }

  // Dashboard ---------------------------------------------------------------------------------

  /** Every non-removed membership of the user, with its conference (deleted conferences left out). */
  dashboardMemberships(tx: Executor, userId: string) {
    return tx
      .select({
        memberId: conferenceMembers.id,
        conferenceId: conferenceMembers.conferenceId,
        role: conferenceMembers.role,
        status: conferenceMembers.status,
        maxPapers: conferenceMembers.maxPapers,
        invitedAt: conferenceMembers.invitedAt,
        respondedAt: conferenceMembers.respondedAt,
        declineReason: conferenceMembers.declineReason,
        slug: conferences.slug,
        acronym: conferences.acronym,
        title: conferences.title,
        country: conferences.country,
        conferenceStatus: conferences.status,
      })
      .from(conferenceMembers)
      .innerJoin(
        conferences,
        eq(conferences.id, conferenceMembers.conferenceId),
      )
      .where(
        and(
          eq(conferenceMembers.userId, userId),
          ne(conferenceMembers.status, 'removed'),
          isNull(conferences.deletedAt),
        ),
      )
      .orderBy(asc(conferences.acronym));
  }

  /** The user's papers as an author: listed on it, or submitted it (not for someone else). */
  dashboardAuthorPapers(tx: Executor, userId: string) {
    return tx
      .select({
        submissionId: submissions.id,
        conferenceId: submissions.conferenceId,
        paperNo: submissions.paperNo,
        status: submissions.status,
        notifiedOutcome: submissions.notifiedOutcome,
      })
      .from(submissions)
      .where(authoredBy(userId))
      .orderBy(asc(submissions.conferenceId), asc(submissions.paperNo));
  }

  /** The papers of the given conferences (the ones the user chairs), counted per conference; drafts are not counted. */
  async dashboardChairFigures(tx: Executor, conferenceIds: string[]) {
    if (conferenceIds.length === 0) return [];
    const open = sql`${submissions.status} <> 'withdrawn'`;
    return tx
      .select({
        conferenceId: submissions.conferenceId,
        received: sql<number>`count(*)::int`,
        accepted: sql<number>`(count(*) filter (where ${open} and ${submissions.outcome} in ('accept', 'registered')))::int`,
        rejected: sql<number>`(count(*) filter (where ${open} and ${submissions.outcome} = 'reject'))::int`,
        withdrawn: sql<number>`(count(*) filter (where ${submissions.status} = 'withdrawn'))::int`,
        // A decision of any kind (accept, reject, revise ...): what the Peer Review page calls Decided.
        decided: sql<number>`(count(*) filter (where ${open} and ${submissions.outcome} not in ('upload_pending', 'no_decision', 'plagiarism_clear')))::int`,
        registered: sql<number>`(count(*) filter (where ${open} and ${submissions.outcome} = 'registered'))::int`,
      })
      .from(submissions)
      .where(
        and(
          inArray(submissions.conferenceId, conferenceIds),
          ne(submissions.status, 'draft'),
        ),
      )
      .groupBy(submissions.conferenceId);
  }

  /** Papers assigned to the user as a reviewer, with whether their review is submitted. */
  dashboardAssignments(tx: Executor, userId: string) {
    return tx
      .select({
        assignmentId: reviewAssignments.id,
        submissionId: reviewAssignments.submissionId,
        conferenceId: submissions.conferenceId,
        paperNo: submissions.paperNo,
        status: reviewAssignments.status,
        dueAt: reviewAssignments.dueAt,
        reviewStatus: reviews.status,
      })
      .from(reviewAssignments)
      .innerJoin(
        submissions,
        eq(submissions.id, reviewAssignments.submissionId),
      )
      .leftJoin(reviews, eq(reviews.assignmentId, reviewAssignments.id))
      .where(
        and(
          eq(reviewAssignments.reviewerId, userId),
          ne(reviewAssignments.status, 'removed'),
        ),
      )
      .orderBy(asc(submissions.conferenceId), asc(submissions.paperNo));
  }

  /** Conference rows for the dashboard (only active or archived ones are shown). */
  async dashboardConferences(tx: Executor, ids: string[]) {
    if (ids.length === 0) return [];
    return tx
      .select({
        conferenceId: conferences.id,
        slug: conferences.slug,
        acronym: conferences.acronym,
        title: conferences.title,
        status: conferences.status,
        logoPath: conferences.logoPath,
        city: conferences.city,
        country: conferences.country,
        startDate: conferences.startDate,
        endDate: conferences.endDate,
        reviewDeadline: conferences.reviewDeadline,
        submissionDeadline: conferences.submissionDeadline,
        abstractDeadline: sql<
          string | null
        >`${conferences.details}->>'abstractDeadline'`,
      })
      .from(conferences)
      .where(
        and(
          inArray(conferences.id, ids),
          inArray(conferences.status, ['active', 'archived']),
          isNull(conferences.deletedAt),
        ),
      )
      .orderBy(asc(conferences.acronym));
  }
}
