import { HttpStatus, Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { conferences, submissions } from '../../core/database/schema/index.js';
import { AuditService } from '../../core/audit/audit.service.js';
import {
  reviewersPerPaperOf,
  reviewLimitsOf,
  reviewPolicyOf,
} from '../../core/policy/conference-policy.js';
import {
  lockedReason,
  offsetMinutes,
  timelineOf,
} from './reminders/review-reminders.js';
import type { AuthUser } from '../../core/auth/auth-user.js';
import { DatabaseService } from '../../core/database/database.service.js';
import type { Executor, Tx } from '../../core/database/database.types.js';
import {
  EmailQueueService,
  type OutgoingEmail,
} from '../../core/email/email-queue.service.js';
import {
  EmailRecipientsService,
  type Person,
} from '../../core/email/email-recipients.service.js';
import { AppException, ErrorCode } from '../../core/errors/app.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { NotificationsService } from '../../core/notifications/notifications.service.js';
import * as rules from '../../core/rbac/access-rules.js';
import type { SubmissionAccess } from '../../core/rbac/access-rules.js';
import { AccessService } from '../../core/rbac/access.service.js';
import { PaperRagService } from '../ai/paper-rag.service.js';
import type { PaperContext } from '../submissions/submission-emails.service.js';
import { paperId } from '../submissions/submission.mapper.js';
import { SubmissionsRepository } from '../submissions/submissions.repository.js';
import { SubmissionsService } from '../submissions/submissions.service.js';
import type {
  DecideExtensionDto,
  MessageReviewerDto,
  RemindReviewerDto,
  SetDueDateDto,
  RequestExtensionDto,
  ReviewFormResponse,
  AssignmentResponse,
  AssignReviewersDto,
  NotifyAssignedDto,
  NotifyAssignedResponse,
  MyAssignmentResponse,
  MyReviewPageResponse,
  MyReviewRowsQuery,
  PaperReviewsResponse,
  RespondToAssignmentDto,
  ReviewFieldsDto,
  ReviewForPersonDto,
  ReviewOnBehalfDto,
  ReviewerSearchPerson,
  ReviewerSearchResponse,
  ReviewBoardResponse,
  ReviewResponse,
  SaveReviewDto,
  SaveReviewResponse,
} from './dto/review.dto.js';
import { normalizeEmail } from '../../core/auth/secrets.js';
import { AuthRepository } from '../auth/auth.repository.js';
import { MembersRepository } from '../conferences/members.repository.js';
import { ReviewEmailsService } from './review-emails.service.js';
import {
  entryOf,
  facetsOf,
  ordered as orderedReviews,
  passes,
  type ReviewContext,
} from './my-review-rows.js';
import { ReviewRoundsRepository } from './review-rounds.repository.js';
import {
  summarize,
  toAssignment,
  toAuthorReviews,
  toPending,
  toRound,
  toReview,
} from './review.mapper.js';
import {
  type AssignmentRow,
  type MemberRow,
  ReviewsRepository,
} from './reviews.repository.js';
import { appPaths } from '../../core/http/app-paths.js';

/** The review form as stored: a save replaces the whole form, as the app sends it whole. */
function reviewValues(dto: ReviewFieldsDto) {
  return {
    score: dto.score ?? null,
    confidence: dto.confidence ?? null,
    recommendation: dto.recommendation ?? null,
    commentsToAuthor: dto.commentsToAuthor ?? null,
    commentsToChair: dto.commentsToChair ?? null,
    answers: dto.answers ?? {},
  };
}

/** What the app's default review form asks for, used when a conference has not made its own. */
const DEFAULT_REQUIRED_ANSWERS = [
  { id: 'f-summary', label: 'Review of the submission' },
  { id: 'f-originality', label: 'Originality' },
  { id: 'f-technical', label: 'Technical quality' },
  { id: 'f-clarity', label: 'Clarity & presentation' },
  { id: 'f-relevance', label: 'Relevance to conference scope' },
  { id: 'f-score', label: 'Overall recommendation' },
  { id: 'f-confidence', label: 'Reviewer confidence' },
];

const endOfDay = (date: string | null | undefined) =>
  date ? new Date(`${date}T23:59:59Z`) : null;

/** Why `adding` more reviewers don't fit on a paper that has `have`, or null when they do. */
function overTarget(
  have: number,
  adding: number,
  target: number,
): string | null {
  if (adding <= 0 || have + adding <= target) {
    return null;
  }
  const plural = (n: number) => `${n} reviewer${n === 1 ? '' : 's'}`;
  return have >= target
    ? `This paper already has ${plural(have)}, the number set in Review settings (Number of reviewers per paper). Take one off first, or raise the number in Review settings.`
    : `This paper has ${plural(have)} and Review settings allows ${target}, so only ${plural(target - have)} more can be assigned.`;
}

const memberLabel = (m: MemberRow) =>
  m.displayName?.trim() || m.invitedEmail || 'This person';

/**
 * Peer review: chairs give papers to reviewers (or queue them for invited reviewers), reviewers
 * accept or decline and write their review, chairs correct, share or write reviews themselves.
 * Every change and its notifications and emails are saved in one transaction.
 *
 * Replaces: respond_to_assignment, set_review_shared, chair_submit_review, chair_edit_review,
 * notify_review_assigned, handle_review_submitted, the author_reviews view, and the
 * reviews_assigned / review_submitted / review_edited_by_chair emails of the old app.
 */
@Injectable()
export class ReviewsService {
  constructor(
    private readonly database: DatabaseService,
    private readonly reviews: ReviewsRepository,
    private readonly submissions: SubmissionsRepository,
    private readonly papers: SubmissionsService,
    private readonly access: AccessService,
    private readonly notifications: NotificationsService,
    private readonly emails: EmailQueueService,
    private readonly recipients: EmailRecipientsService,
    private readonly reviewEmails: ReviewEmailsService,
    private readonly audit: AuditService,
    private readonly rag: PaperRagService,
    private readonly rounds: ReviewRoundsRepository,
    private readonly members: MembersRepository,
    private readonly accounts: AuthRepository,
  ) {}

  // Reading -----------------------------------------------------------------------------------

  /** The conference lets authors read the reviewer feedback the chair shared (Review settings > Share results to authors). */
  private async sharesResults(
    executor: Executor,
    access: SubmissionAccess,
  ): Promise<boolean> {
    const [row] = await executor
      .select({ settings: conferences.settings })
      .from(conferences)
      .where(eq(conferences.id, access.conference.conferenceId));
    return reviewPolicyOf(row?.settings).shareResults;
  }

  /**
   * A paper's reviews as the user may see them: chairs everything, a reviewer their own
   * assignment, authors the reviews the chair shared (anonymised).
   */
  async paperReviews(
    user: AuthUser,
    submissionId: string,
    executor: Executor = this.database.db,
  ): Promise<PaperReviewsResponse> {
    const access = await this.access.requireSubmission(
      user,
      submissionId,
      executor,
    );
    const round = (await this.rounds.stateOf(executor, [submissionId])).get(
      submissionId,
    ) ?? { reviewRound: 1, reviewRoundVersion: null, roundPending: false };
    const finished =
      (await this.rounds.roundsOf(executor, [submissionId])).get(
        submissionId,
      ) ?? [];
    if (rules.canManageReviews(access)) {
      const bundles = await this.reviews.assignmentsOf(executor, {
        submissionId,
      });
      return {
        submissionId,
        ...round,
        rounds: finished.map((r) => toRound(r, null)),
        view: 'chair',
        assignments: bundles.map((b) =>
          toAssignment(b, b.assignment.reviewerId === user.id ? access : null),
        ),
        pending: (await this.reviews.pendingOf(executor, submissionId)).map(
          toPending,
        ),
        authorReviews: [],
        summary: summarize(bundles),
      };
    }
    if (rules.isAuthorOf(access)) {
      return {
        submissionId,
        ...round,
        rounds: [],
        view: 'author',
        assignments: [],
        pending: [],
        // Only once the decision was sent to the authors: a shared review must not tell them the outcome before that.
        authorReviews:
          access.notifiedOutcome !== null &&
          (await this.sharesResults(executor, access))
            ? toAuthorReviews(
                await this.reviews.submittedReviews(executor, submissionId),
              )
            : [],
        summary: null,
      };
    }
    const own = await this.reviews.assignmentsOf(executor, {
      submissionId,
      reviewerId: user.id,
    });
    return {
      submissionId,
      ...round,
      rounds: finished.map((r) => toRound(r, user.id)),
      view: 'reviewer',
      assignments: own.map((b) => toAssignment(b, access)),
      pending: [],
      authorReviews: [],
      summary: null,
    };
  }

  /** The chair's review board: every submitted paper of the conference with its reviewers, their reviews and who is still to join. */
  async reviewBoard(
    user: AuthUser,
    conferenceId: string,
    onlyPaperIds?: string[],
  ): Promise<ReviewBoardResponse> {
    const db = this.database.db;
    const access = await this.access.requireConference(user, conferenceId, db);
    if (!rules.isChair(access)) {
      throw AppException.forbidden(
        'Only a chair of this conference can see its review board.',
      );
    }
    const [allIds, assignments, pending] = await Promise.all([
      this.reviews.submittedPaperIds(db, conferenceId),
      this.reviews.assignmentsOfConference(db, conferenceId, onlyPaperIds),
      this.reviews.pendingOfConference(db, conferenceId, onlyPaperIds),
    ]);
    const ids = onlyPaperIds
      ? allIds.filter((id) => onlyPaperIds.includes(id))
      : allIds;
    const [states, finished] = await Promise.all([
      this.rounds.stateOf(db, ids),
      this.rounds.roundsOf(db, ids),
    ]);
    return {
      conferenceId,
      papers: ids.map((submissionId) => ({
        submissionId,
        reviewRound: states.get(submissionId)?.reviewRound ?? 1,
        reviewRoundVersion:
          states.get(submissionId)?.reviewRoundVersion ?? null,
        roundPending: states.get(submissionId)?.roundPending ?? false,
        rounds: (finished.get(submissionId) ?? []).map((r) => toRound(r, null)),
        assignments: assignments
          .filter((b) => b.assignment.submissionId === submissionId)
          .map((b) => toAssignment(b, null)),
        pending: pending
          .filter((p) => p.pending.submissionId === submissionId)
          .map(toPending),
      })),
    };
  }

  /** The reviewer's queue: every paper given to them (in one conference, or all). */
  async myAssignments(
    user: AuthUser,
    conferenceId?: string,
  ): Promise<MyAssignmentResponse[]> {
    const db = this.database.db;
    const rows = await this.reviews.myAssignments(db, user.id, conferenceId);
    return this.presentMyAssignments(user, rows);
  }

  /** The papers of some of the reviewer's assignments in full (the rows are what `myAssignments` of the repository returned). */
  private async presentMyAssignments(
    user: AuthUser,
    rows: Awaited<ReturnType<ReviewsRepository['myAssignments']>>,
  ): Promise<MyAssignmentResponse[]> {
    const db = this.database.db;
    const bundles = new Map(
      (
        await this.reviews.assignmentsOf(db, {
          ids: rows.map((r) => r.assignmentId),
        })
      ).map((b) => [b.assignment.id, b]),
    );
    const result: MyAssignmentResponse[] = [];
    for (const row of rows) {
      const bundle = bundles.get(row.assignmentId);
      const access = await this.access.submissionAccess(
        user,
        row.submission.id,
        db,
      );
      if (!bundle || !access || !rules.canViewSubmission(access)) {
        continue;
      }
      const details = row.submission.details as Record<string, unknown>;
      result.push(
        Object.assign(toAssignment(bundle, access), {
          paper: {
            id: row.submission.id,
            round: row.submission.reviewRound,
            paperVersion: row.submission.reviewRoundVersion,
            paperId: paperId(row.conference.acronym, row.submission.paperNo),
            title: row.submission.title,
            abstract: row.submission.abstract,
            keywords: row.submission.keywords,
            track: typeof details.track === 'string' ? details.track : null,
            presentationType:
              typeof details.presentationType === 'string'
                ? details.presentationType
                : null,
            conferenceId: row.submission.conferenceId,
            conferenceSlug: row.conference.slug,
            conferenceAcronym: row.conference.acronym,
            outcome: row.submission.outcome,
            withdrawn: row.submission.status === 'withdrawn',
          },
        }),
      );
    }
    return result;
  }

  /**
   * The reviewer's list in one conference, one page at a time: the filters, counts and sorts run over a slim
   * index of all their assignments there, and only the rows of the page (and the "next" paper) are read in full.
   */
  async myAssignmentPage(
    user: AuthUser,
    conferenceId: string,
    query: MyReviewRowsQuery,
  ): Promise<MyReviewPageResponse> {
    const db = this.database.db;
    const [conference] = await db
      .select({
        startDate: conferences.startDate,
        endDate: conferences.endDate,
        reviewDeadline: conferences.reviewDeadline,
      })
      .from(conferences)
      .where(eq(conferences.id, conferenceId));
    if (!conference) throw AppException.notFound('That conference');
    const today = new Date().toISOString().slice(0, 10);
    const shift = (iso: string, days: number) => {
      const d = new Date(`${iso}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() + days);
      return d.toISOString().slice(0, 10);
    };
    const start = conference.startDate?.slice(0, 10) ?? '';
    const ctx: ReviewContext = {
      // A conference without an end date is not over.
      finished: (conference.endDate?.slice(0, 10) || '9999-12-31') < today,
      fallbackDue:
        conference.reviewDeadline?.toISOString().slice(0, 10) ||
        (start ? shift(start, -45) : ''),
      today,
    };
    const index = await this.reviews.myReviewIndex(db, user.id, conferenceId);
    const declined = index.filter((r) => r.assignmentStatus === 'declined');
    const entries = index
      .filter((r) => r.assignmentStatus !== 'declined')
      .map((r) =>
        entryOf(
          {
            assignmentId: r.assignmentId,
            assignmentStatus: r.assignmentStatus,
            dueAt: r.dueAt,
            reviewStatus: r.reviewStatus,
            score: r.score,
            paperNo: r.paperNo,
            label: paperId(r.acronym, r.paperNo),
            title: r.title,
            keywords: r.keywords,
            track: r.track,
            presentationType: r.presentationType,
            withdrawn: r.submissionStatus === 'withdrawn',
          },
          ctx,
        ),
      );
    const sort = query.sort ?? 'status';
    const matching = orderedReviews(
      entries.filter((e) => passes(e, query)),
      sort,
      query.dir,
    );
    const offset = query.offset ?? 0;
    const pageEntries = matching.slice(offset, offset + (query.limit ?? 50));
    const nextEntry = orderedReviews(
      entries.filter(
        (e) => !e.pending && ['overdue', 'draft', 'todo'].includes(e.key),
      ),
      'statusdue',
    )[0];
    const ids = [
      ...pageEntries.map((e) => e.row.assignmentId),
      ...(nextEntry ? [nextEntry.row.assignmentId] : []),
    ];
    const full = await this.presentMyAssignments(
      user,
      ids.length
        ? await this.reviews.myAssignments(db, user.id, conferenceId, ids)
        : [],
    );
    const byId = new Map(full.map((a) => [a.id, a]));
    return {
      rows: pageEntries.flatMap((e) => byId.get(e.row.assignmentId) ?? []),
      total: matching.length,
      facets: facetsOf(entries, declined.length, ctx),
      next: nextEntry ? (byId.get(nextEntry.row.assignmentId) ?? null) : null,
    };
  }

  /** One assignment: its reviewer, or a chair of the conference. 404 for anyone else. */
  async assignment(
    user: AuthUser,
    assignmentId: string,
  ): Promise<AssignmentResponse> {
    const db = this.database.db;
    const bundle = await this.reviews.assignmentOf(db, assignmentId);
    const access =
      bundle &&
      (await this.access.submissionAccess(
        user,
        bundle.assignment.submissionId,
        db,
      ));
    const own = bundle?.assignment.reviewerId === user.id;
    if (
      !bundle ||
      !access ||
      !rules.canViewSubmission(access) ||
      !(own || rules.canManageReviews(access))
    ) {
      throw AppException.notFound('The review assignment');
    }
    return toAssignment(bundle, own ? access : null);
  }

  /**
   * The review form of one assignment: the conference's own form and instructions (kept in its
   * chair-only settings, so they are read here on the reviewer's behalf) and the decision once
   * the authors were told. The assignment's reviewer, or a chair.
   */
  async reviewForm(
    user: AuthUser,
    assignmentId: string,
  ): Promise<ReviewFormResponse> {
    const db = this.database.db;
    const bundle = await this.reviews.assignmentOf(db, assignmentId);
    const access =
      bundle &&
      (await this.access.submissionAccess(
        user,
        bundle.assignment.submissionId,
        db,
      ));
    const own = bundle?.assignment.reviewerId === user.id;
    if (
      !bundle ||
      !access ||
      !rules.canViewSubmission(access) ||
      !(own || rules.canManageReviews(access))
    ) {
      throw AppException.notFound('The review assignment');
    }
    const conferenceId = access.conference.conferenceId;
    const [conference] = await db
      .select({ settings: conferences.settings, details: conferences.details })
      .from(conferences)
      .where(eq(conferences.id, conferenceId));
    const settings = obj(conference?.settings);
    const form = obj(settings.reviewForm);
    const instructions = obj(settings.reviewInstructions);
    const pdf = obj(instructions.pdf);

    let decision: ReviewFormResponse['decision'] = null;
    if (access.notifiedOutcome) {
      const [paper] = await db
        .select({ typeId: submissions.notifiedDecisionTypeId })
        .from(submissions)
        .where(eq(submissions.id, access.submissionId));
      const type = (await this.reviews.decisionTypes(db, conferenceId)).find(
        (t) => t.id === paper?.typeId,
      );
      decision = {
        outcome: access.notifiedOutcome,
        label: type?.label ?? null,
        color: type?.color ?? null,
      };
    }
    const roundState = (
      await this.rounds.stateOf(db, [bundle.assignment.submissionId])
    ).get(bundle.assignment.submissionId);
    const earlier =
      (await this.rounds.roundsOf(db, [bundle.assignment.submissionId])).get(
        bundle.assignment.submissionId,
      ) ?? [];
    return {
      hiddenFields: own ? reviewPolicyOf(settings).hiddenFields : [],
      lockedReason: own
        ? lockedReason(
            bundle.assignment,
            new Date(),
            offsetMinutes(obj(conference?.details).timezone),
            timelineOf(settings.reviewTimeline),
          )
        : null,
      round: roundState?.reviewRound ?? 1,
      paperVersion: roundState?.reviewRoundVersion ?? null,
      previousRounds: earlier.map((r) =>
        toRound(r, bundle.assignment.reviewerId),
      ),
      form: Array.isArray(form.sections) ? form : null,
      instructions: {
        text: typeof instructions.text === 'string' ? instructions.text : '',
        mode: instructions.mode === 'pdf' ? 'pdf' : 'html',
        pdf:
          typeof pdf.path === 'string' && pdf.path
            ? {
                path: pdf.path,
                name:
                  typeof pdf.name === 'string' && pdf.name
                    ? pdf.name
                    : 'Reviewer instructions.pdf',
              }
            : null,
      },
      decision,
    };
  }

  // Chairs assign -------------------------------------------------------------------------------

  /**
   * Gives the paper to committee members: active reviewers get it now ("Papers assigned to you"),
   * invited reviewers get it when they accept the committee invitation. Someone who declined or
   * was taken off the paper gets it again; someone who already has it is left as they are.
   */
  async assign(
    user: AuthUser,
    submissionId: string,
    dto: AssignReviewersDto,
    client: ClientInfo,
  ): Promise<PaperReviewsResponse> {
    const result = await this.assignInTransaction(
      user,
      submissionId,
      dto,
      client,
    );
    // The reviewers will want to read about the paper first: its summary is written now, in the background.
    this.rag.summarizeLater(submissionId, user.id);
    return result;
  }

  /**
   * One email to a reviewer about several papers a chair has just given them (the papers were assigned
   * with holdEmail). Only papers the reviewer really holds (assigned or accepted) in this conference
   * are listed, and only papers this chair may manage.
   */
  async notifyAssigned(
    user: AuthUser,
    conferenceId: string,
    dto: NotifyAssignedDto,
  ): Promise<NotifyAssignedResponse> {
    return this.database.transaction(async (tx) => {
      const [member] = await this.reviews.members(tx, conferenceId, [
        dto.memberId,
      ]);
      if (!member?.userId) {
        throw AppException.notFound('The reviewer');
      }
      const papers: { paperNo: number; title: string; dueAt: Date | null }[] =
        [];
      let first: string | null = null;
      for (const submissionId of dto.submissionIds) {
        const submission = await this.submissions.findForUpdate(
          tx,
          submissionId,
        );
        const access = submission
          ? await this.access.submissionAccess(user, submissionId, tx)
          : undefined;
        if (
          !submission ||
          submission.conferenceId !== conferenceId ||
          !access ||
          !rules.canViewSubmission(access)
        ) {
          throw AppException.notFound('The paper');
        }
        if (!rules.canManageReviews(access)) {
          throw AppException.forbidden(
            'Only a chair of this conference can manage its reviews.',
          );
        }
        const held = (
          await this.reviews.existingAssignments(tx, submissionId, [
            member.userId,
          ])
        ).find((a) => ['assigned', 'accepted'].includes(a.status));
        if (!held) {
          continue;
        }
        first ??= submissionId;
        papers.push({
          paperNo: submission.paperNo,
          title: submission.title,
          dueAt: held.dueAt,
        });
      }
      if (!first || papers.length === 0) {
        return { queued: 0, papers: 0 };
      }
      const ctx = await this.context(tx, user, conferenceId, first);
      const person = (await this.recipients.people(tx, [member.userId])).get(
        member.userId,
      );
      if (!person) {
        return { queued: 0, papers: 0 };
      }
      const dates = await this.reviews.conferenceDates(tx, conferenceId);
      await this.emails.enqueue(
        tx,
        'reviews_assigned',
        [
          this.reviewEmails.assignedMany(
            ctx,
            person,
            papers,
            dates?.reviewDeadline ?? null,
          ),
        ],
        { sentBy: user.id },
      );
      return { queued: 1, papers: papers.length };
    });
  }

  private async assignInTransaction(
    user: AuthUser,
    submissionId: string,
    dto: AssignReviewersDto,
    client: ClientInfo,
  ): Promise<PaperReviewsResponse> {
    return this.database.transaction(async (tx) => {
      const { submission } = await this.lockPaper(
        tx,
        user,
        submissionId,
        'manage',
      );
      if (submission.status === 'withdrawn') {
        throw AppException.businessRule(
          'This paper has been withdrawn, so it takes no reviewers.',
        );
      }
      const members = await this.reviews.members(
        tx,
        submission.conferenceId,
        dto.memberIds,
      );
      if (members.length !== dto.memberIds.length) {
        throw AppException.validation(
          "Some of these people aren't on this conference's committee.",
        );
      }
      const authors = await this.reviews.authorAccounts(tx, submissionId);
      const authorPeople = await this.reviews.authorPeople(tx, submissionId);
      const accounts = await this.reviews.accountPeople(
        tx,
        members.flatMap((m) => (m.userId ? [m.userId] : [])),
      );
      const now: MemberRow[] = [];
      const later: MemberRow[] = [];
      for (const member of members) {
        const kind = rules.reviewerAssignment(member);
        if (kind === null) {
          throw AppException.businessRule(
            `${memberLabel(member)} isn't an active or invited reviewer of this conference.`,
          );
        }
        const account = member.userId ? accounts.get(member.userId) : undefined;
        const conflict = this.conflictOf(
          {
            userId: member.userId,
            email: account?.email ?? member.invitedEmail,
            affiliation: account?.affiliation ?? null,
          },
          authors,
          authorPeople,
        );
        if (conflict) {
          throw AppException.businessRule(
            `${memberLabel(member)} ${conflict}, so they can't review it.`,
          );
        }
        (kind === 'assign' && member.userId ? now : later).push(member);
      }

      // "Number of reviewers per paper" (Review settings): a paper is never given more reviewers than that.
      const settings = await this.submissions.conferenceSettings(
        tx,
        submission.conferenceId,
      );
      const slots = await this.reviews.reviewerSlots(tx, submissionId);
      this.refuseOverTarget(
        slots.reviewerIds.size + slots.memberIds.size,
        now.filter((m) => !slots.reviewerIds.has(m.userId!)).length +
          later.filter((m) => !slots.memberIds.has(m.id)).length,
        reviewersPerPaperOf(settings),
      );

      // "Maximum papers per reviewer" (Review settings): nobody is given more than that.
      const maxLoad = reviewLimitsOf(
        await this.submissions.conferenceSettings(tx, submission.conferenceId),
      ).maxPapersPerReviewer;
      if (maxLoad !== null) {
        const load = await this.reviews.paperLoad(
          tx,
          submission.conferenceId,
          now.map((m) => m.userId!),
        );
        const held = new Set(
          (
            await this.reviews.existingAssignments(
              tx,
              submissionId,
              now.map((m) => m.userId!),
            )
          )
            .filter((a) =>
              ['assigned', 'accepted', 'submitted'].includes(a.status),
            )
            .map((a) => a.reviewerId),
        );
        const full = now.find(
          (m) => !held.has(m.userId!) && (load.get(m.userId!) ?? 0) >= maxLoad,
        );
        if (full) {
          throw AppException.businessRule(
            `${memberLabel(full)} already has ${maxLoad} paper${maxLoad === 1 ? '' : 's'}, the most a reviewer can be given in this conference (Review settings).`,
          );
        }
      }

      const dueAt = endOfDay(dto.dueDate);
      const existing = await this.reviews.existingAssignments(
        tx,
        submissionId,
        now.map((m) => m.userId!),
      );
      const given: AssignmentRow[] = [];
      for (const member of now) {
        const found = existing.find((a) => a.reviewerId === member.userId);
        if (!found) {
          given.push(
            await this.reviews.insertAssignment(tx, {
              submissionId,
              reviewerId: member.userId!,
              dueAt,
              assignedBy: user.id,
              // A paper the chair gives is accepted from the start; the reviewer can still decline it (with a reason).
              status: 'accepted',
              respondedAt: new Date(),
            }),
          );
        } else if (found.status === 'declined' || found.status === 'removed') {
          given.push(
            await this.reviews.updateAssignment(tx, found.id, {
              status: 'accepted',
              dueAt,
              assignedBy: user.id,
              assignedAt: new Date(),
              respondedAt: new Date(),
              declineReason: null,
            }),
          );
        }
      }
      // The first reviewers on the paper: round 1 reviews the version that exists now.
      if (submission.reviewRoundVersion === null && now.length > 0) {
        const version = await this.submissions.paperVersionCount(
          tx,
          submissionId,
        );
        await this.submissions.update(tx, submissionId, {
          reviewRoundVersion: version || null,
        });
      }
      for (const member of later) {
        await this.reviews.upsertPending(tx, {
          submissionId,
          memberId: member.id,
          dueAt,
          assignedBy: user.id,
        });
      }

      if (given.length > 0) {
        const ctx = await this.context(
          tx,
          user,
          submission.conferenceId,
          submissionId,
        );
        const pid = paperId(ctx.conference.acronym, submission.paperNo);
        for (const a of given) {
          await this.notifications.notify(tx, [a.reviewerId], {
            kind: 'review_assigned',
            title: `New paper to review: ${pid}`,
            body: submission.title,
            conferenceId: submission.conferenceId,
            submissionId,
            link: `/reviews/${a.id}`,
          });
        }
        const people = await this.recipients.people(
          tx,
          given.map((a) => a.reviewerId),
        );
        const dates = await this.reviews.conferenceDates(
          tx,
          submission.conferenceId,
        );
        if (!dto.holdEmail) {
          await this.emails.enqueue(
            tx,
            'reviews_assigned',
            this.reviewEmails.assigned(
              ctx,
              given.flatMap((a) => {
                const person = people.get(a.reviewerId);
                return person ? [{ person, dueAt: a.dueAt }] : [];
              }),
              dates?.reviewDeadline ?? null,
            ),
            { sentBy: user.id },
          );
        }
      }
      await this.record(
        tx,
        user,
        client,
        'review.assigned',
        'submission',
        submissionId,
        {
          assigned: given.map((a) => a.reviewerId),
          waiting: later.map((m) => m.id),
        },
      );
      return this.paperReviews(user, submissionId, tx);
    });
  }

  /**
   * Takes the paper away from a reviewer. A sent review stays on record (but no longer counts); a
   * reviewer still working on it is told it left their queue.
   */
  async unassign(
    user: AuthUser,
    assignmentId: string,
    client: ClientInfo,
  ): Promise<PaperReviewsResponse> {
    return this.database.transaction(async (tx) => {
      const assignment = await this.reviews.assignmentForUpdate(
        tx,
        assignmentId,
      );
      if (!assignment) {
        throw AppException.notFound('The review assignment');
      }
      const { submission } = await this.lockPaper(
        tx,
        user,
        assignment.submissionId,
        'manage',
        'The review assignment',
      );
      if (assignment.status === 'removed') {
        throw AppException.businessRule(
          'This reviewer was already taken off the paper.',
        );
      }
      await this.reviews.updateAssignment(tx, assignment.id, {
        status: 'removed',
      });
      const review = await this.reviews.reviewForAssignment(tx, assignment.id);
      const stillWorking =
        assignment.status !== 'declined' && review?.status !== 'submitted';
      if (stillWorking && assignment.reviewerId !== user.id) {
        const ctx = await this.context(
          tx,
          user,
          submission.conferenceId,
          submission.id,
        );
        await this.notifications.notify(tx, [assignment.reviewerId], {
          kind: 'assignment_removed',
          title: `${paperId(ctx.conference.acronym, submission.paperNo)} was removed from your queue`,
          body: submission.title,
          conferenceId: submission.conferenceId,
          submissionId: submission.id,
        });
        const reviewer = (
          await this.recipients.people(tx, [assignment.reviewerId])
        ).get(assignment.reviewerId);
        if (reviewer) {
          await this.emails.enqueue(
            tx,
            'assignment_removed',
            this.reviewEmails.removed(ctx, reviewer),
            {
              sentBy: user.id,
            },
          );
        }
      }
      await this.record(
        tx,
        user,
        client,
        'review.unassigned',
        'submission',
        submission.id,
        {
          assignmentId,
          reviewerId: assignment.reviewerId,
        },
      );
      return this.paperReviews(user, submission.id, tx);
    });
  }

  /** Drops a paper waiting for an invited reviewer. */
  async removePending(
    user: AuthUser,
    pendingId: string,
    client: ClientInfo,
  ): Promise<PaperReviewsResponse> {
    return this.database.transaction(async (tx) => {
      const row = await this.reviews.pendingById(tx, pendingId);
      if (!row) {
        throw AppException.notFound('The waiting assignment');
      }
      await this.lockPaper(
        tx,
        user,
        row.pending.submissionId,
        'manage',
        'The waiting assignment',
      );
      await this.reviews.deletePending(tx, pendingId);
      await this.record(
        tx,
        user,
        client,
        'review.pending_removed',
        'submission',
        row.pending.submissionId,
        {
          memberId: row.pending.memberId,
        },
      );
      return this.paperReviews(user, row.pending.submissionId, tx);
    });
  }

  // Reviewers -----------------------------------------------------------------------------------

  /** The reviewer accepts or declines a paper given to them. Chairs hear about a decline. */
  async respond(
    user: AuthUser,
    assignmentId: string,
    dto: RespondToAssignmentDto,
    client: ClientInfo,
  ): Promise<AssignmentResponse> {
    return this.database.transaction(async (tx) => {
      const { assignment, access, submission } = await this.ownAssignment(
        tx,
        user,
        assignmentId,
      );
      if (assignment.status === 'accepted' && dto.accept) {
        return this.reloadAssignment(tx, user, assignment.id, access); // already accepted when the chair gave it
      }
      if (
        assignment.status !== 'assigned' &&
        assignment.status !== 'accepted'
      ) {
        throw AppException.businessRule(
          assignment.status === 'submitted'
            ? 'Your review is already sent, so the paper can no longer be declined.'
            : 'You have already answered for this paper.',
        );
      }
      if (submission.status === 'withdrawn') {
        throw AppException.businessRule('This paper has been withdrawn.');
      }
      if (!dto.accept && !dto.reason?.trim()) {
        throw AppException.validation(
          'Tell the chair why you are declining this paper.',
          [
            {
              field: 'reason',
              errors: ['Tell the chair why you are declining this paper.'],
            },
          ],
        );
      }
      await this.reviews.updateAssignment(tx, assignment.id, {
        status: dto.accept ? 'accepted' : 'declined',
        respondedAt: new Date(),
        declineReason: dto.accept ? null : (dto.reason ?? null),
      });
      if (!dto.accept) {
        const me = (await this.recipients.people(tx, [user.id])).get(user.id);
        await this.notifications.notifyChairs(tx, submission.conferenceId, {
          kind: 'assignment_declined',
          title: `${me?.name ?? 'A reviewer'} declined a paper: ${submission.title}`,
          body: dto.reason ?? null,
          submissionId: submission.id,
        });
      }
      await this.record(
        tx,
        user,
        client,
        dto.accept ? 'review.accepted' : 'review.declined',
        'submission',
        submission.id,
        {
          assignmentId,
        },
      );
      return this.reloadAssignment(tx, user, assignment.id, access);
    });
  }

  /**
   * "Ask for more time": the reviewer asks a chair to move their deadline on one paper. One
   * request may wait at a time; the chairs are told (bell and email).
   */
  async requestExtension(
    user: AuthUser,
    assignmentId: string,
    dto: RequestExtensionDto,
    client: ClientInfo,
  ): Promise<AssignmentResponse> {
    return this.database.transaction(async (tx) => {
      const { assignment, access, submission } = await this.ownAssignment(
        tx,
        user,
        assignmentId,
      );
      if (assignment.status === 'submitted') {
        throw AppException.businessRule(
          'Your review is already sent, so there is no deadline to move.',
        );
      }
      if (
        assignment.status !== 'assigned' &&
        assignment.status !== 'accepted'
      ) {
        throw AppException.businessRule(
          'This paper is no longer assigned to you.',
        );
      }
      if (submission.status === 'withdrawn') {
        throw AppException.businessRule('This paper has been withdrawn.');
      }
      if (!rules.canEditOwnReview(access)) {
        throw AppException.businessRule(
          'The paper already has a decision, so its review deadline no longer matters.',
        );
      }
      if (await this.reviews.openExtension(tx, assignment.id)) {
        throw AppException.businessRule(
          'You already have a request waiting for the chair.',
        );
      }
      const [conference] = await tx
        .select({ reviewDeadline: conferences.reviewDeadline })
        .from(conferences)
        .where(eq(conferences.id, submission.conferenceId));
      const current = assignment.dueAt ?? conference?.reviewDeadline ?? null;
      const currentDay = current ? current.toISOString().slice(0, 10) : null;
      if (dto.date < new Date().toISOString().slice(0, 10)) {
        throw AppException.businessRule(
          'Choose a date that is not in the past.',
        );
      }
      if (currentDay && dto.date <= currentDay) {
        throw AppException.businessRule(
          `Choose a date after the current deadline (${currentDay}).`,
        );
      }
      await this.reviews.insertExtension(tx, {
        assignmentId: assignment.id,
        requestedDate: dto.date,
        reason: dto.reason ?? null,
      });
      const ctx = await this.context(
        tx,
        user,
        submission.conferenceId,
        submission.id,
      );
      const pid = paperId(ctx.conference.acronym, submission.paperNo);
      await this.notifications.notifyChairs(tx, submission.conferenceId, {
        kind: 'extension_request',
        title: `${ctx.actor.name} asks for more time on ${pid}`,
        body: `Until ${dto.date}${dto.reason ? `: ${dto.reason}` : ''}`,
        submissionId: submission.id,
        link: appPaths.chairPaper(ctx.conference.slug, pid, 'review'),
      });
      const chairs = await this.recipients.chairs(tx, submission.conferenceId);
      const me = (await this.recipients.people(tx, [user.id])).get(user.id);
      if (me) {
        await this.emails.enqueue(
          tx,
          'review_extension_requested',
          this.reviewEmails.extensionRequested(ctx, me, chairs, {
            date: dto.date,
            reason: dto.reason ?? null,
            currentDue: currentDay,
          }),
          { sentBy: user.id },
        );
      }
      await this.record(
        tx,
        user,
        client,
        'review.extension_requested',
        'submission',
        submission.id,
        { assignmentId, date: dto.date },
      );
      return this.reloadAssignment(tx, user, assignment.id, access);
    });
  }

  /** A chair moves one reviewer's deadline on one paper; the reviewer is told (bell and email). */
  async setDueDate(
    user: AuthUser,
    assignmentId: string,
    dto: SetDueDateDto,
    client: ClientInfo,
  ): Promise<AssignmentResponse> {
    return this.database.transaction(async (tx) => {
      const assignment = await this.reviews.assignmentForUpdate(
        tx,
        assignmentId,
      );
      const access =
        assignment &&
        (await this.access.submissionAccess(user, assignment.submissionId, tx));
      if (
        !assignment ||
        !access ||
        !rules.canViewSubmission(access) ||
        !rules.canManageReviews(access)
      ) {
        throw AppException.notFound('The review assignment');
      }
      if (
        assignment.status !== 'assigned' &&
        assignment.status !== 'accepted'
      ) {
        throw AppException.businessRule(
          'This reviewer has already sent the review, or is no longer on the paper.',
        );
      }
      if (dto.date < new Date().toISOString().slice(0, 10)) {
        throw AppException.businessRule(
          'Choose a date that is not in the past.',
        );
      }
      await this.reviews.updateAssignment(tx, assignment.id, {
        dueAt: new Date(`${dto.date}T23:59:59Z`),
      });
      const submission = (await this.submissions.findForUpdate(
        tx,
        assignment.submissionId,
      ))!;
      const ctx = await this.context(
        tx,
        user,
        submission.conferenceId,
        submission.id,
      );
      const pid = paperId(ctx.conference.acronym, submission.paperNo);
      await this.notifications.notify(tx, [assignment.reviewerId], {
        kind: 'due_date_changed',
        title: `New review deadline for ${pid}: ${dto.date}`,
        body: null,
        conferenceId: submission.conferenceId,
        submissionId: submission.id,
        link: `/reviews/${assignment.id}`,
      });
      const reviewer = (
        await this.recipients.people(tx, [assignment.reviewerId])
      ).get(assignment.reviewerId);
      if (reviewer) {
        await this.emails.enqueue(
          tx,
          'review_due_date_changed',
          this.reviewEmails.dueDateChanged(ctx, reviewer, dto.date),
          { sentBy: user.id },
        );
      }
      await this.record(
        tx,
        user,
        client,
        'review.due_date_changed',
        'submission',
        submission.id,
        { assignmentId: assignment.id, date: dto.date },
      );
      return this.reloadAssignment(tx, user, assignment.id, null);
    });
  }

  /** The chair reminds one reviewer about one paper (bell and email); only while the review is not sent. */
  async remind(
    user: AuthUser,
    assignmentId: string,
    dto: RemindReviewerDto,
    client: ClientInfo,
  ): Promise<void> {
    await this.tellReviewer(user, assignmentId, client, {
      action: 'review.reminded',
      kind: 'review_reminder',
      event: 'review_reminder',
      title: (pid) => `Reminder: your review of ${pid} is waiting`,
      body: dto.note || null,
      email: (ctx, reviewer, due) =>
        this.reviewEmails.reminder(ctx, reviewer, {
          dueAt: due,
          note: dto.note || null,
        }),
    });
  }

  /** The chair writes to one reviewer about one paper (bell and email). */
  async messageReviewer(
    user: AuthUser,
    assignmentId: string,
    dto: MessageReviewerDto,
    client: ClientInfo,
  ): Promise<void> {
    await this.tellReviewer(user, assignmentId, client, {
      action: 'review.messaged',
      kind: 'reviewer_message',
      event: 'reviewer_message',
      title: (pid) => `Message from the chair about ${pid}`,
      body: dto.message,
      email: (ctx, reviewer) =>
        this.reviewEmails.chairMessage(ctx, reviewer, dto.message),
    });
  }

  private async tellReviewer(
    user: AuthUser,
    assignmentId: string,
    client: ClientInfo,
    what: {
      action: string;
      kind: string;
      event: string;
      title: (paperId: string) => string;
      body: string | null;
      email: (
        ctx: Awaited<ReturnType<ReviewsService['context']>>,
        reviewer: Person,
        due: Date | null,
      ) => OutgoingEmail;
    },
  ): Promise<void> {
    await this.database.transaction(async (tx) => {
      const assignment = await this.reviews.assignmentForUpdate(
        tx,
        assignmentId,
      );
      const access =
        assignment &&
        (await this.access.submissionAccess(user, assignment.submissionId, tx));
      if (
        !assignment ||
        !access ||
        !rules.canViewSubmission(access) ||
        !rules.canManageReviews(access)
      ) {
        throw AppException.notFound('The review assignment');
      }
      if (
        assignment.status !== 'assigned' &&
        assignment.status !== 'accepted'
      ) {
        throw AppException.businessRule(
          'This reviewer has already sent the review, or is no longer on the paper.',
        );
      }
      const submission = (await this.submissions.findForUpdate(
        tx,
        assignment.submissionId,
      ))!;
      const ctx = await this.context(
        tx,
        user,
        submission.conferenceId,
        submission.id,
      );
      const pid = paperId(ctx.conference.acronym, submission.paperNo);
      await this.notifications.notify(tx, [assignment.reviewerId], {
        kind: what.kind,
        title: what.title(pid),
        body: what.body,
        conferenceId: submission.conferenceId,
        submissionId: submission.id,
        link: `/reviews/${assignment.id}`,
      });
      const reviewer = (
        await this.recipients.people(tx, [assignment.reviewerId])
      ).get(assignment.reviewerId);
      if (reviewer) {
        await this.emails.enqueue(
          tx,
          what.event,
          what.email(ctx, reviewer, assignment.dueAt ?? null),
          { sentBy: user.id },
        );
      }
      await this.record(
        tx,
        user,
        client,
        what.action,
        'submission',
        submission.id,
        { assignmentId: assignment.id },
      );
    });
  }

  /**
   * A chair answers a request: approving moves the reviewer's deadline on that paper to the date
   * asked for; either way the reviewer is told. Only a request that is still waiting.
   */
  async decideExtension(
    user: AuthUser,
    extensionId: string,
    dto: DecideExtensionDto,
    client: ClientInfo,
  ): Promise<AssignmentResponse> {
    return this.database.transaction(async (tx) => {
      const extension = await this.reviews.extensionForUpdate(tx, extensionId);
      const bundle =
        extension &&
        (await this.reviews.assignmentOf(tx, extension.assignmentId));
      const access =
        bundle &&
        (await this.access.submissionAccess(
          user,
          bundle.assignment.submissionId,
          tx,
        ));
      if (
        !extension ||
        !bundle ||
        !access ||
        !rules.canViewSubmission(access) ||
        !rules.canManageReviews(access)
      ) {
        throw AppException.notFound('The request');
      }
      if (extension.status !== 'pending') {
        throw AppException.businessRule(
          'This request has already been answered.',
        );
      }
      await this.reviews.updateExtension(tx, extension.id, {
        status: dto.approve ? 'approved' : 'declined',
        decidedBy: user.id,
        decidedAt: new Date(),
        note: dto.note ?? null,
      });
      if (dto.approve) {
        // The date asked for is the end of that day, like the conference's own deadlines.
        await this.reviews.updateAssignment(tx, bundle.assignment.id, {
          dueAt: new Date(`${extension.requestedDate}T23:59:59Z`),
        });
      }
      const submission = (await this.submissions.findForUpdate(
        tx,
        bundle.assignment.submissionId,
      ))!;
      const ctx = await this.context(
        tx,
        user,
        submission.conferenceId,
        submission.id,
      );
      const pid = paperId(ctx.conference.acronym, submission.paperNo);
      await this.notifications.notify(tx, [bundle.assignment.reviewerId], {
        kind: 'extension_decision',
        title: dto.approve
          ? `More time approved for ${pid}: due ${extension.requestedDate}`
          : `More time for ${pid} was not approved`,
        body: dto.note ?? null,
        conferenceId: submission.conferenceId,
        submissionId: submission.id,
        link: `/reviews/${bundle.assignment.id}`,
      });
      const reviewer = (
        await this.recipients.people(tx, [bundle.assignment.reviewerId])
      ).get(bundle.assignment.reviewerId);
      if (reviewer) {
        await this.emails.enqueue(
          tx,
          'review_extension_decided',
          this.reviewEmails.extensionDecided(ctx, reviewer, {
            approved: dto.approve,
            date: extension.requestedDate,
            note: dto.note ?? null,
          }),
          { sentBy: user.id },
        );
      }
      await this.record(
        tx,
        user,
        client,
        dto.approve ? 'review.extension_approved' : 'review.extension_declined',
        'submission',
        submission.id,
        { assignmentId: bundle.assignment.id, date: extension.requestedDate },
      );
      return this.reloadAssignment(tx, user, bundle.assignment.id, null);
    });
  }

  /**
   * Saves the reviewer's form: a draft, or sent to the chairs. A sent review can be corrected
   * (sent again) until the paper has a decision; a draft save never takes a sent review back.
   * The first time it is sent the assignment is done and the thank-you, chair and "ready for
   * decision" emails go out.
   */
  /**
   * A review is sent only with every required question of the conference's review form answered
   * (the app's own form refuses it too; the API must not take less). The default form is used when
   * the conference has none of its own.
   */
  private async requireRequiredAnswers(
    executor: Executor,
    conferenceId: string,
    answers: Record<string, unknown>,
    /** The reviewer's own review: the fields hidden from reviewers are not asked, so they are not required. */
    skipHidden = false,
  ): Promise<void> {
    const [conference] = await executor
      .select({ settings: conferences.settings })
      .from(conferences)
      .where(eq(conferences.id, conferenceId));
    const hidden = skipHidden
      ? reviewPolicyOf(conference?.settings).hiddenFields
      : [];
    const form = obj(obj(conference?.settings).reviewForm);
    const required: { id: string; label: string }[] = Array.isArray(
      form.sections,
    )
      ? form.sections.flatMap((s: unknown) => {
          const fields = obj(s).fields;
          return Array.isArray(fields)
            ? fields
                .map((f) => obj(f))
                .filter((f) => f.required === true && typeof f.id === 'string')
                .map((f) => ({
                  id: f.id as string,
                  label:
                    typeof f.label === 'string' ? f.label : (f.id as string),
                }))
            : [];
        })
      : DEFAULT_REQUIRED_ANSWERS;
    const answered = (v: unknown) =>
      Array.isArray(v)
        ? v.length > 0
        : typeof v === 'string'
          ? v.trim() !== ''
          : typeof v === 'number' || typeof v === 'boolean';
    const missing = required.filter(
      (f) => !hidden.includes(f.id) && !answered(answers[f.id]),
    );
    if (missing.length) {
      throw AppException.validation(
        `Answer every required question before sending: ${missing.map((f) => f.label).join(', ')}.`,
        missing.map((f) => ({
          field: `answers.${f.id}`,
          errors: ['This question is required.'],
        })),
      );
    }
  }

  async saveReview(
    user: AuthUser,
    assignmentId: string,
    dto: SaveReviewDto,
    client: ClientInfo,
  ): Promise<SaveReviewResponse> {
    return this.database.transaction(async (tx) => {
      const { assignment, access, submission } = await this.ownAssignment(
        tx,
        user,
        assignmentId,
      );
      const existing = await this.reviews.reviewForAssignment(
        tx,
        assignment.id,
      );
      if (existing?.status === 'submitted' && !dto.submit) {
        return Object.assign(
          await this.reloadAssignment(tx, user, assignment.id, access),
          { firstSubmit: false },
        );
      }
      const allowed = existing
        ? rules.canEditOwnReview(access)
        : rules.canWriteReview(access) && rules.canEditOwnReview(access);
      if (!allowed) {
        throw AppException.businessRule(
          submission.status === 'withdrawn'
            ? 'This paper has been withdrawn, so its review can no longer be changed.'
            : rules.REVIEW_EDITABLE_OUTCOMES.includes(
                  submission.outcome as (typeof rules.REVIEW_EDITABLE_OUTCOMES)[number],
                )
              ? 'This paper is no longer open for your review.'
              : "This review can't be changed any more — the paper already has a decision.",
        );
      }
      if (dto.submit) {
        await this.requireRequiredAnswers(
          tx,
          access.conference.conferenceId,
          dto.answers ?? {},
          true,
        );
      }
      if (existing?.status !== 'submitted') {
        const locked = await this.lockOf(
          tx,
          access.conference.conferenceId,
          assignment,
        );
        if (locked) {
          throw AppException.businessRule(locked);
        }
      }
      const firstSubmit = dto.submit && existing?.status !== 'submitted';
      const values = {
        ...reviewValues(dto),
        status: dto.submit ? ('submitted' as const) : ('draft' as const),
        submittedAt: firstSubmit ? new Date() : (existing?.submittedAt ?? null),
      };
      const review = existing
        ? await this.reviews.updateReview(tx, existing.id, values)
        : await this.reviews.insertReview(tx, {
            ...values,
            assignmentId: assignment.id,
            submissionId: submission.id,
            reviewerId: user.id,
          });

      if (firstSubmit) {
        await this.reviews.updateAssignment(tx, assignment.id, {
          status: 'submitted',
          respondedAt: assignment.respondedAt ?? new Date(),
        });
        const ctx = await this.context(
          tx,
          user,
          submission.conferenceId,
          submission.id,
        );
        const pid = paperId(ctx.conference.acronym, submission.paperNo);
        await this.notifications.notifyChairs(tx, submission.conferenceId, {
          kind: 'review_submitted',
          title: `New review of ${pid}`,
          body: `${ctx.actor.name} sent a review of ${submission.title}`,
          submissionId: submission.id,
          link: appPaths.chairPaper(ctx.conference.slug, pid, 'review'),
        });
        await this.emails.enqueue(
          tx,
          'review_submitted',
          await this.reviewEmails.submitted(
            tx,
            ctx,
            review,
            ctx.actor,
            await this.reviews.reviewProgress(tx, submission.id),
          ),
          { sentBy: user.id },
        );
      }
      await this.record(
        tx,
        user,
        client,
        dto.submit ? 'review.submitted' : 'review.draft_saved',
        'review',
        review.id,
        {
          submissionId: submission.id,
          firstSubmit,
        },
      );
      return Object.assign(
        await this.reloadAssignment(tx, user, assignment.id, access),
        { firstSubmit },
      );
    });
  }

  // Chairs and reviews --------------------------------------------------------------------------

  /** A chair corrects a review the reviewer has sent; the reviewer is told (not for their own). */
  async chairEdit(
    user: AuthUser,
    reviewId: string,
    dto: ReviewFieldsDto,
    client: ClientInfo,
  ): Promise<AssignmentResponse> {
    return this.database.transaction(async (tx) => {
      const review = await this.reviews.reviewForUpdate(tx, reviewId);
      if (!review) {
        throw AppException.notFound('The review');
      }
      const { access, submission } = await this.lockPaper(
        tx,
        user,
        review.submissionId,
        'manage',
        'The review',
      );
      if (!rules.canChairEditReview(access, review.status)) {
        throw AppException.businessRule(
          review.status !== 'submitted'
            ? 'Only a review the reviewer has sent can be edited.'
            : 'This paper has been withdrawn, so its reviews can no longer be changed.',
        );
      }
      await this.reviews.updateReview(tx, review.id, {
        ...reviewValues(dto),
        editedByChairAt: new Date(),
      });
      if (review.reviewerId !== user.id) {
        const ctx = await this.context(
          tx,
          user,
          submission.conferenceId,
          submission.id,
        );
        await this.notifications.notify(tx, [review.reviewerId], {
          kind: 'review_edited',
          title: `The chair edited your review of ${paperId(ctx.conference.acronym, submission.paperNo)}`,
          body: 'Open the review to see the updated version.',
          conferenceId: submission.conferenceId,
          submissionId: submission.id,
          link: `/reviews/${review.assignmentId}`,
        });
        const reviewer = (
          await this.recipients.people(tx, [review.reviewerId])
        ).get(review.reviewerId);
        if (reviewer) {
          await this.emails.enqueue(
            tx,
            'review_edited_by_chair',
            this.reviewEmails.editedByChair(ctx, reviewer),
            { sentBy: user.id },
          );
        }
      }
      await this.record(
        tx,
        user,
        client,
        'review.edited_by_chair',
        'review',
        review.id,
        {
          submissionId: submission.id,
        },
      );
      return this.reloadAssignment(tx, user, review.assignmentId, null);
    });
  }

  /**
   * A chair reviews the paper themselves: the first save creates their (already accepted)
   * assignment and sent review, later saves change it. It counts like any other review.
   */
  async chairReview(
    user: AuthUser,
    submissionId: string,
    dto: ReviewFieldsDto,
    client: ClientInfo,
  ): Promise<AssignmentResponse> {
    return this.database.transaction(async (tx) => {
      const { access } = await this.lockPaper(tx, user, submissionId, 'manage');
      if (!rules.canReviewAsChair(access)) {
        throw AppException.businessRule("This paper isn't open for review.");
      }
      const [found] = await this.reviews.existingAssignments(tx, submissionId, [
        user.id,
      ]);
      let assignment = found;
      if (!assignment) {
        assignment = await this.reviews.insertAssignment(tx, {
          submissionId,
          reviewerId: user.id,
          status: 'accepted',
          respondedAt: new Date(),
          assignedBy: null,
        });
      } else if (
        assignment.status === 'declined' ||
        assignment.status === 'removed'
      ) {
        assignment = await this.reviews.updateAssignment(tx, assignment.id, {
          status: 'accepted',
          respondedAt: new Date(),
        });
      }
      const existing = await this.reviews.reviewForAssignment(
        tx,
        assignment.id,
      );
      const values = {
        ...reviewValues(dto),
        status: 'submitted' as const,
        submittedAt: existing?.submittedAt ?? new Date(),
      };
      const review = existing
        ? await this.reviews.updateReview(tx, existing.id, values)
        : await this.reviews.insertReview(tx, {
            ...values,
            assignmentId: assignment.id,
            submissionId,
            reviewerId: user.id,
          });
      if (assignment.status !== 'submitted') {
        await this.reviews.updateAssignment(tx, assignment.id, {
          status: 'submitted',
        });
      }
      await this.record(
        tx,
        user,
        client,
        'review.chair_review_saved',
        'review',
        review.id,
        {
          submissionId,
        },
      );
      return this.reloadAssignment(
        tx,
        user,
        assignment.id,
        await this.access.requireSubmission(user, submissionId, tx),
      );
    });
  }

  /**
   * A chair adds the review of a reviewer who hasn't sent one (it came by email, say): it is saved as
   * that reviewer's own sent review, marked with the chair who added it, and the reviewer is told.
   * A review the reviewer has sent meanwhile is never replaced; their draft only when asked to.
   */
  async reviewOnBehalf(
    user: AuthUser,
    assignmentId: string,
    dto: ReviewOnBehalfDto,
    client: ClientInfo,
  ): Promise<AssignmentResponse> {
    return this.database.transaction((tx) =>
      this.addOnBehalf(tx, user, assignmentId, dto, client, false),
    );
  }

  private async addOnBehalf(
    tx: Tx,
    user: AuthUser,
    assignmentId: string,
    { replaceDraft, ...dto }: ReviewOnBehalfDto,
    client: ClientInfo,
    /** Their account was made a moment ago: the email says how to use it. */
    newAccount: boolean,
  ): Promise<AssignmentResponse> {
    const assignment = await this.reviews.assignmentForUpdate(tx, assignmentId);
    if (!assignment) {
      throw AppException.notFound('The review assignment');
    }
    const { access, submission } = await this.lockPaper(
      tx,
      user,
      assignment.submissionId,
      'manage',
      'The review assignment',
    );
    if (assignment.reviewerId === user.id) {
      throw AppException.businessRule(
        'This is your own review. Use "Add review" to write it.',
      );
    }
    if (!rules.canReviewAsChair(access)) {
      throw AppException.businessRule("This paper isn't open for review.");
    }
    const existing = await this.reviews.reviewForAssignment(tx, assignment.id);
    if (existing?.status === 'submitted') {
      throw AppException.conflict(
        'This reviewer has already sent their review. Open it to see or edit it.',
      );
    }
    if (assignment.status === 'declined' || assignment.status === 'removed') {
      throw AppException.businessRule(
        'This reviewer is no longer on the paper.',
      );
    }
    if (existing && !replaceDraft) {
      throw new AppException(
        HttpStatus.CONFLICT,
        ErrorCode.REVIEW_DRAFT_EXISTS,
        'This reviewer has already started a draft. Adding the review replaces it.',
      );
    }
    await this.requireRequiredAnswers(
      tx,
      access.conference.conferenceId,
      dto.answers ?? {},
      true,
    );
    const now = new Date();
    const values = {
      ...reviewValues(dto),
      status: 'submitted' as const,
      submittedAt: now,
      enteredBy: user.id,
    };
    const review = existing
      ? await this.reviews.updateReview(tx, existing.id, values)
      : await this.reviews.insertReview(tx, {
          ...values,
          assignmentId: assignment.id,
          submissionId: submission.id,
          reviewerId: assignment.reviewerId,
        });
    await this.reviews.updateAssignment(tx, assignment.id, {
      status: 'submitted',
      respondedAt: assignment.respondedAt ?? now,
    });
    const ctx = await this.context(
      tx,
      user,
      submission.conferenceId,
      submission.id,
    );
    await this.notifications.notify(tx, [assignment.reviewerId], {
      kind: 'review_edited',
      title: `The chair added your review of ${paperId(ctx.conference.acronym, submission.paperNo)}`,
      body: 'It was added on your behalf. Open it to check that it is right.',
      conferenceId: submission.conferenceId,
      submissionId: submission.id,
      link: `/reviews/${assignment.id}`,
    });
    const reviewer = (
      await this.recipients.people(tx, [assignment.reviewerId])
    ).get(assignment.reviewerId);
    if (reviewer) {
      await this.emails.enqueue(
        tx,
        'review_added_by_chair',
        newAccount
          ? this.reviewEmails.addedForNewAccount(ctx, reviewer)
          : this.reviewEmails.addedByChair(ctx, reviewer),
        { sentBy: user.id },
      );
    }
    await this.record(
      tx,
      user,
      client,
      'review.added_on_behalf',
      'review',
      review.id,
      {
        submissionId: submission.id,
        reviewerId: assignment.reviewerId,
        reviewerName: reviewer?.name ?? null,
        replacedDraft: Boolean(existing),
      },
    );
    return this.reloadAssignment(tx, user, assignment.id, null);
  }

  /**
   * Who a chair can add a review for: the reviewers of the conferences they chair, by name or
   * address, and any other account only by its full address (accounts can't be browsed).
   */
  async searchReviewers(
    user: AuthUser,
    submissionId: string,
    query: string,
  ): Promise<ReviewerSearchResponse> {
    const db = this.database.db;
    const access = await this.access.requireSubmission(user, submissionId, db);
    if (!rules.canManageReviews(access)) {
      throw AppException.forbidden(
        'Only a chair of this conference can manage its reviews.',
      );
    }
    const q = query.trim().toLowerCase();
    const words = q.split(/\s+/).filter(Boolean).slice(0, 6);
    const [
      rows,
      exact,
      authors,
      authorPeople,
      authorEmails,
      given,
      pending,
      slots,
      settings,
    ] = await Promise.all([
      this.reviews.searchReviewers(
        db,
        user.id,
        access.conference.conferenceId,
        words,
      ),
      q.includes('@') ? this.reviews.accountByEmail(db, q) : undefined,
      this.reviews.authorAccounts(db, submissionId),
      this.reviews.authorPeople(db, submissionId),
      this.reviews.authorEmails(db, submissionId),
      this.reviews.assignmentsOf(db, { submissionId }),
      this.reviews.pendingOf(db, submissionId),
      this.reviews.reviewerSlots(db, submissionId),
      this.submissions.conferenceSettings(db, access.conference.conferenceId),
    ]);
    const full = overTarget(
      slots.reviewerIds.size + slots.memberIds.size,
      1,
      reviewersPerPaperOf(settings),
    );
    const waiting = new Set(
      pending.map((p) => toPending(p).email?.toLowerCase()),
    );
    const found = [
      ...(exact && exact.status === 'active' && !exact.adminOnly
        ? [{ ...exact, email: exact.email!, displayName: null, own: false }]
        : []),
      ...rows,
    ];
    const listed = new Set(authorEmails.map((e) => e.trim().toLowerCase()));
    const committee = new Set(
      rows.filter((r) => r.own).map((r) => r.email.toLowerCase()),
    );
    const people = new Map<string, ReviewerSearchPerson>();
    for (const p of found) {
      const key = p.email.toLowerCase();
      if (people.has(key) || p.userId === user.id) {
        continue;
      }
      const sent = given.some(
        (b) =>
          b.assignment.reviewerId === p.userId &&
          b.assignment.status === 'submitted',
      );
      const conflict = listed.has(key)
        ? 'is an author of this paper'
        : this.conflictOf(p, authors, authorPeople);
      const name = [p.firstName, p.lastName].filter(Boolean).join(' ').trim();
      const shown = name || p.displayName?.trim() || '';
      const parts = shown.split(/\s+/);
      people.set(key, {
        name: shown || p.email,
        firstName: name
          ? (p.firstName ?? '')
          : parts.slice(0, -1).join(' ') || shown,
        lastName: name
          ? (p.lastName ?? '')
          : parts.length > 1
            ? parts.at(-1)!
            : '',
        email: p.email,
        affiliation: p.affiliation,
        onCommittee: committee.has(key),
        blocked: sent
          ? 'has already reviewed this paper'
          : (conflict ??
            (full && !waiting.has(key) && !slots.reviewerIds.has(p.userId ?? '')
              ? "can't be added: the paper has all its reviewers"
              : null)),
      });
    }
    return { people: [...people.values()].slice(0, 20), full };
  }

  /**
   * A chair adds the review of someone by email, all or nothing: an account is made when the address
   * has none, they are put on the committee as invited (joining it stays their choice), given this
   * paper, and the review is saved as theirs. The limits and conflict rules of assigning apply.
   */
  async reviewForPerson(
    user: AuthUser,
    submissionId: string,
    { email: typed, firstName, lastName, ...review }: ReviewForPersonDto,
    client: ClientInfo,
  ): Promise<AssignmentResponse> {
    return this.database.transaction(async (tx) => {
      const { access, submission } = await this.lockPaper(
        tx,
        user,
        submissionId,
        'manage',
      );
      if (!rules.canReviewAsChair(access)) {
        throw AppException.businessRule("This paper isn't open for review.");
      }
      const conferenceId = submission.conferenceId;
      const email = normalizeEmail(typed);
      const account = await this.reviews.accountByEmail(tx, email);
      if (account?.userId === user.id) {
        throw AppException.businessRule(
          'This is your own address. Choose "Me" to add your own review.',
        );
      }
      if (account && (account.status !== 'active' || account.adminOnly)) {
        throw AppException.businessRule(
          "This person's account can't be used for reviews.",
        );
      }
      const who =
        [account?.firstName, account?.lastName]
          .filter(Boolean)
          .join(' ')
          .trim() || email;
      const listed = (await this.reviews.authorEmails(tx, submissionId)).some(
        (e) => e.trim().toLowerCase() === email,
      );
      const conflict = listed
        ? 'is an author of this paper'
        : this.conflictOf(
            {
              userId: account?.userId ?? null,
              email,
              affiliation: account?.affiliation ?? null,
            },
            await this.reviews.authorAccounts(tx, submissionId),
            await this.reviews.authorPeople(tx, submissionId),
          );
      if (conflict) {
        throw AppException.businessRule(
          `${who} ${conflict}, so they can't review it.`,
        );
      }

      const member = await this.members.findExisting(
        tx,
        conferenceId,
        'reviewer',
        account?.userId ?? null,
        email,
      );
      if (member?.status === 'declined') {
        throw AppException.businessRule(
          `${who} declined to be a reviewer of this conference. Invite them again on the Reviewers page first.`,
        );
      }
      const [held] = account
        ? await this.reviews.existingAssignments(tx, submissionId, [
            account.userId,
          ])
        : [];
      const open =
        held && held.status !== 'declined' && held.status !== 'removed';
      if (!open) {
        const settings = await this.submissions.conferenceSettings(
          tx,
          conferenceId,
        );
        const slots = await this.reviews.reviewerSlots(tx, submissionId);
        this.refuseOverTarget(
          slots.reviewerIds.size + slots.memberIds.size,
          member && slots.memberIds.has(member.id) ? 0 : 1,
          reviewersPerPaperOf(settings),
        );
        const maxLoad = reviewLimitsOf(settings).maxPapersPerReviewer;
        if (maxLoad !== null && account) {
          const load = await this.reviews.paperLoad(tx, conferenceId, [
            account.userId,
          ]);
          if ((load.get(account.userId) ?? 0) >= maxLoad) {
            throw AppException.businessRule(
              `${who} already has ${maxLoad} paper${maxLoad === 1 ? '' : 's'}, the most a reviewer can be given in this conference (Review settings).`,
            );
          }
        }
      }

      let userId = account?.userId;
      if (!userId) {
        // No password: they set one with "Forgot password?", which also proves the address is theirs.
        const made = await this.accounts.create(
          {
            email,
            passwordHash: null,
            emailVerified: false,
            firstName,
            lastName: lastName ?? '',
          },
          tx,
        );
        userId = made.id;
        await this.record(
          tx,
          user,
          client,
          'user.created_by_chair',
          'user',
          userId,
          { conferenceId, submissionId },
        );
      }
      if (!member || member.status === 'removed') {
        const values = {
          userId,
          status: 'invited' as const,
          invitedBy: user.id,
          invitedAt: new Date(),
          respondedAt: null,
          declineReason: null,
        };
        const joined = member
          ? await this.members.update(tx, member.id, values)
          : await this.members.insert(tx, {
              ...values,
              conferenceId,
              invitedEmail: email,
              role: 'reviewer',
            });
        await this.notifications.notify(tx, [userId], {
          kind: 'member_invited',
          title: 'You are invited as reviewer',
          body: await this.members.conferenceLabel(tx, conferenceId),
          conferenceId,
        });
        await this.record(
          tx,
          user,
          client,
          'member.invited',
          'conference_member',
          joined.id,
          { conferenceId, role: 'reviewer' },
        );
      } else {
        if (!member.userId) {
          await this.members.update(tx, member.id, { userId });
        }
        await this.reviews.deletePendingOf(tx, submissionId, member.id);
      }

      let assignment = held;
      if (!open) {
        const values = {
          status: 'accepted' as const,
          assignedBy: user.id,
          respondedAt: new Date(),
        };
        assignment = held
          ? await this.reviews.updateAssignment(tx, held.id, {
              ...values,
              assignedAt: new Date(),
              declineReason: null,
            })
          : await this.reviews.insertAssignment(tx, {
              ...values,
              submissionId,
              reviewerId: userId,
            });
        // The first reviewer on the paper: round 1 reviews the version that exists now.
        if (submission.reviewRoundVersion === null) {
          const version = await this.submissions.paperVersionCount(
            tx,
            submissionId,
          );
          await this.submissions.update(tx, submissionId, {
            reviewRoundVersion: version || null,
          });
        }
        await this.record(
          tx,
          user,
          client,
          'review.assigned',
          'submission',
          submissionId,
          { assigned: [userId], waiting: [] },
        );
      }
      return this.addOnBehalf(
        tx,
        user,
        assignment!.id,
        review,
        client,
        !account,
      );
    });
  }

  /** Why this person can't review the paper ("is an author of this paper"), or null. */
  private conflictOf(
    person: {
      userId: string | null;
      email: string | null;
      affiliation: string | null;
    },
    authors: ReadonlySet<string>,
    authorPeople: Awaited<ReturnType<ReviewsRepository['authorPeople']>>,
  ): string | null {
    if (person.userId && authors.has(person.userId)) {
      return 'is an author of this paper';
    }
    // Same institution as an author (by the institutions they gave; by email domain only when one gave none): the web app blocks it too.
    const clash = rules.institutionConflict(person, authorPeople);
    if (!clash) {
      return null;
    }
    const who = clash.author.name || clash.author.email || 'an author';
    return clash.by === 'institution'
      ? `is from the same institution as an author of this paper (${who}, ${clash.author.affiliation})`
      : `has the same email domain as an author of this paper (${who}, ${clash.author.email})`;
  }

  /** "Number of reviewers per paper" (Review settings): a paper is never given more reviewers than that. */
  private refuseOverTarget(have: number, adding: number, target: number): void {
    const reason = overTarget(have, adding, target);
    if (reason) {
      throw AppException.businessRule(reason);
    }
  }

  /** Shows a review to the authors (anonymised), or hides it again. */
  async share(
    user: AuthUser,
    reviewId: string,
    shared: boolean,
    client: ClientInfo,
  ): Promise<ReviewResponse> {
    return this.database.transaction(async (tx) => {
      const review = await this.reviews.reviewForUpdate(tx, reviewId);
      if (!review) {
        throw AppException.notFound('The review');
      }
      await this.lockPaper(
        tx,
        user,
        review.submissionId,
        'manage',
        'The review',
      );
      if (shared && review.status !== 'submitted') {
        throw AppException.businessRule(
          'Only a review the reviewer has sent can be shared.',
        );
      }
      const updated = await this.reviews.updateReview(tx, review.id, {
        sharedWithAuthor: shared,
      });
      await this.record(
        tx,
        user,
        client,
        shared ? 'review.shared' : 'review.unshared',
        'review',
        review.id,
        {
          submissionId: review.submissionId,
        },
      );
      return toReview(updated);
    });
  }

  // Helpers -----------------------------------------------------------------------------------

  /**
   * The paper locked for a change and the user's standing on it. `manage` requires a chair
   * (404 for someone who can't see the paper, 403 for a non-chair who can).
   */
  private async lockPaper(
    tx: Tx,
    user: AuthUser,
    submissionId: string,
    need: 'manage',
    notFound = 'The paper',
  ) {
    const submission = await this.submissions.findForUpdate(tx, submissionId);
    const access = submission
      ? await this.access.submissionAccess(user, submissionId, tx)
      : undefined;
    if (!submission || !access || !rules.canViewSubmission(access)) {
      throw AppException.notFound(notFound);
    }
    if (need === 'manage' && !rules.canManageReviews(access)) {
      throw AppException.forbidden(
        'Only a chair of this conference can manage its reviews.',
      );
    }
    return { submission, access };
  }

  /** The user's own assignment, locked with its paper. 404 for anyone else's. */
  /** Why the review form is closed (the grace period after the review period is over), or null. A chair is never held by it. */
  private async lockOf(
    executor: Executor,
    conferenceId: string,
    assignment: { assignedAt: Date; dueAt: Date | null },
    now: Date = new Date(),
  ): Promise<string | null> {
    const [row] = await executor
      .select({ settings: conferences.settings, details: conferences.details })
      .from(conferences)
      .where(eq(conferences.id, conferenceId));
    return lockedReason(
      assignment,
      now,
      offsetMinutes(obj(row?.details).timezone),
      timelineOf(obj(row?.settings).reviewTimeline),
    );
  }

  private async ownAssignment(tx: Tx, user: AuthUser, assignmentId: string) {
    const assignment = await this.reviews.assignmentForUpdate(tx, assignmentId);
    if (!assignment || assignment.reviewerId !== user.id) {
      throw AppException.notFound('The review assignment');
    }
    const submission = (await this.submissions.findForUpdate(
      tx,
      assignment.submissionId,
    ))!;
    const access = await this.access.submissionAccess(
      user,
      assignment.submissionId,
      tx,
    );
    if (!access || !rules.canViewSubmission(access)) {
      throw AppException.notFound('The review assignment');
    }
    return { assignment, access, submission };
  }

  private async reloadAssignment(
    executor: Executor,
    user: AuthUser,
    assignmentId: string,
    access: SubmissionAccess | null,
  ): Promise<AssignmentResponse> {
    const bundle = (await this.reviews.assignmentOf(executor, assignmentId))!;
    const own = bundle.assignment.reviewerId === user.id;
    // The access was read before the change: read it again so `can` reflects the new state.
    const fresh =
      own && access
        ? await this.access.submissionAccess(
            user,
            bundle.assignment.submissionId,
            executor,
          )
        : null;
    return toAssignment(bundle, fresh ?? null);
  }

  private async context(
    executor: Executor,
    user: AuthUser,
    conferenceId: string,
    submissionId: string,
  ): Promise<PaperContext> {
    const info = (await this.submissions.conferenceInfo(
      executor,
      conferenceId,
    ))!;
    return this.papers.context(executor, user, info, submissionId);
  }

  private record(
    tx: Tx,
    user: AuthUser,
    client: ClientInfo,
    action: string,
    entityType: string,
    entityId: string,
    data: Record<string, unknown> = {},
  ) {
    return this.audit.record(
      { action, actorId: user.id, entityType, entityId, client, data },
      tx,
    );
  }
}

/** A JSON value as a plain object ({} for anything else). */
const obj = (v: unknown): Record<string, unknown> =>
  typeof v === 'object' && v && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
