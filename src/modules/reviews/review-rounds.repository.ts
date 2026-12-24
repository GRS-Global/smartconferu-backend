import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, notInArray, sql } from 'drizzle-orm';
import type { Executor, Tx } from '../../core/database/database.types.js';
import {
  conferenceMembers,
  decisionEvents,
  decisionTypes,
  profiles,
  reviewExtensionRequests,
  reviewRoundReviews,
  reviewRounds,
  reviews,
  submissions,
  users,
} from '../../core/database/schema/index.js';

export type RoundRow = typeof reviewRounds.$inferSelect;
export type RoundReviewRow = typeof reviewRoundReviews.$inferSelect;

/** A review as it was when its round ended (a copy: the live review is replaced by the next round's). */
export interface ReviewSnapshot {
  status: string;
  score: number | null;
  confidence: string | null;
  recommendation: string | null;
  commentsToAuthor: string | null;
  commentsToChair: string | null;
  answers: Record<string, unknown>;
  sharedWithAuthor: boolean;
  submittedAt: string | null;
  editedByChairAt: string | null;
  /** The chair who added it on the reviewer's behalf (absent in rounds that ended before this was kept). */
  enteredBy?: string | null;
}

/** A finished round with the reviewers' part in it. */
export interface RoundBundle {
  round: RoundRow;
  decisionLabel: string | null;
  reviewers: Array<{
    row: RoundReviewRow;
    name: string;
    email: string | null;
  }>;
}

/** Outcomes that are a stage the paper sits in, not a decision. */
const STAGES = ['upload_pending', 'no_decision', 'plagiarism_clear'] as const;

@Injectable()
export class ReviewRoundsRepository {
  /** The accounts among `userIds` who are active reviewers of the conference's committee now. */
  async activeReviewerIds(
    executor: Executor,
    conferenceId: string,
    userIds: readonly string[],
  ): Promise<Set<string>> {
    if (userIds.length === 0) {
      return new Set();
    }
    const rows = await executor
      .select({ userId: conferenceMembers.userId })
      .from(conferenceMembers)
      .where(
        and(
          eq(conferenceMembers.conferenceId, conferenceId),
          eq(conferenceMembers.role, 'reviewer'),
          eq(conferenceMembers.status, 'active'),
          inArray(conferenceMembers.userId, [...userIds]),
        ),
      );
    return new Set(rows.flatMap((r) => (r.userId ? [r.userId] : [])));
  }

  /** Which round each of these papers is in, and which version it reviews. */
  async stateOf(
    executor: Executor,
    submissionIds: readonly string[],
  ): Promise<
    Map<
      string,
      {
        reviewRound: number;
        reviewRoundVersion: number | null;
        roundPending: boolean;
      }
    >
  > {
    if (submissionIds.length === 0) {
      return new Map();
    }
    const rows = await executor
      .select({
        id: submissions.id,
        reviewRound: submissions.reviewRound,
        reviewRoundVersion: submissions.reviewRoundVersion,
        roundPending: submissions.roundPending,
      })
      .from(submissions)
      .where(inArray(submissions.id, [...submissionIds]));
    return new Map(rows.map((r) => [r.id, r]));
  }

  /** The latest decision recorded on the paper (a stage such as "No Decision" is not one). */
  async lastDecision(executor: Executor, submissionId: string) {
    const [row] = await executor
      .select({
        outcome: decisionEvents.outcome,
        decisionTypeId: decisionEvents.decisionTypeId,
        note: decisionEvents.note,
      })
      .from(decisionEvents)
      .where(
        and(
          eq(decisionEvents.submissionId, submissionId),
          notInArray(decisionEvents.outcome, [...STAGES]),
        ),
      )
      .orderBy(desc(decisionEvents.decidedAt))
      .limit(1);
    return row;
  }

  async insertRound(
    tx: Tx,
    values: typeof reviewRounds.$inferInsert,
  ): Promise<RoundRow> {
    const [row] = await tx.insert(reviewRounds).values(values).returning();
    return row;
  }

  async insertRoundReviews(
    tx: Tx,
    rows: Array<typeof reviewRoundReviews.$inferInsert>,
  ): Promise<void> {
    if (rows.length > 0) {
      await tx.insert(reviewRoundReviews).values(rows);
    }
  }

  /** The live reviews of these assignments: the round they belonged to is over and a copy is kept. */
  async deleteReviewsOf(
    tx: Tx,
    assignmentIds: readonly string[],
  ): Promise<void> {
    if (assignmentIds.length > 0) {
      await tx
        .delete(reviews)
        .where(inArray(reviews.assignmentId, [...assignmentIds]));
    }
  }

  /** "Ask for more time" requests of the round that ended: the new round starts clean. */
  async deleteExtensionsOf(
    tx: Tx,
    assignmentIds: readonly string[],
  ): Promise<void> {
    if (assignmentIds.length > 0) {
      await tx
        .delete(reviewExtensionRequests)
        .where(
          inArray(reviewExtensionRequests.assignmentId, [...assignmentIds]),
        );
    }
  }

  /** Finished rounds of these papers, oldest first, with each reviewer's part. */
  async roundsOf(
    executor: Executor,
    submissionIds: readonly string[],
  ): Promise<Map<string, RoundBundle[]>> {
    const result = new Map<string, RoundBundle[]>();
    if (submissionIds.length === 0) {
      return result;
    }
    const rounds = await executor
      .select({
        round: reviewRounds,
        decisionLabel: decisionTypes.label,
      })
      .from(reviewRounds)
      .leftJoin(
        decisionTypes,
        eq(decisionTypes.id, reviewRounds.decisionTypeId),
      )
      .where(inArray(reviewRounds.submissionId, [...submissionIds]))
      .orderBy(asc(reviewRounds.round));
    if (rounds.length === 0) {
      return result;
    }
    const people = await executor
      .select({
        row: reviewRoundReviews,
        name: sql<string>`coalesce(
          nullif(trim(${profiles.firstName} || ' ' || ${profiles.lastName}), ''),
          ${users.email}, 'Reviewer')`,
        email: users.email,
      })
      .from(reviewRoundReviews)
      .innerJoin(users, eq(users.id, reviewRoundReviews.reviewerId))
      .leftJoin(profiles, eq(profiles.id, users.id))
      .where(
        inArray(
          reviewRoundReviews.roundId,
          rounds.map((r) => r.round.id),
        ),
      )
      .orderBy(asc(reviewRoundReviews.assignedAt));
    for (const { round, decisionLabel } of rounds) {
      const list = result.get(round.submissionId) ?? [];
      list.push({
        round,
        decisionLabel,
        reviewers: people
          .filter((p) => p.row.roundId === round.id)
          .map((p) => ({ row: p.row, name: p.name, email: p.email })),
      });
      result.set(round.submissionId, list);
    }
    return result;
  }
}
