import { Injectable } from '@nestjs/common';
import { and, asc, eq, gt, inArray, notExists, sql } from 'drizzle-orm';
import type { Tx } from '../../../core/database/database.types.js';
import {
  conferenceMembers,
  conferences,
  emailLog,
  reviewAssignments,
  reviews,
  submissions,
} from '../../../core/database/schema/index.js';
import {
  EmailQueueService,
  type TemplateEmail,
} from '../../../core/email/email-queue.service.js';
import {
  EmailRecipientsService,
  type Person,
} from '../../../core/email/email-recipients.service.js';
import {
  emailDate,
  escapeHtml,
  firstName,
} from '../../../core/email/email-render.js';
import { paperId } from '../../submissions/submission.mapper.js';
import {
  dayOf,
  daysBetween,
  dueDayOf,
  graceEndOf,
  offsetMinutes,
  timelineOf,
} from './review-reminders.js';

const ONCE_PER_HOURS = 20;
/** Days after a reviewer was added when we remind them to activate the account. */
const ACTIVATE_AFTER_DAYS = [3, 7];

export interface NoticesRun {
  queued: number;
}

/**
 * The automatic emails around a missed review deadline and around reviewers who never activated
 * their account (Conference Settings > Review > emails):
 *   reviewOverdue        reviewer, the day after their deadline and on the last day of the grace period
 *   overdueDigestChair   chairs, every day of the grace period, the list of overdue reviews
 *   reviewFormLocked     reviewer, the day the grace period is over without a review
 *   missedReviewsChair   chairs, the same day, the papers that are missing reviews
 *   reviewerActivateReminder  reviewer added 3 and 7 days ago who has not joined
 *   reviewersInactiveChair    chairs, daily while someone has not joined
 * Safe to run every hour: an email already queued or sent in the last 20 hours is not sent again.
 */
@Injectable()
export class ReviewNoticesService {
  constructor(
    private readonly emails: EmailQueueService,
    private readonly recipients: EmailRecipientsService,
  ) {}

  async run(tx: Tx, now: Date = new Date()): Promise<NoticesRun> {
    const active = await tx
      .select({
        id: conferences.id,
        slug: conferences.slug,
        title: conferences.title,
        acronym: conferences.acronym,
        contactEmail: conferences.contactEmail,
        details: conferences.details,
        settings: conferences.settings,
      })
      .from(conferences)
      .where(eq(conferences.status, 'active'));
    let queued = 0;
    for (const conf of active) {
      const offset = offsetMinutes(
        (conf.details as Record<string, unknown>).timezone,
      );
      const today = dayOf(now, offset);
      const earlier = await tx
        .select({
          key: emailLog.templateKey,
          email: sql<string>`lower(${emailLog.toEmail})`,
          submissionId: emailLog.submissionId,
        })
        .from(emailLog)
        .where(
          and(
            eq(emailLog.conferenceId, conf.id),
            inArray(emailLog.templateKey, [...KEYS]),
            inArray(emailLog.status, ['queued', 'sending', 'sent']),
            gt(
              emailLog.createdAt,
              new Date(now.getTime() - ONCE_PER_HOURS * 3_600_000),
            ),
          ),
        );
      const already = new Set(
        earlier.map((e) => `${e.key}:${e.email}:${e.submissionId ?? ''}`),
      );
      const messages: TemplateEmail[] = [];
      const add = (m: TemplateEmail) => {
        const key = `${m.template}:${m.to.email.toLowerCase()}:${m.submissionId ?? ''}`;
        if (!already.has(key)) {
          already.add(key);
          messages.push(m);
        }
      };
      const chairs = await this.recipients.chairs(tx, conf.id);
      await this.overdue(tx, conf, offset, today, chairs, add);
      await this.inactive(tx, conf, today, chairs, add);
      if (messages.length > 0) {
        queued += (await this.emails.enqueue(tx, 'review_notices', messages))
          .queued;
      }
    }
    return { queued };
  }

  private async overdue(
    tx: Tx,
    conf: Conf,
    offset: number,
    today: string,
    chairs: Person[],
    add: (m: TemplateEmail) => void,
  ): Promise<void> {
    const waiting = await tx
      .select({
        reviewerId: reviewAssignments.reviewerId,
        submissionId: reviewAssignments.submissionId,
        assignedAt: reviewAssignments.assignedAt,
        dueAt: reviewAssignments.dueAt,
        paperNo: submissions.paperNo,
        title: submissions.title,
      })
      .from(reviewAssignments)
      .innerJoin(
        submissions,
        eq(submissions.id, reviewAssignments.submissionId),
      )
      .where(
        and(
          eq(submissions.conferenceId, conf.id),
          eq(submissions.status, 'submitted'),
          inArray(reviewAssignments.status, ['assigned', 'accepted']),
          notExists(
            tx
              .select({ one: sql`1` })
              .from(reviews)
              .where(
                and(
                  eq(reviews.assignmentId, reviewAssignments.id),
                  eq(reviews.status, 'submitted'),
                ),
              ),
          ),
        ),
      )
      .orderBy(asc(submissions.paperNo));
    if (waiting.length === 0) {
      return;
    }
    const timeline = timelineOf(
      (conf.settings as Record<string, unknown>).reviewTimeline,
    );
    const rows = waiting.map((w) => {
      const due = dueDayOf(w, offset, timeline);
      const graceEnd = graceEndOf(w, offset, timeline);
      return {
        ...w,
        due,
        graceEnd,
        label: `${paperId(conf.acronym, w.paperNo)} · ${w.title}`,
      };
    });
    const people = await this.recipients.people(tx, [
      ...new Set(rows.map((r) => r.reviewerId)),
    ]);

    // Overdue now: after the deadline, grace still running.
    const inGrace = rows.filter((r) => today > r.due && today <= r.graceEnd);
    const byReviewer = groupBy(
      inGrace.filter(
        (r) => daysBetween(r.due, today) === 1 || today === r.graceEnd,
      ),
      (r) => r.reviewerId,
    );
    for (const [reviewerId, list] of byReviewer) {
      const person = people.get(reviewerId);
      if (!person) {
        continue;
      }
      add({
        template: 'reviewOverdue',
        recipientType: 'Reviewer',
        conference: conf,
        to: person,
        values: {
          first_name: firstName(person.name, person.email),
          overdue_list: `<ul>${list.map((r) => `<li>${escapeHtml(r.label)} — was due ${escapeHtml(emailDate(r.due))}</li>`).join('')}</ul>`,
          grace_end: emailDate(list[0].graceEnd),
        },
      });
    }
    if (inGrace.length > 0) {
      const list = `<ul>${inGrace
        .map((r) => {
          const who = people.get(r.reviewerId);
          return `<li>${escapeHtml(r.label)} — ${escapeHtml(who?.name ?? 'a reviewer')} (due ${escapeHtml(emailDate(r.due))})</li>`;
        })
        .join('')}</ul>`;
      for (const chair of chairs) {
        add({
          template: 'overdueDigestChair',
          recipientType: 'Chair',
          conference: conf,
          to: chair,
          values: {
            first_name: firstName(chair.name, chair.email),
            overdue_list: list,
            grace_end: emailDate(inGrace[0].graceEnd),
          },
        });
      }
    }

    // The day after the grace period: the form is locked.
    const closed = rows.filter((r) => daysBetween(r.graceEnd, today) === 1);
    for (const r of closed) {
      const person = people.get(r.reviewerId);
      if (!person) {
        continue;
      }
      add({
        template: 'reviewFormLocked',
        recipientType: 'Reviewer',
        conference: conf,
        to: person,
        submissionId: r.submissionId,
        values: {
          first_name: firstName(person.name, person.email),
          paper_title: r.title,
        },
      });
    }
    if (closed.length > 0) {
      const byPaper = groupBy(closed, (r) => r.submissionId);
      const paperList = [...byPaper.values()]
        .map((list) => {
          const missing = list
            .map((r) => people.get(r.reviewerId)?.name ?? 'a reviewer')
            .join(', ');
          return `${escapeHtml(list[0].label)}<br>Missing: ${escapeHtml(missing)}`;
        })
        .join('<br><br>');
      for (const chair of chairs) {
        add({
          template: 'missedReviewsChair',
          recipientType: 'Chair',
          conference: conf,
          to: chair,
          values: {
            first_name: firstName(chair.name, chair.email),
            paper_list: paperList,
            missing_reviewers: [
              ...new Set(
                closed.map(
                  (r) => people.get(r.reviewerId)?.name ?? 'a reviewer',
                ),
              ),
            ].join(', '),
          },
        });
      }
    }
  }

  private async inactive(
    tx: Tx,
    conf: Conf,
    today: string,
    chairs: Person[],
    add: (m: TemplateEmail) => void,
  ): Promise<void> {
    const pending = await tx
      .select({
        userId: conferenceMembers.userId,
        email: conferenceMembers.invitedEmail,
        name: conferenceMembers.displayName,
        invitedAt: conferenceMembers.invitedAt,
      })
      .from(conferenceMembers)
      .where(
        and(
          eq(conferenceMembers.conferenceId, conf.id),
          eq(conferenceMembers.role, 'reviewer'),
          eq(conferenceMembers.status, 'invited'),
        ),
      );
    if (pending.length === 0) {
      return;
    }
    const offset = offsetMinutes(
      (conf.details as Record<string, unknown>).timezone,
    );
    const known = await this.recipients.people(
      tx,
      pending.flatMap((p) => (p.userId ? [p.userId] : [])),
    );
    const named = pending.flatMap((p) => {
      const person = p.userId
        ? known.get(p.userId)
        : p.email
          ? { email: p.email, name: p.name || p.email }
          : undefined;
      return person
        ? [
            {
              person: person as Person,
              days: daysBetween(dayOf(p.invitedAt, offset), today),
            },
          ]
        : [];
    });
    for (const n of named) {
      if (ACTIVATE_AFTER_DAYS.includes(n.days)) {
        add({
          template: 'reviewerActivateReminder',
          recipientType: 'Reviewer',
          conference: conf,
          to: n.person,
          values: {
            first_name: firstName(n.person.name, n.person.email),
            activate_link: this.recipients.link(
              n.person.userId ? '/dashboard' : '/register',
            ),
          },
        });
      }
    }
    const waiting = named.filter((n) => n.days >= 1);
    if (waiting.length > 0) {
      const list = `<ul>${waiting.map((n) => `<li>${escapeHtml(n.person.name)} (${escapeHtml(n.person.email)}) — added ${n.days} day${n.days === 1 ? '' : 's'} ago</li>`).join('')}</ul>`;
      for (const chair of chairs) {
        add({
          template: 'reviewersInactiveChair',
          recipientType: 'Chair',
          conference: conf,
          to: chair,
          values: {
            first_name: firstName(chair.name, chair.email),
            inactive_list: list,
          },
        });
      }
    }
  }
}

function groupBy<T, K>(items: readonly T[], key: (item: T) => K): Map<K, T[]> {
  const out = new Map<K, T[]>();
  for (const item of items) {
    out.set(key(item), [...(out.get(key(item)) ?? []), item]);
  }
  return out;
}

const KEYS = [
  'reviewOverdue',
  'overdueDigestChair',
  'reviewFormLocked',
  'missedReviewsChair',
  'reviewerActivateReminder',
  'reviewersInactiveChair',
] as const;

interface Conf {
  id: string;
  slug: string;
  title: string;
  acronym: string;
  contactEmail: string | null;
  details: unknown;
  settings: unknown;
}
