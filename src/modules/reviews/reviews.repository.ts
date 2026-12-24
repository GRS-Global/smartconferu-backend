import { Injectable } from '@nestjs/common';
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  ilike,
  isNotNull,
  isNull,
  ne,
  notInArray,
  or,
  sql,
} from 'drizzle-orm';
import type { Executor, Tx } from '../../core/database/database.types.js';
import {
  conferenceMembers,
  conferences,
  decisionTypes,
  pendingReviewAssignments,
  profiles,
  reviewAssignments,
  reviewExtensionRequests,
  reviews,
  submissionAuthors,
  submissions,
  users,
} from '../../core/database/schema/index.js';

export type AssignmentRow = typeof reviewAssignments.$inferSelect;
export type ReviewRow = typeof reviews.$inferSelect;
export type PendingRow = typeof pendingReviewAssignments.$inferSelect;
export type ExtensionRow = typeof reviewExtensionRequests.$inferSelect;
export type MemberRow = typeof conferenceMembers.$inferSelect;
export type DecisionTypeRow = typeof decisionTypes.$inferSelect;

/** An assignment with its reviewer's name and its review. */
export interface AssignmentBundle {
  assignment: AssignmentRow;
  reviewer: {
    userId: string;
    name: string;
    email: string | null;
    /** From the profile; only with `assignmentsOfConference`. */
    firstName?: string | null;
    lastName?: string | null;
  };
  review: ReviewRow | null;
  /** The reviewer's latest "Ask for more time" on this paper (any state), or null. */
  extension: ExtensionRow | null;
}

export interface PendingBundle {
  pending: PendingRow;
  name: string;
  email: string | null;
}

/** Assignments that count: not declined or taken away. */
export const ACTIVE_ASSIGNMENTS = [
  'assigned',
  'accepted',
  'submitted',
] as const;

// A reviewer whose account was deleted keeps their reviews; the name says so.
const personName = sql<string>`coalesce(
  nullif(trim(${profiles.firstName} || ' ' || ${profiles.lastName}), ''),
  ${users.email}, 'Reviewer') || case when ${users.status} = 'deleted' then ' (Deleted user)' else '' end`;

@Injectable()
export class ReviewsRepository {
  // Assignments ---------------------------------------------------------------------------------

  async assignmentForUpdate(
    tx: Tx,
    assignmentId: string,
  ): Promise<AssignmentRow | undefined> {
    const [row] = await tx
      .select()
      .from(reviewAssignments)
      .where(eq(reviewAssignments.id, assignmentId))
      .for('update');
    return row;
  }

  async assignmentsOf(
    executor: Executor,
    where: { submissionId?: string; reviewerId?: string; ids?: string[] },
  ): Promise<AssignmentBundle[]> {
    const conditions = [
      where.submissionId
        ? eq(reviewAssignments.submissionId, where.submissionId)
        : undefined,
      where.reviewerId
        ? eq(reviewAssignments.reviewerId, where.reviewerId)
        : undefined,
      where.ids ? inArray(reviewAssignments.id, where.ids) : undefined,
    ].filter((c) => c !== undefined);
    if (where.ids?.length === 0) {
      return [];
    }
    const rows = await executor
      .select({
        assignment: reviewAssignments,
        review: reviews,
        name: personName,
        email: users.email,
      })
      .from(reviewAssignments)
      .innerJoin(users, eq(users.id, reviewAssignments.reviewerId))
      .leftJoin(profiles, eq(profiles.id, users.id))
      .leftJoin(reviews, eq(reviews.assignmentId, reviewAssignments.id))
      .where(and(...conditions))
      .orderBy(asc(reviewAssignments.assignedAt), asc(reviewAssignments.id));
    const latest = await this.latestExtensions(
      executor,
      rows.map((r) => r.assignment.id),
    );
    return rows.map((r) => ({
      assignment: r.assignment,
      review: r.review,
      extension: latest.get(r.assignment.id) ?? null,
      reviewer: {
        userId: r.assignment.reviewerId,
        name: r.name,
        email: r.email,
      },
    }));
  }

  /** Every assignment of every paper of a conference, with the reviewer's name and the review (the chair's review board). */
  async assignmentsOfConference(
    executor: Executor,
    conferenceId: string,
    paperIds?: string[],
  ): Promise<AssignmentBundle[]> {
    if (paperIds?.length === 0) return [];
    const rows = await executor
      .select({
        assignment: reviewAssignments,
        review: reviews,
        name: personName,
        email: users.email,
        firstName: profiles.firstName,
        lastName: profiles.lastName,
      })
      .from(reviewAssignments)
      .innerJoin(
        submissions,
        eq(submissions.id, reviewAssignments.submissionId),
      )
      .innerJoin(users, eq(users.id, reviewAssignments.reviewerId))
      .leftJoin(profiles, eq(profiles.id, users.id))
      .leftJoin(reviews, eq(reviews.assignmentId, reviewAssignments.id))
      .where(
        and(
          eq(submissions.conferenceId, conferenceId),
          paperIds
            ? inArray(reviewAssignments.submissionId, paperIds)
            : undefined,
        ),
      )
      .orderBy(asc(reviewAssignments.assignedAt), asc(reviewAssignments.id));
    const latest = await this.latestExtensions(
      executor,
      rows.map((r) => r.assignment.id),
    );
    return rows.map((r) => ({
      assignment: r.assignment,
      review: r.review,
      extension: latest.get(r.assignment.id) ?? null,
      reviewer: {
        userId: r.assignment.reviewerId,
        name: r.name,
        email: r.email,
        firstName: r.firstName,
        lastName: r.lastName,
      },
    }));
  }

  /** Papers of a conference waiting for an invited reviewer who has not joined the committee yet. */
  async pendingOfConference(
    executor: Executor,
    conferenceId: string,
    paperIds?: string[],
  ): Promise<PendingBundle[]> {
    if (paperIds?.length === 0) return [];
    const rows = await executor
      .select({
        pending: pendingReviewAssignments,
        displayName: conferenceMembers.displayName,
        invitedEmail: conferenceMembers.invitedEmail,
        name: sql<
          string | null
        >`nullif(trim(${profiles.firstName} || ' ' || ${profiles.lastName}), '') || case when ${users.status} = 'deleted' then ' (Deleted user)' else '' end`,
        email: users.email,
      })
      .from(pendingReviewAssignments)
      .innerJoin(
        submissions,
        eq(submissions.id, pendingReviewAssignments.submissionId),
      )
      .innerJoin(
        conferenceMembers,
        eq(conferenceMembers.id, pendingReviewAssignments.memberId),
      )
      .leftJoin(users, eq(users.id, conferenceMembers.userId))
      .leftJoin(profiles, eq(profiles.id, conferenceMembers.userId))
      .where(
        and(
          eq(submissions.conferenceId, conferenceId),
          paperIds
            ? inArray(pendingReviewAssignments.submissionId, paperIds)
            : undefined,
        ),
      )
      .orderBy(asc(pendingReviewAssignments.createdAt));
    return rows.map((r) => ({
      pending: r.pending,
      name:
        r.name ??
        r.displayName ??
        r.invitedEmail ??
        r.email ??
        'Invited reviewer',
      email: r.email ?? r.invitedEmail,
    }));
  }

  /** The ids of a conference's papers that were submitted (not drafts). */
  async submittedPaperIds(
    executor: Executor,
    conferenceId: string,
  ): Promise<string[]> {
    const rows = await executor
      .select({ id: submissions.id })
      .from(submissions)
      .where(
        and(
          eq(submissions.conferenceId, conferenceId),
          ne(submissions.status, 'draft'),
        ),
      )
      .orderBy(asc(submissions.paperNo));
    return rows.map((r) => r.id);
  }

  async assignmentOf(
    executor: Executor,
    assignmentId: string,
  ): Promise<AssignmentBundle | undefined> {
    const [row] = await this.assignmentsOf(executor, { ids: [assignmentId] });
    return row;
  }

  /** How many papers each of these reviewers holds in the conference (declined, taken off and withdrawn papers do not count). */
  async paperLoad(
    executor: Executor,
    conferenceId: string,
    reviewerIds: readonly string[],
  ): Promise<Map<string, number>> {
    if (reviewerIds.length === 0) {
      return new Map();
    }
    const rows = await executor
      .select({
        reviewerId: reviewAssignments.reviewerId,
        n: sql<number>`count(*)::int`,
      })
      .from(reviewAssignments)
      .innerJoin(
        submissions,
        eq(submissions.id, reviewAssignments.submissionId),
      )
      .where(
        and(
          eq(submissions.conferenceId, conferenceId),
          ne(submissions.status, 'withdrawn'),
          inArray(reviewAssignments.reviewerId, [...reviewerIds]),
          inArray(reviewAssignments.status, [...ACTIVE_ASSIGNMENTS]),
        ),
      )
      .groupBy(reviewAssignments.reviewerId);
    return new Map(rows.map((r) => [r.reviewerId, r.n]));
  }

  /**
   * Who already holds a place on the paper: reviewers with a live assignment (not declined or taken off) and committee members
   * the paper is held for until they accept their invitation. "Number of reviewers per paper" counts these.
   */
  async reviewerSlots(
    executor: Executor,
    submissionId: string,
  ): Promise<{ reviewerIds: Set<string>; memberIds: Set<string> }> {
    const assigned = await executor
      .select({ reviewerId: reviewAssignments.reviewerId })
      .from(reviewAssignments)
      .where(
        and(
          eq(reviewAssignments.submissionId, submissionId),
          inArray(reviewAssignments.status, [...ACTIVE_ASSIGNMENTS]),
        ),
      );
    const held = await executor
      .select({ memberId: pendingReviewAssignments.memberId })
      .from(pendingReviewAssignments)
      .where(eq(pendingReviewAssignments.submissionId, submissionId));
    return {
      reviewerIds: new Set(assigned.map((r) => r.reviewerId)),
      memberIds: new Set(held.map((r) => r.memberId)),
    };
  }

  /** The reviewer's own assignment rows on a paper, whatever their state. */
  async existingAssignments(
    tx: Tx,
    submissionId: string,
    reviewerIds: readonly string[],
  ): Promise<AssignmentRow[]> {
    if (reviewerIds.length === 0) {
      return [];
    }
    return tx
      .select()
      .from(reviewAssignments)
      .where(
        and(
          eq(reviewAssignments.submissionId, submissionId),
          inArray(reviewAssignments.reviewerId, [...reviewerIds]),
        ),
      )
      .for('update');
  }

  async insertAssignment(
    tx: Tx,
    values: typeof reviewAssignments.$inferInsert,
  ): Promise<AssignmentRow> {
    const [row] = await tx.insert(reviewAssignments).values(values).returning();
    return row;
  }

  async updateAssignment(
    tx: Tx,
    assignmentId: string,
    values: Partial<typeof reviewAssignments.$inferInsert>,
  ): Promise<AssignmentRow> {
    const [row] = await tx
      .update(reviewAssignments)
      .set(values)
      .where(eq(reviewAssignments.id, assignmentId))
      .returning();
    return row;
  }

  // "Ask for more time" ----------------------------------------------------------------------------

  /** The newest request of each assignment (any state). */
  async latestExtensions(
    executor: Executor,
    assignmentIds: readonly string[],
  ): Promise<Map<string, ExtensionRow>> {
    const latest = new Map<string, ExtensionRow>();
    if (assignmentIds.length === 0) {
      return latest;
    }
    const rows = await executor
      .select()
      .from(reviewExtensionRequests)
      .where(inArray(reviewExtensionRequests.assignmentId, [...assignmentIds]))
      .orderBy(desc(reviewExtensionRequests.createdAt));
    for (const row of rows) {
      if (!latest.has(row.assignmentId)) {
        latest.set(row.assignmentId, row);
      }
    }
    return latest;
  }

  async openExtension(
    tx: Tx,
    assignmentId: string,
  ): Promise<ExtensionRow | undefined> {
    const [row] = await tx
      .select()
      .from(reviewExtensionRequests)
      .where(
        and(
          eq(reviewExtensionRequests.assignmentId, assignmentId),
          eq(reviewExtensionRequests.status, 'pending'),
        ),
      );
    return row;
  }

  async insertExtension(
    tx: Tx,
    values: typeof reviewExtensionRequests.$inferInsert,
  ): Promise<ExtensionRow> {
    const [row] = await tx
      .insert(reviewExtensionRequests)
      .values(values)
      .returning();
    return row;
  }

  async extensionForUpdate(
    tx: Tx,
    extensionId: string,
  ): Promise<ExtensionRow | undefined> {
    const [row] = await tx
      .select()
      .from(reviewExtensionRequests)
      .where(eq(reviewExtensionRequests.id, extensionId))
      .for('update');
    return row;
  }

  async updateExtension(
    tx: Tx,
    extensionId: string,
    values: Partial<typeof reviewExtensionRequests.$inferInsert>,
  ): Promise<ExtensionRow> {
    const [row] = await tx
      .update(reviewExtensionRequests)
      .set(values)
      .where(eq(reviewExtensionRequests.id, extensionId))
      .returning();
    return row;
  }

  // Waiting assignments (invited reviewers) -------------------------------------------------------

  async pendingOf(
    executor: Executor,
    submissionId: string,
  ): Promise<PendingBundle[]> {
    const rows = await executor
      .select({
        pending: pendingReviewAssignments,
        displayName: conferenceMembers.displayName,
        invitedEmail: conferenceMembers.invitedEmail,
        name: sql<
          string | null
        >`nullif(trim(${profiles.firstName} || ' ' || ${profiles.lastName}), '') || case when ${users.status} = 'deleted' then ' (Deleted user)' else '' end`,
        email: users.email,
      })
      .from(pendingReviewAssignments)
      .innerJoin(
        conferenceMembers,
        eq(conferenceMembers.id, pendingReviewAssignments.memberId),
      )
      .leftJoin(users, eq(users.id, conferenceMembers.userId))
      .leftJoin(profiles, eq(profiles.id, conferenceMembers.userId))
      .where(eq(pendingReviewAssignments.submissionId, submissionId))
      .orderBy(asc(pendingReviewAssignments.createdAt));
    return rows.map((r) => ({
      pending: r.pending,
      name:
        r.name ??
        r.displayName ??
        r.invitedEmail ??
        r.email ??
        'Invited reviewer',
      email: r.email ?? r.invitedEmail,
    }));
  }

  async upsertPending(
    tx: Tx,
    values: {
      submissionId: string;
      memberId: string;
      dueAt: Date | null;
      assignedBy: string;
    },
  ): Promise<void> {
    await tx
      .insert(pendingReviewAssignments)
      .values(values)
      .onConflictDoUpdate({
        target: [
          pendingReviewAssignments.submissionId,
          pendingReviewAssignments.memberId,
        ],
        set: { dueAt: values.dueAt, assignedBy: values.assignedBy },
      });
  }

  async pendingById(tx: Tx, pendingId: string) {
    const [row] = await tx
      .select({
        pending: pendingReviewAssignments,
        conferenceId: submissions.conferenceId,
      })
      .from(pendingReviewAssignments)
      .innerJoin(
        submissions,
        eq(submissions.id, pendingReviewAssignments.submissionId),
      )
      .where(eq(pendingReviewAssignments.id, pendingId))
      .for('update', { of: pendingReviewAssignments });
    return row;
  }

  async deletePending(tx: Tx, pendingId: string): Promise<void> {
    await tx
      .delete(pendingReviewAssignments)
      .where(eq(pendingReviewAssignments.id, pendingId));
  }

  // Committee -----------------------------------------------------------------------------------

  async members(
    executor: Executor,
    conferenceId: string,
    memberIds: readonly string[],
  ): Promise<MemberRow[]> {
    return executor
      .select()
      .from(conferenceMembers)
      .where(
        and(
          eq(conferenceMembers.conferenceId, conferenceId),
          inArray(conferenceMembers.id, [...memberIds]),
        ),
      );
  }

  /** Accounts that wrote the paper (the submitter and linked co-authors): they can't review it. */
  async authorAccounts(
    executor: Executor,
    submissionId: string,
  ): Promise<Set<string>> {
    const rows = await executor
      .select({ userId: submissions.submitterId })
      .from(submissions)
      .where(eq(submissions.id, submissionId))
      .union(
        executor
          .select({ userId: sql<string>`${submissionAuthors.userId}` })
          .from(submissionAuthors)
          .where(
            and(
              eq(submissionAuthors.submissionId, submissionId),
              isNotNull(submissionAuthors.userId),
            ),
          ),
      );
    return new Set(rows.map((r) => r.userId));
  }

  /** The email addresses listed on the paper (every author) plus its submitter's sign-in address. */
  async authorEmails(
    executor: Executor,
    submissionId: string,
  ): Promise<string[]> {
    const listed = await executor
      .select({ email: submissionAuthors.email })
      .from(submissionAuthors)
      .where(eq(submissionAuthors.submissionId, submissionId));
    const submitter = await executor
      .select({ email: users.email })
      .from(submissions)
      .innerJoin(users, eq(users.id, submissions.submitterId))
      .where(eq(submissions.id, submissionId));
    return [...listed, ...submitter]
      .map((r) => r.email)
      .filter((e): e is string => Boolean(e));
  }

  /** The paper's authors as the conflict check sees them: every listed author (name, email, typed affiliation) and the submitter (sign-in address, profile affiliation). */
  /**
   * The authors listed on the paper, for the same-institution check. Not the person who pressed "Submit" when they are not listed
   * (a colleague, a student, the chair on their behalf): sharing their organisation says nothing about the authors.
   */
  async authorPeople(
    executor: Executor,
    submissionId: string,
  ): Promise<
    { name: string | null; email: string | null; affiliation: string | null }[]
  > {
    const listed = await executor
      .select({
        name: submissionAuthors.name,
        email: submissionAuthors.email,
        affiliation: submissionAuthors.affiliation,
      })
      .from(submissionAuthors)
      .where(eq(submissionAuthors.submissionId, submissionId));
    return listed;
  }

  /** Sign-in address and profile affiliation of some accounts (the reviewers being assigned). */
  async accountPeople(
    executor: Executor,
    userIds: string[],
  ): Promise<
    Map<string, { email: string | null; affiliation: string | null }>
  > {
    if (userIds.length === 0) {
      return new Map();
    }
    const rows = await executor
      .select({
        id: users.id,
        email: users.email,
        affiliation: profiles.affiliation,
      })
      .from(users)
      .leftJoin(profiles, eq(profiles.id, users.id))
      .where(inArray(users.id, userIds));
    return new Map(
      rows.map((r) => [r.id, { email: r.email, affiliation: r.affiliation }]),
    );
  }

  /**
   * Reviewers of the conferences this person chairs (and of `conferenceId`), whose name or address
   * contains every word; without words, only the conference's own. One row per committee they are on.
   */
  async searchReviewers(
    executor: Executor,
    chairId: string,
    conferenceId: string,
    words: readonly string[],
  ) {
    const mine = executor
      .select({ id: conferenceMembers.conferenceId })
      .from(conferenceMembers)
      .where(
        and(
          eq(conferenceMembers.userId, chairId),
          eq(conferenceMembers.role, 'chair'),
          eq(conferenceMembers.status, 'active'),
        ),
      );
    const haystack = sql`concat_ws(' ', ${profiles.firstName}, ${profiles.lastName}, ${conferenceMembers.displayName}, coalesce(${users.email}, ${conferenceMembers.invitedEmail}))`;
    const own = sql<boolean>`${conferenceMembers.conferenceId} = ${conferenceId}`;
    return executor
      .select({
        userId: conferenceMembers.userId,
        email: sql<string>`coalesce(${users.email}, ${conferenceMembers.invitedEmail})`,
        firstName: profiles.firstName,
        lastName: profiles.lastName,
        displayName: conferenceMembers.displayName,
        affiliation: profiles.affiliation,
        own,
      })
      .from(conferenceMembers)
      .leftJoin(users, eq(users.id, conferenceMembers.userId))
      .leftJoin(profiles, eq(profiles.id, conferenceMembers.userId))
      .where(
        and(
          eq(conferenceMembers.role, 'reviewer'),
          inArray(conferenceMembers.status, ['active', 'invited']),
          or(isNull(users.id), eq(users.status, 'active')),
          words.length === 0
            ? eq(conferenceMembers.conferenceId, conferenceId)
            : or(
                eq(conferenceMembers.conferenceId, conferenceId),
                inArray(conferenceMembers.conferenceId, mine),
              ),
          ...words.map((w) =>
            ilike(haystack, `%${w.replace(/[\\%_]/g, '\\$&')}%`),
          ),
        ),
      )
      .orderBy(
        desc(own),
        asc(
          sql`lower(coalesce(nullif(concat_ws(' ', ${profiles.firstName}, ${profiles.lastName}), ''), ${conferenceMembers.displayName}, ${conferenceMembers.invitedEmail}))`,
        ),
      )
      .limit(100);
  }

  /** The account of exactly this address, with its name. */
  async accountByEmail(executor: Executor, email: string) {
    const [row] = await executor
      .select({
        userId: users.id,
        email: users.email,
        status: users.status,
        adminOnly: users.adminOnly,
        firstName: profiles.firstName,
        lastName: profiles.lastName,
        affiliation: profiles.affiliation,
      })
      .from(users)
      .leftJoin(profiles, eq(profiles.id, users.id))
      .where(sql`lower(${users.email}) = ${email}`);
    return row;
  }

  /** The paper no longer waits for this invited reviewer. */
  async deletePendingOf(
    tx: Tx,
    submissionId: string,
    memberId: string,
  ): Promise<void> {
    await tx
      .delete(pendingReviewAssignments)
      .where(
        and(
          eq(pendingReviewAssignments.submissionId, submissionId),
          eq(pendingReviewAssignments.memberId, memberId),
        ),
      );
  }

  /** Sign-in addresses of some accounts. */
  async accountEmails(
    executor: Executor,
    userIds: string[],
  ): Promise<Map<string, string>> {
    if (userIds.length === 0) {
      return new Map();
    }
    const rows = await executor
      .select({ id: users.id, email: users.email })
      .from(users)
      .where(inArray(users.id, userIds));
    return new Map(rows.flatMap((r) => (r.email ? [[r.id, r.email]] : [])));
  }

  // Reviews -------------------------------------------------------------------------------------

  async reviewForAssignment(
    tx: Tx,
    assignmentId: string,
  ): Promise<ReviewRow | undefined> {
    const [row] = await tx
      .select()
      .from(reviews)
      .where(eq(reviews.assignmentId, assignmentId))
      .for('update');
    return row;
  }

  async reviewForUpdate(
    tx: Tx,
    reviewId: string,
  ): Promise<ReviewRow | undefined> {
    const [row] = await tx
      .select()
      .from(reviews)
      .where(eq(reviews.id, reviewId))
      .for('update');
    return row;
  }

  async insertReview(
    tx: Tx,
    values: typeof reviews.$inferInsert,
  ): Promise<ReviewRow> {
    const [row] = await tx.insert(reviews).values(values).returning();
    return row;
  }

  async updateReview(
    tx: Tx,
    reviewId: string,
    values: Partial<typeof reviews.$inferInsert>,
  ): Promise<ReviewRow> {
    const [row] = await tx
      .update(reviews)
      .set(values)
      .where(eq(reviews.id, reviewId))
      .returning();
    return row;
  }

  async shareReviews(
    tx: Tx,
    submissionId: string,
    reviewIds: readonly string[],
  ): Promise<number> {
    if (reviewIds.length === 0) {
      return 0;
    }
    const rows = await tx
      .update(reviews)
      .set({ sharedWithAuthor: true })
      .where(
        and(
          eq(reviews.submissionId, submissionId),
          inArray(reviews.id, [...reviewIds]),
        ),
      )
      .returning({ id: reviews.id });
    return rows.length;
  }

  /** Sent reviews of assignments that still count, oldest first. */
  async submittedReviews(
    executor: Executor,
    submissionId: string,
  ): Promise<ReviewRow[]> {
    const rows = await executor
      .select({ review: reviews })
      .from(reviews)
      .innerJoin(
        reviewAssignments,
        eq(reviewAssignments.id, reviews.assignmentId),
      )
      .where(
        and(
          eq(reviews.submissionId, submissionId),
          eq(reviews.status, 'submitted'),
          notInArray(reviewAssignments.status, ['declined', 'removed']),
        ),
      )
      .orderBy(asc(reviews.submittedAt), asc(reviews.id));
    return rows.map((r) => r.review);
  }

  /** Whether every assignment that counts on the paper has its review in. */
  async reviewProgress(
    executor: Executor,
    submissionId: string,
  ): Promise<{ active: number; submitted: ReviewRow[] }> {
    const [row] = await executor
      .select({ active: sql<number>`count(*)::int` })
      .from(reviewAssignments)
      .where(
        and(
          eq(reviewAssignments.submissionId, submissionId),
          inArray(reviewAssignments.status, [...ACTIVE_ASSIGNMENTS]),
        ),
      );
    return {
      active: row?.active ?? 0,
      submitted: await this.submittedReviews(executor, submissionId),
    };
  }

  // Reviewer's queue ----------------------------------------------------------------------------

  /** The reviewer's papers (assignments that still show the paper), with each paper's details. */
  async myAssignments(
    executor: Executor,
    reviewerId: string,
    conferenceId?: string,
    assignmentIds?: string[],
  ) {
    return executor
      .select({
        assignmentId: reviewAssignments.id,
        submission: {
          id: submissions.id,
          paperNo: submissions.paperNo,
          title: submissions.title,
          abstract: submissions.abstract,
          keywords: submissions.keywords,
          details: submissions.details,
          status: submissions.status,
          outcome: submissions.outcome,
          reviewRound: submissions.reviewRound,
          reviewRoundVersion: submissions.reviewRoundVersion,
          conferenceId: submissions.conferenceId,
        },
        conference: {
          slug: conferences.slug,
          acronym: conferences.acronym,
          status: conferences.status,
        },
      })
      .from(reviewAssignments)
      .innerJoin(
        submissions,
        eq(submissions.id, reviewAssignments.submissionId),
      )
      .innerJoin(conferences, eq(conferences.id, submissions.conferenceId))
      .where(
        and(
          eq(reviewAssignments.reviewerId, reviewerId),
          inArray(reviewAssignments.status, [...ACTIVE_ASSIGNMENTS]),
          ne(conferences.status, 'deleted'),
          conferenceId ? eq(submissions.conferenceId, conferenceId) : undefined,
          assignmentIds
            ? inArray(reviewAssignments.id, assignmentIds)
            : undefined,
        ),
      )
      .orderBy(asc(conferences.acronym), asc(submissions.paperNo));
  }

  /** The reviewer's list in one conference cut down to what the filters, counts and sorts read (no abstract, no review text). */
  async myReviewIndex(
    executor: Executor,
    reviewerId: string,
    conferenceId: string,
  ) {
    const rows = await executor
      .select({
        assignmentId: reviewAssignments.id,
        assignmentStatus: reviewAssignments.status,
        dueAt: reviewAssignments.dueAt,
        reviewStatus: reviews.status,
        score: reviews.score,
        paperNo: submissions.paperNo,
        title: submissions.title,
        keywords: submissions.keywords,
        track: sql<string | null>`${submissions.details}->>'track'`,
        presentationType: sql<
          string | null
        >`${submissions.details}->>'presentationType'`,
        submissionStatus: submissions.status,
        acronym: conferences.acronym,
      })
      .from(reviewAssignments)
      .innerJoin(
        submissions,
        eq(submissions.id, reviewAssignments.submissionId),
      )
      .innerJoin(conferences, eq(conferences.id, submissions.conferenceId))
      .leftJoin(reviews, eq(reviews.assignmentId, reviewAssignments.id))
      .where(
        and(
          eq(reviewAssignments.reviewerId, reviewerId),
          eq(submissions.conferenceId, conferenceId),
          ne(conferences.status, 'deleted'),
          notInArray(reviewAssignments.status, ['removed']),
        ),
      );
    return rows;
  }

  // Decision types ------------------------------------------------------------------------------

  async decisionTypes(
    executor: Executor,
    conferenceId: string,
  ): Promise<DecisionTypeRow[]> {
    return executor
      .select()
      .from(decisionTypes)
      .where(eq(decisionTypes.conferenceId, conferenceId))
      .orderBy(asc(decisionTypes.position), asc(decisionTypes.label));
  }

  async decisionTypeLabels(
    executor: Executor,
    decisionTypeId: string | null,
  ): Promise<{ label: string; authorLabel: string | null } | null> {
    if (!decisionTypeId) {
      return null;
    }
    const [row] = await executor
      .select({
        label: decisionTypes.label,
        authorLabel: decisionTypes.authorLabel,
      })
      .from(decisionTypes)
      .where(eq(decisionTypes.id, decisionTypeId));
    return row ?? null;
  }

  /** How many papers use each of these types (as recorded, or as told to the authors). */
  async decisionTypeUse(
    executor: Executor,
    typeIds: readonly string[],
  ): Promise<Map<string, number>> {
    if (typeIds.length === 0) {
      return new Map();
    }
    const ids = [...typeIds];
    const used = await executor
      .select({
        decisionTypeId: submissions.decisionTypeId,
        notifiedDecisionTypeId: submissions.notifiedDecisionTypeId,
      })
      .from(submissions)
      .where(
        or(
          inArray(submissions.decisionTypeId, ids),
          inArray(submissions.notifiedDecisionTypeId, ids),
        ),
      );
    const counts = new Map<string, number>();
    for (const row of used) {
      for (const id of new Set([
        row.decisionTypeId,
        row.notifiedDecisionTypeId,
      ])) {
        if (id && ids.includes(id)) {
          counts.set(id, (counts.get(id) ?? 0) + 1);
        }
      }
    }
    return counts;
  }

  async replaceDecisionTypes(
    tx: Tx,
    conferenceId: string,
    keep: (typeof decisionTypes.$inferInsert & { id: string })[],
    fresh: (typeof decisionTypes.$inferInsert)[],
    remove: readonly string[],
  ): Promise<void> {
    if (remove.length > 0) {
      await tx
        .delete(decisionTypes)
        .where(
          and(
            eq(decisionTypes.conferenceId, conferenceId),
            inArray(decisionTypes.id, [...remove]),
          ),
        );
    }
    for (const row of keep) {
      await tx
        .update(decisionTypes)
        .set({
          label: row.label,
          color: row.color,
          outcome: row.outcome,
          description: row.description,
          authorLabel: row.authorLabel,
          position: row.position,
        })
        .where(
          and(
            eq(decisionTypes.id, row.id),
            eq(decisionTypes.conferenceId, conferenceId),
          ),
        );
    }
    if (fresh.length > 0) {
      await tx.insert(decisionTypes).values(fresh);
    }
  }

  // Conference dates for the emails -----------------------------------------------------------

  async conferenceDates(executor: Executor, conferenceId: string) {
    const [row] = await executor
      .select({
        reviewDeadline: conferences.reviewDeadline,
        notificationDate: conferences.notificationDate,
        cameraReadyDeadline: conferences.cameraReadyDeadline,
      })
      .from(conferences)
      .where(eq(conferences.id, conferenceId));
    return row;
  }

  /** Review progress of every paper of a conference: reviewers on it, reviews sent, their average score. */
  async paperStats(
    executor: Executor,
    conferenceId: string,
  ): Promise<
    Map<
      string,
      {
        reviewersAssigned: number;
        reviewsReceived: number;
        averageScore: number | null;
      }
    >
  > {
    const [assigned, pending, received] = await Promise.all([
      executor
        .select({
          submissionId: reviewAssignments.submissionId,
          n: sql<number>`count(*)::int`,
        })
        .from(reviewAssignments)
        .innerJoin(
          submissions,
          eq(submissions.id, reviewAssignments.submissionId),
        )
        .where(
          and(
            eq(submissions.conferenceId, conferenceId),
            inArray(reviewAssignments.status, [
              'assigned',
              'accepted',
              'submitted',
            ]),
          ),
        )
        .groupBy(reviewAssignments.submissionId),
      executor
        .select({
          submissionId: pendingReviewAssignments.submissionId,
          n: sql<number>`count(*)::int`,
        })
        .from(pendingReviewAssignments)
        .innerJoin(
          submissions,
          eq(submissions.id, pendingReviewAssignments.submissionId),
        )
        .where(eq(submissions.conferenceId, conferenceId))
        .groupBy(pendingReviewAssignments.submissionId),
      executor
        .select({
          submissionId: reviews.submissionId,
          n: sql<number>`count(*)::int`,
          average: sql<number | null>`avg(${reviews.score})::float8`,
        })
        .from(reviews)
        .innerJoin(submissions, eq(submissions.id, reviews.submissionId))
        .where(
          and(
            eq(submissions.conferenceId, conferenceId),
            eq(reviews.status, 'submitted'),
          ),
        )
        .groupBy(reviews.submissionId),
    ]);
    const stats = new Map<
      string,
      {
        reviewersAssigned: number;
        reviewsReceived: number;
        averageScore: number | null;
      }
    >();
    const entry = (id: string) => {
      let e = stats.get(id);
      if (!e) {
        e = { reviewersAssigned: 0, reviewsReceived: 0, averageScore: null };
        stats.set(id, e);
      }
      return e;
    };
    for (const r of assigned) entry(r.submissionId).reviewersAssigned += r.n;
    for (const r of pending) entry(r.submissionId).reviewersAssigned += r.n;
    for (const r of received) {
      const e = entry(r.submissionId);
      e.reviewsReceived = r.n;
      e.averageScore = r.average;
    }
    return stats;
  }
}
