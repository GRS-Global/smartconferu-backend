import { Injectable } from '@nestjs/common';
import type { Executor } from '../../core/database/database.types.js';
import {
  emailDate,
  escapeHtml,
  firstName,
} from '../../core/email/email-render.js';
import type {
  TemplateEmail,
  OutgoingEmail,
} from '../../core/email/email-queue.service.js';
import {
  EmailRecipientsService,
  type Person,
} from '../../core/email/email-recipients.service.js';
import type { DecisionOutcome } from '../../core/rbac/access-rules.js';
import {
  type PaperContext,
  SubmissionEmailsService,
} from '../submissions/submission-emails.service.js';
import { paperId } from '../submissions/submission.mapper.js';
import { averageScore } from './review.mapper.js';
import { reviewHtml } from './review-text.js';
import type { ReviewRow } from './reviews.repository.js';
import { appPaths } from '../../core/http/app-paths.js';

/** The template the authors get for each decision told to them. */
const DECISION_TEMPLATES: Partial<Record<DecisionOutcome, string>> = {
  accept: 'acceptance',
  registered: 'acceptance',
  revise: 'minorRevision',
  reject: 'rejection',
  waitlist: 'waitlisted',
};

/** A revision decision named "Major revision" (or similar) sends the major-revision email; any other revision sends the minor one. */
export const MAJOR_REVISION = /major|substantial|significant/i;

const multiline = (text: string) => escapeHtml(text).replace(/\n/g, '<br>');

/**
 * The emails of peer review and decisions, as the app's old src/shared/emailRequest.js built them
 * (reviews_assigned, review_submitted, review_edited_by_chair, decision_notified). The callers
 * queue them in the transaction of the change.
 */
@Injectable()
export class ReviewEmailsService {
  constructor(
    private readonly recipients: EmailRecipientsService,
    private readonly paperEmails: SubmissionEmailsService,
  ) {}

  private pid(ctx: PaperContext) {
    return paperId(ctx.conference.acronym, ctx.submission.paperNo);
  }

  private base(ctx: PaperContext) {
    return { conference: ctx.conference, submissionId: ctx.submission.id };
  }

  private reviewerLink(ctx: PaperContext) {
    return this.recipients.link(`/reviewer/${ctx.conference.slug}`);
  }

  /** "Papers assigned to you", one per reviewer given the paper. */
  assigned(
    ctx: PaperContext,
    reviewers: readonly { person: Person; dueAt: Date | null }[],
    reviewDeadline: Date | null,
  ): TemplateEmail[] {
    return reviewers.map(({ person, dueAt }) => ({
      ...this.base(ctx),
      template: 'reviewAssignment',
      recipientType: 'Reviewer',
      to: person,
      values: {
        first_name: firstName(person.name, person.email),
        paper_list: `Paper ${ctx.submission.paperNo} · ${escapeHtml(ctx.submission.title)}`,
        review_deadline:
          emailDate(dueAt) ||
          emailDate(reviewDeadline) ||
          'the date the chair set',
        review_link: this.reviewerLink(ctx),
      },
    }));
  }

  /** ONE "Papers assigned to you" email that lists every paper a reviewer was just given (a chair's bulk assignment). */
  assignedMany(
    ctx: PaperContext,
    person: Person,
    papers: readonly { paperNo: number; title: string; dueAt: Date | null }[],
    reviewDeadline: Date | null,
  ): TemplateEmail {
    const due = papers
      .map((p) => p.dueAt)
      .filter((d): d is Date => d !== null)
      .sort((a, b) => a.getTime() - b.getTime())[0];
    return {
      ...this.base(ctx),
      template: 'reviewAssignment',
      recipientType: 'Reviewer',
      to: person,
      values: {
        first_name: firstName(person.name, person.email),
        paper_list: [...papers]
          .sort((a, b) => a.paperNo - b.paperNo)
          .map(
            (p) =>
              `${escapeHtml(paperId(ctx.conference.acronym, p.paperNo))} · ${escapeHtml(p.title)}`,
          )
          .join('<br>'),
        review_deadline:
          emailDate(due ?? null) ||
          emailDate(reviewDeadline) ||
          'the date the chair set',
        review_link: this.reviewerLink(ctx),
      },
    };
  }

  /** "Revised paper to review": the reviewers of the earlier version get the new version for a new round. */
  revised(
    ctx: PaperContext,
    reviewers: readonly { person: Person; dueAt: Date | null }[],
    version: number,
  ): TemplateEmail[] {
    return reviewers.map(({ person, dueAt }) => ({
      ...this.base(ctx),
      template: 'reviewRevisedPaper',
      recipientType: 'Reviewer',
      to: person,
      values: {
        first_name: firstName(person.name, person.email),
        paper_title: ctx.submission.title,
        submission_id: String(ctx.submission.paperNo),
        paper_version: version,
        review_deadline: emailDate(dueAt) || 'the date the chair set',
        review_link: this.reviewerLink(ctx),
      },
    }));
  }

  /** "Removed from your queue": a chair took the paper back before the review was sent. */
  removed(ctx: PaperContext, reviewer: Person): TemplateEmail {
    return {
      ...this.base(ctx),
      template: 'assignmentRemoved',
      recipientType: 'Reviewer',
      to: reviewer,
      values: {
        first_name: firstName(reviewer.name, reviewer.email),
        paper_title: ctx.submission.title,
      },
    };
  }

  /**
   * A review was sent: thanks to the reviewer, "New review" to the chairs, and "Ready for decision"
   * once every assigned review is in.
   */
  async submitted(
    executor: Executor,
    ctx: PaperContext,
    review: ReviewRow,
    reviewer: Person,
    progress: { active: number; submitted: ReviewRow[] },
  ): Promise<TemplateEmail[]> {
    const chairs = await this.recipients.chairs(executor, ctx.conference.id);
    const score =
      typeof review.score === 'number' ? `${review.score} / 5` : '—';
    const emails: TemplateEmail[] = [
      {
        ...this.base(ctx),
        template: 'reviewThanks',
        recipientType: 'Reviewer',
        to: reviewer,
        values: {
          first_name: firstName(reviewer.name, reviewer.email),
          paper_title: ctx.submission.title,
          review_copy: `Score ${escapeHtml(score)}${
            review.commentsToAuthor
              ? ` · ${reviewHtml(review.commentsToAuthor)}`
              : ''
          }`,
        },
      },
      ...chairs.map((c): TemplateEmail => ({
        ...this.base(ctx),
        template: 'reviewSubmittedChair',
        recipientType: 'Chair',
        to: c,
        values: {
          first_name: firstName(c.name, c.email),
          paper_title: ctx.submission.title,
          reviewer_name: reviewer.name,
          score,
        },
      })),
    ];
    if (progress.active > 0 && progress.submitted.length >= progress.active) {
      const scores = progress.submitted
        .map((r) => r.score)
        .filter((s): s is number => typeof s === 'number');
      const avg = averageScore(progress.submitted);
      for (const c of chairs) {
        emails.push({
          ...this.base(ctx),
          template: 'chairDecisionReady',
          recipientType: 'Chair',
          to: c,
          values: {
            first_name: firstName(c.name, c.email),
            paper_title: ctx.submission.title,
            avg_score: avg === null ? '—' : `${avg.toFixed(1)} / 5`,
            score_spread:
              scores.length > 0
                ? `${Math.min(...scores)} – ${Math.max(...scores)}`
                : '—',
            submission_link: this.recipients.link(
              appPaths.chairPaper(ctx.conference.slug, this.pid(ctx), 'review'),
            ),
          },
        });
      }
    }
    return emails;
  }

  /** A reviewer asked for more time → the conference's chairs (template reviewExtensionRequested). */
  extensionRequested(
    ctx: PaperContext,
    reviewer: Person,
    chairs: readonly Person[],
    ask: { date: string; reason: string | null; currentDue: string | null },
  ): TemplateEmail[] {
    const link = this.recipients.link(
      appPaths.chairPaper(ctx.conference.slug, this.pid(ctx), 'review'),
    );
    return chairs.map((chair) => ({
      ...this.base(ctx),
      template: 'reviewExtensionRequested',
      recipientType: 'Chair',
      to: chair,
      values: {
        first_name: firstName(chair.name, chair.email),
        reviewer_name: reviewer.name,
        paper_title: ctx.submission.title,
        submission_id: String(ctx.submission.paperNo),
        new_deadline: emailDate(ask.date),
        current_deadline: ask.currentDue
          ? emailDate(ask.currentDue)
          : 'not set',
        reason: ask.reason ? `<p>“${multiline(ask.reason)}”</p>` : '',
        submission_link: link,
      },
    }));
  }

  /** The chair moved a reviewer's deadline on one paper → the reviewer (template reviewDeadlineExtended). */
  dueDateChanged(
    ctx: PaperContext,
    reviewer: Person,
    date: string,
  ): TemplateEmail {
    return {
      ...this.base(ctx),
      template: 'reviewDeadlineExtended',
      recipientType: 'Reviewer',
      to: reviewer,
      values: {
        first_name: firstName(reviewer.name, reviewer.email),
        new_deadline: emailDate(date),
        paper_title: ctx.submission.title,
        submission_id: String(ctx.submission.paperNo),
        review_link: this.reviewerLink(ctx),
      },
    };
  }

  /** The chair nudges a reviewer about one paper ("Remind"), with an optional note (template reviewerPersonalReminder). */
  reminder(
    ctx: PaperContext,
    reviewer: Person,
    ask: { dueAt: Date | null; note: string | null },
  ): TemplateEmail {
    const due = emailDate(ask.dueAt);
    const note = ask.note?.trim();
    return {
      ...this.base(ctx),
      template: 'reviewerPersonalReminder',
      recipientType: 'Reviewer',
      to: reviewer,
      values: {
        first_name: firstName(reviewer.name, reviewer.email),
        message: note
          ? multiline(note)
          : `Your review of ${escapeHtml(this.pid(ctx))} is still waiting.`,
        paper_title: ctx.submission.title,
        submission_id: String(ctx.submission.paperNo),
        grace_end: due || 'the review deadline',
        chair_name: ctx.actor.name,
        review_link: this.reviewerLink(ctx),
      },
    };
  }

  /** The chair writes to a reviewer about one paper (template chairMessageReviewer). */
  chairMessage(
    ctx: PaperContext,
    reviewer: Person,
    message: string,
  ): TemplateEmail {
    return {
      ...this.base(ctx),
      template: 'chairMessageReviewer',
      recipientType: 'Reviewer',
      to: reviewer,
      values: {
        first_name: firstName(reviewer.name, reviewer.email),
        message: multiline(message),
        paper_title: ctx.submission.title,
        submission_id: String(ctx.submission.paperNo),
        review_link: this.reviewerLink(ctx),
      },
    };
  }

  /** The chair answered the request → the reviewer (approved: template reviewDeadlineExtended). */
  extensionDecided(
    ctx: PaperContext,
    reviewer: Person,
    answer: { approved: boolean; date: string; note: string | null },
  ): OutgoingEmail {
    if (answer.approved) {
      return this.dueDateChanged(ctx, reviewer, answer.date);
    }
    return {
      ...this.base(ctx),
      template: 'reviewExtensionDeclined',
      recipientType: 'Reviewer',
      to: reviewer,
      values: {
        first_name: firstName(reviewer.name, reviewer.email),
        paper_title: ctx.submission.title,
        submission_id: String(ctx.submission.paperNo),
        chair_note: answer.note ? `<p>“${multiline(answer.note)}”</p>` : '',
        review_link: this.reviewerLink(ctx),
      },
    };
  }

  /** A chair added the review on the reviewer's behalf. */
  addedByChair(ctx: PaperContext, reviewer: Person): TemplateEmail {
    return {
      ...this.editedByChair(ctx, reviewer),
      template: 'reviewAddedByChair',
    };
  }

  /** The same for someone who had no account: one was made for them, and they set its password. */
  addedForNewAccount(ctx: PaperContext, reviewer: Person): TemplateEmail {
    const email = this.editedByChair(ctx, reviewer);
    return {
      ...email,
      template: 'reviewAddedNewAccount',
      values: {
        ...email.values,
        account_email: reviewer.email,
        login_link: this.recipients.link('/login'),
      },
    };
  }

  /** The chair changed a review the reviewer had sent. */
  editedByChair(ctx: PaperContext, reviewer: Person): TemplateEmail {
    return {
      ...this.base(ctx),
      template: 'reviewEditedByChair',
      recipientType: 'Reviewer',
      to: reviewer,
      values: {
        first_name: firstName(reviewer.name, reviewer.email),
        paper_title: ctx.submission.title,
        submission_id: String(ctx.submission.paperNo),
        submission_link: this.reviewerLink(ctx),
      },
    };
  }

  /**
   * The decision sent to the authors (their decision email, with the shared reviewer comments) and
   * the final decision to everyone who reviewed the paper. Nothing for an outcome without a
   * template (a stage).
   */
  async decision(
    executor: Executor,
    ctx: PaperContext,
    sent: {
      outcome: DecisionOutcome;
      label: string;
      authorLabel: string;
      note: string | null;
      changed: boolean;
      shared: readonly ReviewRow[];
      reviewers: readonly Person[];
      cameraReadyDeadline: Date | null;
      notificationDate: string | null;
      registrationUrl: string | null;
      registrationDeadline: string | null;
    },
  ): Promise<TemplateEmail[]> {
    const template = sent.changed
      ? 'decisionChanged'
      : sent.outcome === 'revise' && MAJOR_REVISION.test(sent.label)
        ? 'majorRevision'
        : DECISION_TEMPLATES[sent.outcome];
    if (!template) {
      return [];
    }
    const details = ctx.submission.details as Record<string, unknown>;
    const presentation =
      typeof details.presentationType === 'string'
        ? details.presentationType
        : 'Paper Presentation';
    const note = sent.note?.trim() ?? '';
    const comments = sent.shared.filter((r) => r.commentsToAuthor);
    const values = {
      paper_title: ctx.submission.title,
      decision: sent.authorLabel,
      new_decision: sent.authorLabel,
      reason: note ? multiline(note) : '—',
      // "accepted … as a {{presentation_type}} presentation": "Poster", not "Poster Presentation".
      presentation_type:
        presentation.replace(/\s*presentation$/i, '') || 'Paper',
      chair_note: note
        ? `<b>A note from the programme chair</b><br>${multiline(note)}<br><br>`
        : '',
      reviews_for_author: comments
        .map(
          (r, i) =>
            `Reviewer ${i + 1}: ${reviewHtml(r.commentsToAuthor ?? '')}`,
        )
        .join('<br>'),
      registration_deadline:
        emailDate(sent.registrationDeadline) ||
        'the registration deadline on the conference page',
      registration_link:
        sent.registrationUrl ?? 'the registration page of the conference',
      camera_ready_deadline:
        emailDate(sent.cameraReadyDeadline) ||
        'the date shown on the conference page',
      revision_deadline: 'the date shown on your submission page',
      final_decision_date:
        emailDate(sent.notificationDate) || 'the final decision date',
      upload_link: this.recipients.link(
        appPaths.authorPaper(ctx.conference.slug, this.pid(ctx)),
      ),
    };
    const authors = (await this.paperEmails.authorUpdates(executor, ctx)).map(
      (a): TemplateEmail => ({
        ...this.base(ctx),
        template,
        recipientType: 'Author',
        to: a,
        values: { ...values, first_name: firstName(a.name, a.email) },
      }),
    );
    const reviewers = sent.reviewers.map((p): TemplateEmail => ({
      ...this.base(ctx),
      template: 'finalDecisionReviewers',
      recipientType: 'Reviewer',
      to: p,
      values: {
        first_name: firstName(p.name, p.email),
        paper_title: ctx.submission.title,
        decision: sent.label,
      },
    }));
    return [...authors, ...reviewers];
  }
}
