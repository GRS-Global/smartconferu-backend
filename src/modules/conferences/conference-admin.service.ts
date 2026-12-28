import { Injectable } from '@nestjs/common';
import { and, count, eq, inArray, ne, sql } from 'drizzle-orm';
import { AuditService } from '../../core/audit/audit.service.js';
import type { AuthUser } from '../../core/auth/auth-user.js';
import { DatabaseService } from '../../core/database/database.service.js';
import {
  adminNotes,
  cfps,
  conferenceMembers,
  conferenceParticipants,
  conferences,
  reviewAssignments,
  submissions,
} from '../../core/database/schema/index.js';
import { totalOf, type TaxValue } from '../submissions/payment.js';
import { AppException } from '../../core/errors/app.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { NotificationsService } from '../../core/notifications/notifications.service.js';
import { textToHtml } from '../../core/email/email-render.js';
import { pageQueue, type QueueRowsQuery } from '../../core/http/queue-page.js';
import { displayName, toConference } from './conference.mapper.js';
import { ConferencesRepository } from './conferences.repository.js';
import { licenseExpiryOf } from './license.service.js';
import {
  countConferences,
  daysLeft,
  defaultDir,
  FIGURE_SORTS,
  filterConferences,
  inGroup,
  shownStatus,
  sortConferences,
  stageOf,
  todayIso,
  type SortValue,
} from './admin-conference-list.js';
import { ConferenceEmailsService } from './conference-emails.service.js';
import type { CfpStatus } from './dto/cfp.dto.js';
import type {
  AdminCfpPageResponse,
  AdminCfpResponse,
  AdminConferencePageQuery,
  AdminConferenceOverviewResponse,
  AdminConferencePageResponse,
  AdminConferenceRow,
  AdminRequestPageResponse,
  PendingItemsResponse,
  ConferenceFigures,
  ConferenceStatus,
  DeletionRequestResponse,
} from './dto/conference.dto.js';

/** The email text a Super Admin typed in the decision popup. */
export interface DecisionEmailEdit {
  subject?: string;
  body?: string;
  saveAsDefault?: boolean;
}

/** The CFP page the chair chose (kept in the CFP's content as publicSlug). */
const pageText = (content: unknown): string | null => {
  const v = (content as Record<string, unknown> | null)?.publicSlug;
  return typeof v === 'string' && v.trim() ? v.trim() : null;
};

/** The license end and whether the conference is still on its first 30 days. */
const licenseOf = (row: {
  details: unknown;
  createdAt: Date;
  endDate?: string | null;
  suspendedAt: Date | null;
}) => {
  const { expiry, onTrial } = licenseExpiryOf(row);
  return {
    licenseExpiry: expiry,
    onTrial,
    suspended: row.suspendedAt !== null,
  };
};

type IndexRow = Awaited<ReturnType<ConferencesRepository['listIndex']>>[number];

/** A conference as the list rules see it, from the slim index (no about, details or settings text). */
const indexed = (r: IndexRow) => ({
  id: r.id,
  slug: r.slug,
  status: r.status,
  acronym: r.acronym,
  title: r.title,
  city: r.city,
  country: r.country,
  startDate: r.startDate,
  endDate: r.endDate,
  submissionDeadline: r.submissionDeadline?.toISOString() ?? null,
  createdAt: r.createdAt.toISOString(),
  estimated: Number(r.estimated) || 0,
  payFlag: r.payFlag,
  cfpStatus: r.cfpStatus,
  cfpSubmittedAt: r.cfpSubmittedAt?.toISOString() ?? null,
  cfpPage: r.cfpPage?.trim() ? r.cfpPage.trim() : null,
  ...licenseOf({
    details: r.licenseSet ? { licenseExpiry: r.licenseSet } : {},
    createdAt: r.createdAt,
    endDate: r.endDate,
    suspendedAt: r.suspendedAt,
  }),
  requester: {
    id: r.createdBy,
    name: displayName(
      r.requesterFirstName,
      r.requesterLastName,
      r.requesterEmail ?? 'Unknown',
      r.requesterStatus,
    ),
    affiliation: r.requesterAffiliation,
  },
});

/**
 * The super admin's side of the conference lifecycle: approving requests, deciding deletion
 * requests, and bringing a deleted conference back. Routes are @SuperAdminOnly().
 */
@Injectable()
export class ConferenceAdminService {
  constructor(
    private readonly database: DatabaseService,
    private readonly conferences: ConferencesRepository,
    private readonly notifications: NotificationsService,
    private readonly emails: ConferenceEmailsService,
    private readonly audit: AuditService,
  ) {}

  /** Submitted papers (withdrawn ones included, drafts not) per conference. */
  private async paperCounts(ids: string[]): Promise<Map<string, number>> {
    if (ids.length === 0) {
      return new Map();
    }
    const rows = await this.database.db
      .select({ conferenceId: submissions.conferenceId, n: count() })
      .from(submissions)
      .where(
        and(
          inArray(submissions.conferenceId, ids),
          ne(submissions.status, 'draft'),
        ),
      )
      .groupBy(submissions.conferenceId);
    return new Map(rows.map((r) => [r.conferenceId, Number(r.n)]));
  }

  /**
   * What each conference is doing, for the console's list and detail page: its papers, reviews,
   * registrations and the fees recorded (taxes included, by currency). Six grouped queries for the
   * whole list, never one per conference.
   */
  private async figures(
    ids: string[],
  ): Promise<Map<string, ConferenceFigures>> {
    const out = new Map<string, ConferenceFigures>();
    if (ids.length === 0) {
      return out;
    }
    const db = this.database.db;
    const of = (id: string) => {
      let f = out.get(id);
      if (!f) {
        f = {
          accepted: 0,
          withdrawn: 0,
          reviews: { done: 0, total: 0, overdue: 0 },
          registrations: { total: 0, paid: 0 },
          fees: [],
          chairs: 0,
        };
        out.set(id, f);
      }
      return f;
    };
    const papers = await db
      .select({
        id: submissions.conferenceId,
        accepted: sql<number>`count(*) filter (where ${submissions.status} = 'submitted' and ${submissions.outcome} in ('accept', 'registered'))::int`,
        withdrawn: sql<number>`count(*) filter (where ${submissions.status} = 'withdrawn')::int`,
      })
      .from(submissions)
      .where(inArray(submissions.conferenceId, ids))
      .groupBy(submissions.conferenceId);
    for (const p of papers) {
      Object.assign(of(p.id), { accepted: p.accepted, withdrawn: p.withdrawn });
    }
    const reviews = await db
      .select({
        id: submissions.conferenceId,
        total: sql<number>`count(*)::int`,
        done: sql<number>`count(*) filter (where ${reviewAssignments.status} = 'submitted')::int`,
        overdue: sql<number>`count(*) filter (where ${reviewAssignments.status} in ('assigned', 'accepted') and ${reviewAssignments.dueAt} < now())::int`,
      })
      .from(reviewAssignments)
      .innerJoin(
        submissions,
        eq(submissions.id, reviewAssignments.submissionId),
      )
      .where(
        and(
          inArray(submissions.conferenceId, ids),
          ne(submissions.status, 'withdrawn'),
          sql`${reviewAssignments.status} not in ('declined', 'removed')`,
        ),
      )
      .groupBy(submissions.conferenceId);
    for (const r of reviews) {
      of(r.id).reviews = { done: r.done, total: r.total, overdue: r.overdue };
    }
    const people = await db
      .select({
        id: conferenceParticipants.conferenceId,
        registered: conferenceParticipants.registered,
        payment: conferenceParticipants.payment,
        amount: conferenceParticipants.amount,
        taxes: conferenceParticipants.taxes,
        currency: sql<string>`coalesce(${conferenceParticipants.currency}, ${conferences.currency}, 'USD')`,
      })
      .from(conferenceParticipants)
      .innerJoin(
        conferences,
        eq(conferences.id, conferenceParticipants.conferenceId),
      )
      .where(inArray(conferenceParticipants.conferenceId, ids));
    for (const p of people) {
      const f = of(p.id);
      if (p.registered) {
        f.registrations.total += 1;
      }
      if (p.payment === 'paid') {
        f.registrations.paid += 1;
        const currency = p.currency.toUpperCase();
        let fee = f.fees.find((x) => x.currency === currency);
        if (!fee) {
          fee = { currency, total: 0, payments: 0 };
          f.fees.push(fee);
        }
        fee.total += totalOf(p.amount ?? 0, (p.taxes ?? []) as TaxValue[]);
        fee.payments += 1;
      }
    }
    for (const f of out.values()) {
      for (const fee of f.fees) {
        fee.total = Math.round(fee.total * 100) / 100;
      }
      f.fees.sort((a, b) => b.total - a.total);
    }
    const chairs = await db
      .select({
        id: conferenceMembers.conferenceId,
        n: sql<number>`count(distinct ${conferenceMembers.userId})::int`,
      })
      .from(conferenceMembers)
      .where(
        and(
          inArray(conferenceMembers.conferenceId, ids),
          eq(conferenceMembers.status, 'active'),
          inArray(conferenceMembers.role, ['chair', 'track_chair']),
        ),
      )
      .groupBy(conferenceMembers.conferenceId);
    for (const c of chairs) {
      of(c.id).chairs = c.n;
    }
    for (const id of ids) {
      of(id);
    }
    return out;
  }

  async list(status?: ConferenceStatus): Promise<AdminConferenceRow[]> {
    const rows = await this.conferences.listAll(this.database.db, status);
    const ids = rows.map((r) => r.id);
    const [papers, figures] = await Promise.all([
      this.paperCounts(ids),
      this.figures(ids),
    ]);
    return rows.map((row) => ({
      ...toConference(row, { myRoles: [], isChair: true }),
      papers: papers.get(row.id) ?? 0,
      figures: figures.get(row.id)!,
      ...licenseOf(row),
      requester: {
        id: row.createdBy,
        name: displayName(
          row.requesterFirstName,
          row.requesterLastName,
          row.requesterEmail ?? 'Unknown',
          row.requesterStatus,
        ),
        email: row.requesterEmail,
        affiliation: row.requesterAffiliation,
      },
    }));
  }

  /** The whole records of the conferences of one page (a list reads only a slim index of all of them). */
  private async pageRows(ids: string[]) {
    const rows = await this.conferences.listAll(
      this.database.db,
      undefined,
      undefined,
      undefined,
      ids,
    );
    const byId = new Map(
      rows.map((row) => [
        row.id,
        {
          ...toConference(row, { myRoles: [], isChair: true }),
          ...licenseOf(row),
          requester: {
            id: row.createdBy,
            name: displayName(
              row.requesterFirstName,
              row.requesterLastName,
              row.requesterEmail ?? 'Unknown',
              row.requesterStatus,
            ),
            email: row.requesterEmail,
            affiliation: row.requesterAffiliation,
          },
        },
      ]),
    );
    return ids.flatMap((id) => {
      const row = byId.get(id);
      return row ? [row] : [];
    });
  }

  /** The dashboard's conference figures: counts and the first licenses to end, without reading every conference's figures. */
  async overview(): Promise<AdminConferenceOverviewResponse> {
    const today = todayIso();
    const all = (await this.conferences.listIndex(this.database.db)).map(
      indexed,
    );
    // The same "Live" and "On trial" the Conferences page counts, so a Dashboard figure is the figure on the page its link opens.
    const live = all.filter((c) => inGroup(c, 'live', today));
    const stages = { setup: 0, open: 0, review: 0, now: 0, over: 0 };
    // The stage bars also take the conferences whose event is over but whose license has not ended.
    for (const c of all) {
      if (['active', 'trial', 'finished'].includes(shownStatus(c, today))) {
        stages[stageOf(c, today)] += 1;
      }
    }
    const byEnd = [...live].sort((a, b) =>
      a.licenseExpiry.localeCompare(b.licenseExpiry),
    );
    const first = byEnd.slice(0, 5);
    const papers = await this.paperCounts(first.map((c) => c.id));
    return {
      live: live.length,
      onTrial: live.filter((c) => c.onTrial).length,
      waitingApproval: all.filter((c) => c.status === 'pending_approval')
        .length,
      stages,
      endingThisWeek: live.filter((c) => {
        const left = daysLeft(c.licenseExpiry, today);
        return left >= 0 && left <= 7;
      }).length,
      expiring: first.map((c) => ({
        id: c.id,
        acronym: c.acronym,
        title: c.title,
        papers: papers.get(c.id) ?? 0,
        onTrial: c.onTrial,
        licenseExpiry: c.licenseExpiry,
      })),
    };
  }

  /** One conference as the console shows it (the detail page): the list's row, with its figures. */
  async getRow(conferenceId: string): Promise<AdminConferenceRow> {
    const [row] = await this.conferences.listAll(
      this.database.db,
      undefined,
      undefined,
      conferenceId,
    );
    if (!row) {
      throw AppException.notFound('The conference');
    }
    const [papers, figures] = await Promise.all([
      this.paperCounts([row.id]),
      this.figures([row.id]),
    ]);
    return {
      ...toConference(row, { myRoles: [], isChair: true }),
      papers: papers.get(row.id) ?? 0,
      figures: figures.get(row.id)!,
      ...licenseOf(row),
      requester: {
        id: row.createdBy,
        name: displayName(
          row.requesterFirstName,
          row.requesterLastName,
          row.requesterEmail ?? 'Unknown',
          row.requesterStatus,
        ),
        email: row.requesterEmail,
        affiliation: row.requesterAffiliation,
      },
    };
  }

  /**
   * One page of the Conferences list. The conferences themselves are small rows, so the filters,
   * the tile counts and the sort run over all of them; the heavy part (papers, reviews,
   * registrations, fees) is only read for the rows of the page (for every match only when the sort
   * is by one of those figures).
   */
  async listPage(
    query: AdminConferencePageQuery,
  ): Promise<AdminConferencePageResponse> {
    const today = todayIso();
    const all = (await this.conferences.listIndex(this.database.db)).map(
      indexed,
    );
    const matches = filterConferences(all, query, today);
    const sort = query.sort ?? 'created';
    const dir = query.dir ?? defaultDir(sort);
    let papers = new Map<string, number>();
    let figures = new Map<string, ConferenceFigures>();
    let ordered: typeof matches;
    if (FIGURE_SORTS.includes(sort as 'papers')) {
      const ids = matches.map((c) => c.id);
      [papers, figures] = await Promise.all([
        sort === 'papers' ? this.paperCounts(ids) : Promise.resolve(papers),
        sort === 'papers' ? Promise.resolve(figures) : this.figures(ids),
      ]);
      const value = (c: (typeof matches)[number]): SortValue => {
        if (sort === 'papers') {
          return papers.get(c.id) ?? 0;
        }
        const f = figures.get(c.id);
        return sort === 'reviews'
          ? f && f.reviews.total
            ? f.reviews.done / f.reviews.total
            : -1
          : (f?.registrations.total ?? 0);
      };
      ordered = sortConferences(matches, value, dir);
    } else {
      const value = (c: (typeof matches)[number]): SortValue =>
        sort === 'conference'
          ? c.acronym.toLowerCase()
          : sort === 'dates'
            ? (c.startDate ?? '')
            : sort === 'license'
              ? c.licenseExpiry
              : c.createdAt;
      ordered = sortConferences(matches, value, dir);
    }
    const offset = query.offset ?? 0;
    const page = await this.pageRows(
      ordered.slice(offset, offset + (query.limit ?? 50)).map((c) => c.id),
    );
    const ids = page.map((c) => c.id);
    const [pagePapers, pageFigures] = await Promise.all([
      this.paperCounts(ids),
      this.figures(ids),
    ]);
    return {
      rows: page.map((c) => ({
        ...c,
        papers: pagePapers.get(c.id) ?? 0,
        figures: pageFigures.get(c.id)!,
      })),
      total: matches.length,
      counts: countConferences(all, today),
      countries: [
        ...new Set(all.map((c) => c.country).filter((x): x is string => !!x)),
      ].sort(),
    };
  }

  /**
   * Suspend: the conference becomes read-only for its chairs, team, authors and reviewers
   * (SuspensionGuard) until reactivated. Its chairs are told. Reactivate undoes it.
   */
  async setSuspended(
    admin: AuthUser,
    conferenceId: string,
    suspend: boolean,
    reason: string | null | undefined,
    client: ClientInfo,
  ): Promise<void> {
    await this.database.transaction(async (tx) => {
      const [row] = await tx
        .select({
          acronym: conferences.acronym,
          status: conferences.status,
          suspendedAt: conferences.suspendedAt,
        })
        .from(conferences)
        .where(eq(conferences.id, conferenceId))
        .for('update');
      if (!row) {
        throw AppException.notFound('The conference');
      }
      if (row.status !== 'active' && row.status !== 'archived') {
        throw AppException.businessRule(
          'Only a live or archived conference can be suspended.',
        );
      }
      if ((row.suspendedAt !== null) === suspend) {
        return;
      }
      await tx
        .update(conferences)
        .set({
          suspendedAt: suspend ? new Date() : null,
          updatedAt: new Date(),
        })
        .where(eq(conferences.id, conferenceId));
      await this.notifications.notifyChairs(tx, conferenceId, {
        kind: 'conference_suspension',
        title: suspend
          ? `${row.acronym} is suspended`
          : `${row.acronym} is active again`,
        body: suspend
          ? (reason ??
            'Nothing can be changed in it for now. Contact Smartconferu support.')
          : 'Smartconferu lifted the suspension.',
      });
      await this.audit.record(
        {
          action: suspend ? 'conference.suspended' : 'conference.reactivated',
          actorId: admin.id,
          entityType: 'conference',
          entityId: conferenceId,
          client,
          data: { acronym: row.acronym, ...(reason ? { reason } : {}) },
        },
        tx,
      );
    });
  }

  /** "Ask for info" on a conference request: the chair who asked gets the message (notification and
   *  email), and it joins the request's thread in the console. The request stays waiting. */
  async askForInfo(
    admin: AuthUser,
    conferenceId: string,
    message: string,
    client: ClientInfo,
  ): Promise<void> {
    await this.database.transaction(async (tx) => {
      const facts = await this.emails.facts(tx, conferenceId);
      const [row] = await tx
        .select({
          status: conferences.status,
          createdBy: conferences.createdBy,
        })
        .from(conferences)
        .where(eq(conferences.id, conferenceId));
      if (!row || row.status !== 'pending_approval') {
        throw AppException.businessRule(
          'This request is no longer waiting for a decision.',
        );
      }
      await tx.insert(adminNotes).values({
        queue: 'requests',
        itemId: conferenceId,
        kind: 'message',
        authorId: admin.id,
        text: message,
      });
      await this.notifications.notify(tx, [row.createdBy], {
        kind: 'conference_info_requested',
        title: `More information needed: ${facts.acronym}`,
        body: message,
        conferenceId,
      });
      await this.emails.infoRequested(
        tx,
        { ...facts, createdBy: row.createdBy },
        message,
        admin.id,
      );
      await this.audit.record(
        {
          action: 'conference.info_requested',
          actorId: admin.id,
          entityType: 'conference',
          entityId: conferenceId,
          client,
          data: { acronym: facts.acronym },
        },
        tx,
      );
    });
  }

  /**
   * What waits for a decision in the two big queues, reduced to what the sidebar badges, the bell, Ctrl K and the dashboard show (no whole records):
   * the 500 oldest conference requests and Calls for Papers sent for review, oldest first.
   */
  async pendingItems(): Promise<PendingItemsResponse> {
    const [requests, cfps] = await Promise.all([
      this.conferences.listIndex(
        this.database.db,
        undefined,
        'pending_approval',
      ),
      this.conferences.listIndex(this.database.db, ['in_review']),
    ]);
    const slim = (rows: IndexRow[], since: (r: IndexRow) => Date) =>
      rows
        .map((r) => ({
          id: r.id,
          acronym: r.acronym,
          title: r.title,
          person: displayName(
            r.requesterFirstName,
            r.requesterLastName,
            r.requesterEmail ?? 'Unknown',
            r.requesterStatus,
          ),
          since: since(r).toISOString(),
        }))
        .sort((a, b) => a.since.localeCompare(b.since))
        .slice(0, 500);
    return {
      requests: slim(requests, (r) => r.createdAt),
      cfps: slim(cfps, (r) => r.cfpSubmittedAt ?? r.createdAt),
    };
  }

  /** One page of Conference Requests: tabs, search and sort on the server; only the page's rows get their paper count. */
  async requestPage(query: QueueRowsQuery): Promise<AdminRequestPageResponse> {
    const all = (await this.conferences.listIndex(this.database.db))
      .filter((r) => r.status !== 'deleted')
      .map(indexed);
    const page = pageQueue(all, query, {
      isPending: (c) => c.status === 'pending_approval',
      text: (c) =>
        `${c.title} ${c.acronym} ${c.requester.name} ${c.country ?? ''}`,
      since: (c) => c.createdAt,
      sorts: {
        conference: (c) => c.acronym.toLowerCase(),
        by: (c) => c.requester.name.toLowerCase(),
        dates: (c) => c.startDate ?? '',
        location: (c) =>
          (
            [c.city, c.country].filter(Boolean).join(', ') || 'Online'
          ).toLowerCase(),
        papers: (c) => c.estimated,
      },
    });
    const rows = await this.pageRows(page.rows.map((c) => c.id));
    const papers = await this.paperCounts(rows.map((c) => c.id));
    return {
      ...page,
      rows: rows.map((c) => ({ ...c, papers: papers.get(c.id) ?? 0 })),
    };
  }

  /** One page of CFP Page Review (sent for approval, published, sent back). */
  async cfpPage(query: QueueRowsQuery): Promise<AdminCfpPageResponse> {
    const index = (
      await this.conferences.listIndex(this.database.db, [
        'in_review',
        'published',
        'rejected',
      ])
    ).map(indexed);
    const states = ['in_review', 'published', 'rejected'] as const;
    const all = states.flatMap((s) => index.filter((c) => c.cfpStatus === s));
    const today = todayIso();
    const flags = (c: (typeof all)[number]) =>
      (c.submissionDeadline && c.submissionDeadline.slice(0, 10) < today
        ? 1
        : 0) +
      (c.licenseExpiry < today ? 1 : 0) +
      (c.payFlag ? 1 : 0);
    const page = pageQueue(all, query, {
      isPending: (c) => c.cfpStatus === 'in_review',
      text: (c) =>
        `${c.title} ${c.acronym} ${c.id} ${c.slug} ${c.cfpPage ?? ''}`,
      since: (c) => c.cfpSubmittedAt ?? c.createdAt,
      sorts: {
        page: (c) => c.acronym.toLowerCase(),
        chair: (c) => c.requester.name.toLowerCase(),
        deadline: (c) => c.submissionDeadline ?? '',
        checks: flags,
      },
    });
    return {
      ...page,
      rows: await this.cfpRows(page.rows.map((c) => c.id)),
    };
  }

  /** The Calls for Papers waiting for approval (or in another state), newest conference first. */
  async listCfps(cfpState: CfpStatus): Promise<AdminCfpResponse[]> {
    const rows = await this.conferences.listAll(
      this.database.db,
      undefined,
      cfpState,
    );
    return this.presentCfps(rows);
  }

  /** The whole CFP records of the conferences of one page of CFP Page Review, in the order given. */
  private async cfpRows(ids: string[]): Promise<AdminCfpResponse[]> {
    const rows = await this.conferences.listAll(
      this.database.db,
      undefined,
      undefined,
      undefined,
      ids,
    );
    const byId = new Map(rows.map((r) => [r.id, r]));
    return this.presentCfps(
      ids.flatMap((id) => {
        const row = byId.get(id);
        return row ? [row] : [];
      }),
    );
  }

  private async presentCfps(
    rows: Awaited<ReturnType<ConferencesRepository['listAll']>>,
  ): Promise<AdminCfpResponse[]> {
    const ids = rows.map((r) => r.id);
    const [papers, pages] = await Promise.all([
      this.paperCounts(ids),
      ids.length
        ? this.database.db
            .select({
              conferenceId: cfps.conferenceId,
              content: cfps.content,
              submittedAt: cfps.submittedAt,
            })
            .from(cfps)
            .where(inArray(cfps.conferenceId, ids))
        : Promise.resolve([]),
    ]);
    const pageOf = new Map(pages.map((p) => [p.conferenceId, p]));
    return rows.map((row) => ({
      cfpPage: pageText(pageOf.get(row.id)?.content),
      cfpSubmittedAt: pageOf.get(row.id)?.submittedAt?.toISOString() ?? null,
      ...toConference(row, { myRoles: [], isChair: true }),
      papers: papers.get(row.id) ?? 0,
      ...licenseOf(row),
      requester: {
        id: row.createdBy,
        name: displayName(
          row.requesterFirstName,
          row.requesterLastName,
          row.requesterEmail ?? 'Unknown',
          row.requesterStatus,
        ),
        email: row.requesterEmail,
        affiliation: row.requesterAffiliation,
      },
    }));
  }

  /** Approve: the Call for Papers goes live and the submission link opens. Decline: back to the chairs with a note. */
  async decideCfp(
    admin: AuthUser,
    conferenceId: string,
    approve: boolean,
    note: string | null | undefined,
    client: ClientInfo,
  ): Promise<void> {
    await this.database.transaction(async (tx) => {
      const now = new Date();
      const moved = await this.conferences.decideCfp(tx, conferenceId, {
        status: approve ? 'published' : 'rejected',
        decidedAt: now,
        adminNote: approve ? null : (note ?? null),
      });
      if (!moved) {
        const exists = await this.conferences.findById(tx, conferenceId);
        if (!exists) throw AppException.notFound('The conference');
        throw AppException.businessRule(
          'This Call for Papers is not waiting for approval (it was already decided, or was never sent).',
        );
      }
      const conference = await this.conferences.findById(tx, conferenceId);
      await this.notifications.notifyChairs(tx, conferenceId, {
        // Its own kind, so the bell can open the Call for Papers page.
        kind: 'cfp_decision',
        title: approve
          ? 'Call for Papers approved'
          : 'Call for Papers not approved',
        body: approve ? conference!.acronym : (note ?? conference!.acronym),
      });
      await this.emails.cfpDecided(
        tx,
        conference!,
        approve,
        note ?? null,
        admin.id,
      );
      await this.audit.record(
        {
          action: approve ? 'cfp.approved' : 'cfp.declined',
          actorId: admin.id,
          entityType: 'conference',
          entityId: conferenceId,
          client,
          data: note ? { note } : undefined,
        },
        tx,
      );
    });
  }

  /** Approve: the conference goes live and gets its email templates. Decline: with a note. */
  async decide(
    admin: AuthUser,
    conferenceId: string,
    approve: boolean,
    note: string | null | undefined,
    client: ClientInfo,
    email?: DecisionEmailEdit,
  ): Promise<void> {
    const override = this.decisionOverride(approve, email);
    await this.database.transaction(async (tx) => {
      const moved = await this.conferences.moveStatus(
        tx,
        conferenceId,
        'pending_approval',
        { status: approve ? 'active' : 'rejected', adminNote: note ?? null },
      );
      if (!moved) {
        const exists = await this.conferences.findById(tx, conferenceId);
        if (!exists) throw AppException.notFound('The conference');
        throw AppException.businessRule(
          'This conference request has already been decided.',
        );
      }
      const conference = await this.conferences.findById(tx, conferenceId);
      if (approve) {
        await this.conferences.copyEmailTemplates(tx, conferenceId);
      }
      await this.notifications.notify(tx, [conference!.createdBy], {
        kind: 'conference_decision',
        title: approve ? 'Conference approved' : 'Conference request declined',
        body: note ?? conference!.acronym,
        conferenceId,
      });
      if (override && email?.saveAsDefault) {
        await this.emails.saveDecisionDefault(tx, approve, override, admin.id);
      }
      await this.emails.decided(tx, conference!, approve, admin.id, override);
      await this.audit.record(
        {
          action: approve ? 'conference.approved' : 'conference.declined',
          actorId: admin.id,
          entityType: 'conference',
          entityId: conferenceId,
          client,
          data: note ? { note } : undefined,
        },
        tx,
      );
    });
  }

  /** What the decision popup shows: both emails as plain text, and the logo they carry. */
  decisionEmails() {
    return this.emails.decisionDefaults(this.database.db);
  }

  /** The popup's edited text (plain) as the email's own: HTML body; an approval must keep the link to the conference. */
  private decisionOverride(
    approve: boolean,
    email?: DecisionEmailEdit,
  ): { subject?: string; body?: string } | undefined {
    const subject = email?.subject?.trim() || undefined;
    const text = email?.body?.trim() || undefined;
    if (!subject && !text) {
      return undefined;
    }
    if (approve && text && !text.includes('{{dashboard_link}}')) {
      throw AppException.validation(
        'The email must keep the conference link.',
        [
          {
            field: 'emailBody',
            errors: [
              'must contain {{dashboard_link}} so the chair can open the conference',
            ],
          },
        ],
      );
    }
    return { subject, body: text ? textToHtml(text) : undefined };
  }

  async listDeletionRequests(
    status?: string,
    requestedBy?: string,
    conferenceIds?: string[],
  ): Promise<DeletionRequestResponse[]> {
    const rows =
      conferenceIds && conferenceIds.length === 0
        ? []
        : await this.conferences.listDeletionRequests(
            this.database.db,
            status,
            { requestedBy, conferenceIds },
          );
    const papers = await this.paperCounts([
      ...new Set(rows.map((r) => r.conferenceId)),
    ]);
    return rows.map((row) => ({
      papers: papers.get(row.conferenceId) ?? 0,
      id: row.id,
      conferenceId: row.conferenceId,
      acronym: row.acronym,
      title: row.title,
      status: row.status,
      reason: row.reason,
      adminNote: row.adminNote,
      requestedBy: {
        id: row.requestedBy,
        name: displayName(
          row.requesterFirstName,
          row.requesterLastName,
          row.requesterEmail ?? 'Unknown',
          row.requesterStatus,
        ),
        email: row.requesterEmail,
      },
      createdAt: row.createdAt.toISOString(),
      decidedAt: row.decidedAt?.toISOString() ?? null,
    }));
  }

  /** Approving marks the archived conference deleted: it disappears from every list. */
  async decideDeletion(
    admin: AuthUser,
    requestId: string,
    approve: boolean,
    note: string | null | undefined,
    client: ClientInfo,
  ): Promise<void> {
    await this.database.transaction(async (tx) => {
      const request = await this.conferences.closePendingDeletionRequest(
        tx,
        { id: requestId },
        {
          status: approve ? 'approved' : 'rejected',
          adminNote: note ?? null,
          decidedBy: admin.id,
        },
      );
      if (!request) {
        throw AppException.businessRule(
          'This request has already been decided or was taken back.',
        );
      }
      const conference = await this.conferences.findById(
        tx,
        request.conferenceId,
      );
      if (approve) {
        const deleted = await this.conferences.moveStatus(
          tx,
          request.conferenceId,
          'archived',
          { status: 'deleted', deletedAt: new Date() },
        );
        if (!deleted) {
          throw AppException.businessRule(
            'Only an archived conference can be deleted.',
          );
        }
      }
      await this.notifications.notify(tx, [request.requestedBy], {
        kind: 'conference_decision',
        title: approve
          ? `${conference!.acronym} was deleted`
          : `Deletion of ${conference!.acronym} was not approved`,
        body: approve
          ? 'The Super Admin approved your request. The conference no longer appears in any list.'
          : (note ?? 'The conference stays archived.'),
        // A deleted conference's notifications shouldn't link back to it.
        conferenceId: approve ? null : request.conferenceId,
      });
      await this.emails.deletionDecided(
        tx,
        conference!,
        request.requestedBy,
        approve,
        note ?? null,
        admin.id,
      );
      await this.audit.record(
        {
          action: approve
            ? 'conference.deleted'
            : 'conference.deletion_rejected',
          actorId: admin.id,
          entityType: 'conference',
          entityId: request.conferenceId,
          client,
          data: note ? { note } : undefined,
        },
        tx,
      );
    });
  }

  /** Deleted → archived; its chairs can restore it from there. */
  async restoreDeleted(
    admin: AuthUser,
    conferenceId: string,
    client: ClientInfo,
  ): Promise<void> {
    await this.database.transaction(async (tx) => {
      const moved = await this.conferences.moveStatus(
        tx,
        conferenceId,
        'deleted',
        { status: 'archived', deletedAt: null },
      );
      if (!moved) {
        throw AppException.businessRule('This conference is not deleted.');
      }
      const conference = await this.conferences.findById(tx, conferenceId);
      const asker =
        (await this.conferences.lastApprovedDeletionRequester(
          tx,
          conferenceId,
        )) ?? conference!.createdBy;
      await this.notifications.notify(tx, [asker], {
        kind: 'conference_decision',
        title: `${conference!.acronym} is back`,
        body: 'The Super Admin brought the conference back. It is archived: restore it from Conference Settings when you want it open again.',
        conferenceId,
      });
      await this.emails.restored(tx, conference!, asker, admin.id);
      await this.audit.record(
        {
          action: 'conference.undeleted',
          actorId: admin.id,
          entityType: 'conference',
          entityId: conferenceId,
          client,
        },
        tx,
      );
    });
  }
}
