import { Injectable } from '@nestjs/common';
import { and, eq, inArray, ne } from 'drizzle-orm';
import type { AuthUser } from '../../core/auth/auth-user.js';
import { DatabaseService } from '../../core/database/database.service.js';
import {
  profiles,
  reviewAssignments,
  reviewExtensionRequests,
  reviews,
  submissions,
} from '../../core/database/schema/index.js';
import { AppException } from '../../core/errors/app.exception.js';
import * as rules from '../../core/rbac/access-rules.js';
import { AccessService } from '../../core/rbac/access.service.js';
import { buildReviewAnalytics } from './review-analytics.calc.js';
import type { ReviewAnalytics } from './review-analytics.types.js';

const wordsOf = (...texts: Array<string | null>) =>
  texts.join(' ').split(/\s+/).filter(Boolean).length;

/** The Review tab of the chair's Analytics page. Read only; the current review round only. */
@Injectable()
export class ReviewAnalyticsService {
  constructor(
    private readonly database: DatabaseService,
    private readonly access: AccessService,
  ) {}

  async get(user: AuthUser, conferenceId: string): Promise<ReviewAnalytics> {
    const db = this.database.db;
    const access = await this.access.requireConference(user, conferenceId, db);
    if (!rules.isChair(access)) {
      throw AppException.forbidden(
        'Only a chair of this conference can see its analytics.',
      );
    }
    const papers = await db
      .select({
        id: submissions.id,
        paperNo: submissions.paperNo,
        title: submissions.title,
        outcome: submissions.outcome,
      })
      .from(submissions)
      .where(
        and(
          eq(submissions.conferenceId, conferenceId),
          ne(submissions.status, 'draft'),
          ne(submissions.status, 'withdrawn'),
        ),
      );
    const ids = papers.map((p) => p.id);
    if (!ids.length)
      return buildReviewAnalytics([], [], [], new Map(), new Date());

    const [assignments, reviewRows, extensionRows] = await Promise.all([
      db
        .select({
          id: reviewAssignments.id,
          submissionId: reviewAssignments.submissionId,
          reviewerId: reviewAssignments.reviewerId,
          status: reviewAssignments.status,
          assignedAt: reviewAssignments.assignedAt,
          dueAt: reviewAssignments.dueAt,
          respondedAt: reviewAssignments.respondedAt,
          declineReason: reviewAssignments.declineReason,
        })
        .from(reviewAssignments)
        .where(
          and(
            inArray(reviewAssignments.submissionId, ids),
            ne(reviewAssignments.status, 'removed'),
          ),
        ),
      db
        .select({
          assignmentId: reviews.assignmentId,
          submissionId: reviews.submissionId,
          reviewerId: reviews.reviewerId,
          score: reviews.score,
          confidence: reviews.confidence,
          recommendation: reviews.recommendation,
          toAuthor: reviews.commentsToAuthor,
          toChair: reviews.commentsToChair,
          submittedAt: reviews.submittedAt,
        })
        .from(reviews)
        .where(
          and(
            inArray(reviews.submissionId, ids),
            eq(reviews.status, 'submitted'),
          ),
        ),
      db
        .select({
          submissionId: reviewAssignments.submissionId,
          reviewerId: reviewAssignments.reviewerId,
          status: reviewExtensionRequests.status,
          asked: reviewExtensionRequests.requestedDate,
          createdAt: reviewExtensionRequests.createdAt,
        })
        .from(reviewExtensionRequests)
        .innerJoin(
          reviewAssignments,
          eq(reviewAssignments.id, reviewExtensionRequests.assignmentId),
        )
        .where(inArray(reviewAssignments.submissionId, ids)),
    ]);
    const assignedAt = new Map(assignments.map((a) => [a.id, a.assignedAt]));
    const reviewerIds = [...new Set(assignments.map((a) => a.reviewerId))];
    const people = reviewerIds.length
      ? await db
          .select({
            id: profiles.id,
            first: profiles.firstName,
            last: profiles.lastName,
          })
          .from(profiles)
          .where(inArray(profiles.id, reviewerIds))
      : [];
    const names = new Map(
      people.map((p) => [p.id, `${p.first} ${p.last}`.trim()]),
    );

    return buildReviewAnalytics(
      papers,
      assignments.map((a) => ({
        submissionId: a.submissionId,
        reviewerId: a.reviewerId,
        status: a.status as 'assigned' | 'accepted' | 'declined' | 'submitted',
        assignedAt: a.assignedAt,
        dueAt: a.dueAt,
        respondedAt: a.respondedAt,
        declineReason: a.declineReason,
      })),
      reviewRows.flatMap((r) =>
        r.submittedAt
          ? [
              {
                submissionId: r.submissionId,
                reviewerId: r.reviewerId,
                score: r.score,
                confidence: r.confidence,
                recommendation: r.recommendation,
                commentWords: wordsOf(r.toAuthor, r.toChair),
                submittedAt: r.submittedAt,
                assignedAt: assignedAt.get(r.assignmentId) ?? r.submittedAt,
              },
            ]
          : [],
      ),
      names,
      new Date(),
      extensionRows.map((e) => ({
        submissionId: e.submissionId,
        status: e.status,
        // Days between the day the reviewer asked and the date asked for.
        daysAsked: Math.max(
          0,
          Math.round(
            (Date.parse(`${e.asked}T00:00:00Z`) - e.createdAt.getTime()) /
              86_400_000,
          ),
        ),
      })),
      new Set(extensionRows.map((e) => e.reviewerId)).size,
    );
  }
}
