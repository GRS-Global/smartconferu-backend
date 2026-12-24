import { Injectable, type OnModuleInit } from '@nestjs/common';
import { AuditService } from '../../core/audit/audit.service.js';
import type { AuthUser } from '../../core/auth/auth-user.js';
import { DatabaseService } from '../../core/database/database.service.js';
import type { Tx } from '../../core/database/database.types.js';
import { EmailQueueService } from '../../core/email/email-queue.service.js';
import { EmailRecipientsService } from '../../core/email/email-recipients.service.js';
import { AppException } from '../../core/errors/app.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { NotificationsService } from '../../core/notifications/notifications.service.js';
import * as rules from '../../core/rbac/access-rules.js';
import { AccessService } from '../../core/rbac/access.service.js';
import { ScreeningHooks } from '../submissions/screening-hooks.js';
import { screeningCleared } from '../submissions/screening/screening-cleared.js';
import { screeningConfigOf } from '../submissions/screening/screening-rules.js';
import { paperId } from '../submissions/submission.mapper.js';
import {
  type SubmissionRow,
  SubmissionsRepository,
} from '../submissions/submissions.repository.js';
import { SubmissionsService } from '../submissions/submissions.service.js';
import type { StartRoundDto } from './dto/review.dto.js';
import { ReviewEmailsService } from './review-emails.service.js';
import { ReviewRoundsRepository } from './review-rounds.repository.js';
import { timelineOf } from './reminders/review-reminders.js';
import { ReviewsRepository } from './reviews.repository.js';
import { appPaths } from '../../core/http/app-paths.js';

type Json = Record<string, unknown>;
const obj = (v: unknown): Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Json) : {};

const DAY = 86_400_000;
/** Assignments that carry over into the next round (a reviewer who declined or was taken off does not). */
const CARRIED = ['assigned', 'accepted', 'submitted'];

export interface RoundStart {
  round: number;
  paperVersion: number;
  /** Reviewers who were given the revised version. */
  sent: { reviewerId: string; name: string }[];
  /** Reviewers of the earlier round who did not get it, and why (the chair is told). */
  skipped: { reviewerId: string; name: string; reason: string }[];
}

/** The date a new round's reviews are due: the timeline's review days from today, never past the end of the review period. */
function roundDueAt(settings: unknown, now: Date): Date {
  const timeline = timelineOf(obj(settings).reviewTimeline);
  const end = (timeline.closesAt ?? '').slice(0, 10);
  const due = new Date(
    Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate(),
      23,
      59,
      59,
    ) +
      Math.max(1, timeline.reviewDays) * DAY,
  );
  const closes = end ? new Date(`${end}T23:59:59Z`) : null;
  // A review period that is already over does not shorten the new round.
  return closes && closes.getTime() > now.getTime() && closes < due
    ? closes
    : due;
}

/**
 * Review rounds. When the chair asks for a revision and the author sends a new version, the version is
 * screened again, and once it clears the same reviewers get it for round 2 (3, 4 ...): the finished
 * round is kept as a read-only copy (`review_rounds`) and each reviewer's live assignment starts again
 * with an empty review. Each round's reviews and scores stay apart.
 */
@Injectable()
export class ReviewRoundsService implements OnModuleInit {
  constructor(
    private readonly database: DatabaseService,
    private readonly submissions: SubmissionsRepository,
    private readonly papers: SubmissionsService,
    private readonly reviews: ReviewsRepository,
    private readonly rounds: ReviewRoundsRepository,
    private readonly access: AccessService,
    private readonly notifications: NotificationsService,
    private readonly emails: EmailQueueService,
    private readonly recipients: EmailRecipientsService,
    private readonly reviewEmails: ReviewEmailsService,
    private readonly audit: AuditService,
    private readonly hooks: ScreeningHooks,
  ) {}

  onModuleInit(): void {
    this.hooks.register((tx, submissionId, actor) =>
      this.afterScreening(tx, submissionId, actor),
    );
  }

  /**
   * A revised version waiting for its checks: once it has cleared them, the round starts by itself
   * (the conference setting is on, as it is by default) or the chairs are told it is ready.
   */
  private async afterScreening(
    tx: Tx,
    submissionId: string,
    actor: AuthUser,
  ): Promise<void> {
    const submission = await this.submissions.findForUpdate(tx, submissionId);
    if (!submission || !submission.roundPending) {
      return;
    }
    if (submission.status === 'withdrawn') {
      return;
    }
    const settings = await this.submissions.conferenceSettings(
      tx,
      submission.conferenceId,
    );
    const version = await this.submissions.paperVersionCount(tx, submissionId);
    if (
      !screeningCleared(
        submission,
        version,
        screeningConfigOf(settings).settings,
      )
    ) {
      return;
    }
    const policy = obj(obj(settings).reviewPolicy);
    // Off unless the conference turned it on (Review settings).
    if (policy.sameReviewersForRevision !== true) {
      await this.tellChairsReady(tx, submission, version);
      return;
    }
    await this.startRound(tx, submission, actor, null, settings);
  }

  /** The conference does not send revised papers back by itself: the chairs hear it is ready (once per version). */
  private async tellChairsReady(
    tx: Tx,
    submission: SubmissionRow,
    version: number,
  ): Promise<void> {
    const details = obj(submission.details);
    if (details.roundReadyVersion === version) {
      return;
    }
    await this.submissions.update(tx, submission.id, {
      details: { ...details, roundReadyVersion: version },
    });
    const info = (await this.submissions.conferenceInfo(
      tx,
      submission.conferenceId,
    ))!;
    const pid = paperId(info.acronym, submission.paperNo);
    await this.notifications.notifyChairs(tx, submission.conferenceId, {
      kind: 'round_ready',
      title: `${pid} version ${version} is ready for review round ${submission.reviewRound + 1}`,
      body: 'It cleared the checks. Send it to the reviewers of the earlier version.',
      submissionId: submission.id,
      link: appPaths.chairPaper(info.slug, pid, 'review'),
    });
  }

  /** The chair sends the revised version to the earlier reviewers (when the conference does not do it by itself). */
  async startNow(
    user: AuthUser,
    submissionId: string,
    dto: StartRoundDto,
    client: ClientInfo,
  ): Promise<RoundStart> {
    return this.database.transaction(async (tx) => {
      const submission = await this.submissions.findForUpdate(tx, submissionId);
      const access = submission
        ? await this.access.submissionAccess(user, submissionId, tx)
        : undefined;
      if (!submission || !access || !rules.canViewSubmission(access)) {
        throw AppException.notFound('The paper');
      }
      if (!rules.canManageReviews(access)) {
        throw AppException.forbidden(
          'Only a chair of this conference can manage its reviews.',
        );
      }
      if (!submission.roundPending) {
        throw AppException.businessRule(
          'This paper has no revised version waiting for a new review round.',
        );
      }
      const settings = await this.submissions.conferenceSettings(
        tx,
        submission.conferenceId,
      );
      const version = await this.submissions.paperVersionCount(
        tx,
        submissionId,
      );
      if (
        !screeningCleared(
          submission,
          version,
          screeningConfigOf(settings).settings,
        )
      ) {
        throw AppException.businessRule(
          'The new version has not cleared the initial check and plagiarism check yet.',
        );
      }
      const result = await this.startRound(
        tx,
        submission,
        user,
        dto.dueDate ?? null,
        settings,
      );
      await this.audit.record(
        {
          action: 'review.round_started',
          actorId: user.id,
          entityType: 'submission',
          entityId: submissionId,
          client,
          data: { round: result.round, manual: true },
        },
        tx,
      );
      return result;
    });
  }

  /**
   * Closes the current round (keeps a copy of it) and starts the next one with the reviewers who had
   * the paper. Reviewers who declined, were taken off, or are no longer on the committee are left out
   * and listed for the chair.
   */
  private async startRound(
    tx: Tx,
    submission: SubmissionRow,
    actor: AuthUser,
    dueDate: string | null,
    settings: unknown,
  ): Promise<RoundStart> {
    const now = new Date();
    const version = await this.submissions.paperVersionCount(tx, submission.id);
    const next = submission.reviewRound + 1;
    const bundles = await this.reviews.assignmentsOf(tx, {
      submissionId: submission.id,
    });
    const active = await this.rounds.activeReviewerIds(
      tx,
      submission.conferenceId,
      bundles.map((b) => b.assignment.reviewerId),
    );

    // The round that ends: the decision that closed it and every reviewer's part (a copy of their review).
    const decision = await this.rounds.lastDecision(tx, submission.id);
    const closed = await this.rounds.insertRound(tx, {
      submissionId: submission.id,
      round: submission.reviewRound,
      paperVersion: submission.reviewRoundVersion,
      startedAt: bundles.length
        ? new Date(
            Math.min(...bundles.map((b) => b.assignment.assignedAt.getTime())),
          )
        : null,
      outcome: decision?.outcome ?? null,
      decisionTypeId: decision?.decisionTypeId ?? null,
      decisionNote: decision?.note ?? null,
    });
    await this.rounds.insertRoundReviews(
      tx,
      bundles.map((b) => ({
        roundId: closed.id,
        reviewerId: b.assignment.reviewerId,
        assignmentStatus: b.assignment.status,
        assignedAt: b.assignment.assignedAt,
        dueAt: b.assignment.dueAt,
        review: b.review
          ? {
              status: b.review.status,
              score: b.review.score,
              confidence: b.review.confidence,
              recommendation: b.review.recommendation,
              commentsToAuthor: b.review.commentsToAuthor,
              commentsToChair: b.review.commentsToChair,
              answers: b.review.answers,
              sharedWithAuthor: b.review.sharedWithAuthor,
              submittedAt: b.review.submittedAt?.toISOString() ?? null,
              editedByChairAt: b.review.editedByChairAt?.toISOString() ?? null,
              enteredBy: b.review.enteredBy,
            }
          : null,
      })),
    );

    const dueAt = dueDate
      ? new Date(`${dueDate}T23:59:59Z`)
      : roundDueAt(settings, now);
    const result: RoundStart = {
      round: next,
      paperVersion: version,
      sent: [],
      skipped: [],
    };
    const carried = bundles.filter(
      (b) =>
        CARRIED.includes(b.assignment.status) &&
        active.has(b.assignment.reviewerId),
    );
    for (const b of bundles) {
      if (carried.includes(b)) {
        continue;
      }
      const left = !CARRIED.includes(b.assignment.status);
      result.skipped.push({
        reviewerId: b.assignment.reviewerId,
        name: b.reviewer.name,
        reason: left
          ? b.assignment.status === 'declined'
            ? 'declined the paper'
            : 'was taken off the paper'
          : 'is not an active reviewer of this conference any more',
      });
    }
    const ids = carried.map((b) => b.assignment.id);
    await this.rounds.deleteReviewsOf(tx, ids);
    await this.rounds.deleteExtensionsOf(tx, ids);
    const given = [];
    for (const b of carried) {
      given.push(
        await this.reviews.updateAssignment(tx, b.assignment.id, {
          status: 'accepted',
          dueAt,
          assignedAt: now,
          respondedAt: now,
          declineReason: null,
        }),
      );
      result.sent.push({
        reviewerId: b.assignment.reviewerId,
        name: b.reviewer.name,
      });
    }
    await this.submissions.update(tx, submission.id, {
      reviewRound: next,
      reviewRoundVersion: version,
      roundPending: false,
    });

    const info = (await this.submissions.conferenceInfo(
      tx,
      submission.conferenceId,
    ))!;
    const pid = paperId(info.acronym, submission.paperNo);
    for (const a of given) {
      await this.notifications.notify(tx, [a.reviewerId], {
        kind: 'review_assigned',
        title: `Revised paper to review: ${pid} (version ${version})`,
        body: submission.title,
        conferenceId: submission.conferenceId,
        submissionId: submission.id,
        link: `/reviews/${a.id}`,
      });
    }
    if (given.length > 0) {
      const ctx = await this.papers.context(tx, actor, info, submission.id);
      const people = await this.recipients.people(
        tx,
        given.map((a) => a.reviewerId),
      );
      await this.emails.enqueue(
        tx,
        'review_round_started',
        this.reviewEmails.revised(
          ctx,
          given.flatMap((a) => {
            const person = people.get(a.reviewerId);
            return person ? [{ person, dueAt: a.dueAt }] : [];
          }),
          version,
        ),
        { sentBy: actor.id },
      );
    }
    const left = result.skipped.filter(
      (s) => s.reason !== 'declined the paper',
    );
    await this.notifications.notifyChairs(tx, submission.conferenceId, {
      kind: 'round_started',
      title: `${pid}: review round ${next} started (version ${version})`,
      body:
        `${result.sent.length} reviewer${result.sent.length === 1 ? ' has' : 's have'} it.` +
        (result.skipped.length
          ? ` Not sent: ${result.skipped.map((s) => `${s.name} (${s.reason})`).join(', ')}.`
          : '') +
        (left.length
          ? ' Add someone else if the paper needs more reviewers.'
          : ''),
      submissionId: submission.id,
      link: appPaths.chairPaper(info.slug, pid, 'review'),
    });
    return result;
  }
}
