import { Injectable } from '@nestjs/common';
import { and, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import { AuditService } from '../../core/audit/audit.service.js';
import type { AuthUser } from '../../core/auth/auth-user.js';
import { DatabaseService } from '../../core/database/database.service.js';
import type { Executor } from '../../core/database/database.types.js';
import {
  conferenceDeletionRequests,
  conferenceMembers,
  conferences,
  decisionEvents,
  pendingReviewAssignments,
  reviewAssignments,
  reviews,
  sessions,
  submissionFiles,
  submissions,
  users,
} from '../../core/database/schema/index.js';
import { AppException } from '../../core/errors/app.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { FileStorage } from '../../core/storage/file-storage.js';
import { storagePaths } from '../../core/storage/storage-paths.js';

const plural = (n: number, one: string, many: string) =>
  `${n} ${n === 1 ? one : many}`;

/**
 * Deleting the signed-in person's own account. An account that is part of conference records other people depend
 * on (it created a conference, chairs or manages one, submitted a paper, wrote a review, or is named on records such
 * as invitations and decisions) is SOFT deleted: the row, its details, its files and every record stay exactly as
 * they are; only its status becomes "deleted". Nobody can sign in with it any more (every session ends), and its
 * email address stays taken, so no new account can be made with it. Screens show its name with "Deleted user".
 * An account with no such records is removed for good: the user row goes, and the profile, sessions, sign-in
 * tokens, notifications, connected providers and review assignments go with it through the database's own
 * "on delete cascade"; co-author rows only lose the link to the account. The person's uploaded photos are removed too.
 */
@Injectable()
export class AccountDeletionService {
  constructor(
    private readonly database: DatabaseService,
    private readonly audit: AuditService,
    private readonly storage: FileStorage,
  ) {}

  async delete(
    user: AuthUser,
    confirm: string,
    client: ClientInfo,
  ): Promise<void> {
    if (confirm.trim().toUpperCase() !== 'DELETE') {
      throw AppException.validation('Type DELETE to confirm.', [
        { field: 'confirm', errors: ['must be DELETE'] },
      ]);
    }

    const kept = await this.database.transaction(async (tx) => {
      const blockers = await this.blockers(tx, user.id);
      if (blockers.length > 0) {
        // The account is part of conference records (papers, reviews, decisions, teams): it is kept as it is and only
        // its status becomes "deleted". Nobody can sign in with it, and its address can't be used for a new account.
        const [row] = await tx
          .update(users)
          .set({ status: 'deleted' })
          .where(and(eq(users.id, user.id), ne(users.status, 'deleted')))
          .returning({ id: users.id });
        if (!row) {
          throw AppException.notFound('Your account');
        }
        await tx
          .update(sessions)
          .set({ revokedAt: new Date(), revokedReason: 'account_deleted' })
          .where(and(eq(sessions.userId, user.id), isNull(sessions.revokedAt)));
        // A conference whose last working chair is gone is archived, so no new paper arrives while nobody runs it
        // (the other chairs, when there are any, carry on).
        const archived = await tx.execute<{ id: string }>(sql`
          update conferences c set status = 'archived'
          where c.status = 'active'
            and exists (select 1 from conference_members m
                        where m.conference_id = c.id and m.user_id = ${user.id}::uuid
                          and m.role = 'chair' and m.status = 'active')
            and not exists (select 1 from conference_members m2
                            join users u2 on u2.id = m2.user_id
                            where m2.conference_id = c.id and m2.role = 'chair' and m2.status = 'active'
                              and m2.user_id <> ${user.id}::uuid and u2.status = 'active')
          returning c.id`);
        for (const c of archived) {
          await this.audit.record(
            {
              action: 'conference.archived',
              actorId: user.id,
              entityType: 'conference',
              entityId: c.id,
              client,
              data: { reason: 'The chair deleted their account' },
            },
            tx,
          );
        }
        await this.audit.record(
          {
            action: 'account.soft_deleted',
            actorId: user.id,
            entityType: 'user',
            entityId: user.id,
            client,
            data: { records: blockers },
          },
          tx,
        );
        return true;
      }
      const removed = await tx
        .delete(users)
        .where(eq(users.id, user.id))
        .returning({ id: users.id });
      if (removed.length === 0) {
        throw AppException.notFound('Your account');
      }
      // The person is gone, so the record carries no actor and no address, only that it happened.
      await this.audit.record(
        {
          action: 'account.deleted',
          actorId: null,
          entityType: 'user',
          entityId: user.id,
          client,
        },
        tx,
      );
      return false;
    });

    // A kept account keeps its files and details too.
    if (kept) {
      return;
    }
    // After the commit: a failure here must not undo the deletion (files are only left behind).
    await this.storage
      .deleteFolder(storagePaths.userFolder(user.id))
      .catch(() => undefined);
  }

  /** What stands in the way, as sentences ready to show. Empty when the account can be deleted. */
  private async blockers(tx: Executor, userId: string): Promise<string[]> {
    const count = async (
      query: PromiseLike<{ n: number }[]>,
    ): Promise<number> => (await query)[0]?.n ?? 0;
    const n = sql<number>`count(*)::int`;

    const created = await count(
      tx
        .select({ n })
        .from(conferences)
        .where(eq(conferences.createdBy, userId)),
    );
    const roles = await count(
      tx
        .select({ n })
        .from(conferenceMembers)
        .where(
          and(
            eq(conferenceMembers.userId, userId),
            inArray(conferenceMembers.role, [
              'chair',
              'track_chair',
              'cfp_manager',
            ]),
            ne(conferenceMembers.status, 'removed'),
          ),
        ),
    );
    const papers = await count(
      tx
        .select({ n })
        .from(submissions)
        .where(eq(submissions.submitterId, userId)),
    );
    const written = await count(
      tx.select({ n }).from(reviews).where(eq(reviews.reviewerId, userId)),
    );

    // Records that name the person as the one who did something (no cascade: they would block the delete).
    const named = (
      await Promise.all([
        count(
          tx
            .select({ n })
            .from(conferenceDeletionRequests)
            .where(eq(conferenceDeletionRequests.requestedBy, userId)),
        ),
        count(
          tx
            .select({ n })
            .from(conferenceDeletionRequests)
            .where(eq(conferenceDeletionRequests.decidedBy, userId)),
        ),
        count(
          tx
            .select({ n })
            .from(conferenceMembers)
            .where(eq(conferenceMembers.invitedBy, userId)),
        ),
        count(
          tx
            .select({ n })
            .from(decisionEvents)
            .where(eq(decisionEvents.decidedBy, userId)),
        ),
        count(
          tx
            .select({ n })
            .from(pendingReviewAssignments)
            .where(eq(pendingReviewAssignments.assignedBy, userId)),
        ),
        count(
          tx
            .select({ n })
            .from(reviewAssignments)
            .where(eq(reviewAssignments.assignedBy, userId)),
        ),
        count(
          tx.select({ n }).from(reviews).where(eq(reviews.enteredBy, userId)),
        ),
        count(
          tx
            .select({ n })
            .from(submissionFiles)
            .where(eq(submissionFiles.uploadedBy, userId)),
        ),
        count(
          tx
            .select({ n })
            .from(submissions)
            .where(eq(submissions.decidedBy, userId)),
        ),
      ])
    ).reduce((a, b) => a + b, 0);

    return [
      created > 0 &&
        plural(created, 'conference you created', 'conferences you created'),
      roles > 0 &&
        plural(
          roles,
          'conference where you are a chair, track chair or CFP manager',
          'conferences where you are a chair, track chair or CFP manager',
        ),
      papers > 0 &&
        plural(papers, 'paper you submitted', 'papers you submitted'),
      written > 0 && plural(written, 'review you wrote', 'reviews you wrote'),
      named > 0 &&
        plural(
          named,
          'other record you created or decided (invitations, decisions, uploaded files)',
          'other records you created or decided (invitations, decisions, uploaded files)',
        ),
    ].filter((b): b is string => typeof b === 'string');
  }
}
