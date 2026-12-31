import { Injectable } from '@nestjs/common';
import type { AuthUser } from '../../core/auth/auth-user.js';
import { DatabaseService } from '../../core/database/database.service.js';
import { AppException } from '../../core/errors/app.exception.js';
import * as rules from '../../core/rbac/access-rules.js';
import { AccessService } from '../../core/rbac/access.service.js';
import { ScreeningService } from '../submissions/screening.service.js';
import { SubmissionsRepository } from '../submissions/submissions.repository.js';
import { SubmissionsService } from '../submissions/submissions.service.js';
import {
  entryOf,
  facetsOf,
  matchesStage,
  ordered,
  passes,
  type Entry,
  type PaperFilters,
  type QuickKey,
} from './chair-paper-index.js';
import {
  initialEntryOf,
  initialFacetsOf,
  initialOrdered,
  initialPasses,
  onInitialList,
} from './chair-initial-check.js';
import {
  plagEntryOf,
  plagFacetsOf,
  plagOrdered,
  plagPasses,
} from './chair-plagiarism.js';
import {
  peerEntryOf,
  peerFacetsOf,
  peerSentOf,
  peerOrdered,
  peerPasses,
} from './chair-peer-review.js';
import { reviewersPerPaperOf } from '../../core/policy/conference-policy.js';
import {
  reviewRowsOf,
  reviewRowsOrdered,
  reviewRowsPass,
  sentSummary,
} from './chair-review-rows.js';
import type {
  ReviewRowsQuery,
  ReviewRowsResponse,
} from './dto/review-rows.dto.js';
import { paperId } from '../submissions/submission.mapper.js';
import {
  reviewerOrdered,
  reviewerPasses,
  reviewerRowsOf,
  type MemberLite,
} from './chair-reviewer-rows.js';
import { MembersRepository } from '../conferences/members.repository.js';
import { displayName } from '../conferences/conference.mapper.js';
import type {
  ReviewerRowsQuery,
  ReviewerRowsResponse,
} from './dto/review-rows.dto.js';
import { DecisionsService } from './decisions.service.js';
import type {
  ChairPapersQuery,
  ChairPapersResponse,
} from './dto/chair-papers.dto.js';
import { dashboardOf, type ChairDashboard } from './chair-dashboard.js';
import { ReviewRoundsRepository } from './review-rounds.repository.js';
import { ReviewsRepository } from './reviews.repository.js';

const DEFAULT_LIMIT = 50;

/**
 * The chair's paper lists one page at a time: the stage, filters and sort are worked out on the server from a slim index of the
 * conference's papers (`SubmissionsRepository.chairIndex`), and only the papers of the asked page are read in full.
 */
@Injectable()
export class ChairPapersService {
  constructor(
    private readonly database: DatabaseService,
    private readonly access: AccessService,
    private readonly papers: SubmissionsService,
    private readonly submissions: SubmissionsRepository,
    private readonly decisions: DecisionsService,
    private readonly screening: ScreeningService,
    private readonly reviews: ReviewsRepository,
    private readonly rounds: ReviewRoundsRepository,
    private readonly members: MembersRepository,
  ) {}

  async page(
    user: AuthUser,
    conferenceId: string,
    query: ChairPapersQuery,
  ): Promise<ChairPapersResponse> {
    const db = this.database.db;
    const access = await this.access.requireConference(user, conferenceId, db);
    if (!rules.isChair(access)) {
      throw AppException.forbidden(
        'Only a chair of this conference can see this list.',
      );
    }
    const [rows, decisionTypes, screening, info, stats] = await Promise.all([
      this.submissions.chairIndex(db, conferenceId),
      this.decisions.decisionTypes(user, conferenceId),
      this.screening.getSettings(user, conferenceId),
      this.submissions.conferenceInfo(db, conferenceId),
      this.reviews.paperStats(db, conferenceId),
    ]);
    const flags = {
      initialCheck: screening.settings.initialCheck !== false,
      plagiarism: screening.settings.plagiarism !== false,
    };
    const acronym = info?.acronym ?? '';
    // The paper id of every paper ("ICX-12"), for the Previous / Next of a paper's own page.
    const labelOf = new Map(
      rows.map((r) => [r.id, paperId(acronym, r.paperNo)]),
    );
    const offset = query.offset ?? 0;
    const limit = query.limit ?? DEFAULT_LIMIT;
    if (query.list === 'peer') {
      const { entries, target, deadline, now } = await this.buildPeer(
        db,
        conferenceId,
        {
          rows,
          acronym,
          stats,
          flags,
          decisionTypes,
          info,
        },
      );
      const f = {
        filter: query.prFilter,
        track: query.prTrack,
        id: query.prId,
        title: query.prTitle,
        reviewers: query.prReviewers,
        due: query.prDue,
        score: query.prScore,
        sentFrom: query.prSentFrom,
        sentTo: query.prSentTo,
        decision: query.prDecision,
        ic: query.prIc,
        pl: query.prPl,
        q: query.prQ,
        keep: query.prKeep,
        only: query.prOnly,
      };
      const tracks = new Set(entries.map((e) => e.track).filter(Boolean));
      const inTrack =
        f.only || !f.track || f.track === 'all' || !tracks.has(f.track)
          ? entries
          : entries.filter((e) => e.track === f.track);
      const matching = peerOrdered(
        inTrack.filter((e) => peerPasses(e, f, target, now)),
        query.prSort,
        query.dir ?? 'asc',
      );
      return this.respond(user, conferenceId, stats, {
        ids: matching.map((e) => e.row.id),
        labelOf,
        all: entries.length,
        offset,
        limit,
        idsOnly: query.idsOnly === true,
        extra: query.facets
          ? {
              initial: {
                ...peerFacetsOf(entries, f, target, deadline),
                // The reviews sent in the range, over the papers the list is about (its bucket, track and column filters), not the whole conference.
                ...(f.sentFrom || f.sentTo
                  ? {
                      sent: peerSentOf(
                        inTrack.filter((e) =>
                          peerPasses(
                            e,
                            { ...f, sentFrom: undefined, sentTo: undefined },
                            target,
                            now,
                          ),
                        ),
                        f.sentFrom,
                        f.sentTo,
                      ),
                    }
                  : {}),
              },
            }
          : {},
      });
    }
    if (query.list === 'plagiarism') {
      const none = {
        reviewersAssigned: 0,
        reviewsReceived: 0,
        averageScore: null,
      };
      const entries = rows
        .filter(onInitialList)
        .map((row) =>
          plagEntryOf(
            row,
            acronym,
            stats.get(row.id) ?? none,
            screening.criteria,
            flags,
          ),
        );
      const group = query.group ?? 'in';
      const pool = entries.filter((e) =>
        group === 'in' ? e.inStep : !e.inStep && flags.initialCheck,
      );
      const matching = plagOrdered(
        pool.filter((e) => plagPasses(e, query, group)),
        query.sort === 'id' ? (query.dir ?? 'asc') : undefined,
      );
      return this.respond(user, conferenceId, stats, {
        ids: matching.map((e) => e.row.id),
        labelOf,
        all: entries.length,
        offset,
        limit,
        idsOnly: query.idsOnly === true,
        extra: query.facets
          ? { initial: { ...plagFacetsOf(entries, flags.initialCheck) } }
          : {},
      });
    }
    if (query.list === 'initial') {
      const entries = rows
        .filter(onInitialList)
        .map((row) => initialEntryOf(row, acronym, screening.criteria, flags));
      const scopeOn = screening.settings.scopeCheck !== false;
      const matching = initialOrdered(
        entries.filter((e) => initialPasses(e, query, scopeOn)),
        query.sort === 'id' ? (query.dir ?? 'asc') : undefined,
      );
      return this.respond(user, conferenceId, stats, {
        ids: matching.map((e) => e.row.id),
        labelOf,
        all: entries.length,
        offset,
        limit,
        idsOnly: query.idsOnly === true,
        extra: query.facets ? { initial: { ...initialFacetsOf(entries) } } : {},
      });
    }
    const none = {
      reviewersAssigned: 0,
      reviewsReceived: 0,
      averageScore: null,
    };
    const all: Entry[] = rows.map((row) =>
      entryOf(row, acronym, stats.get(row.id) ?? none, flags, decisionTypes),
    );

    const stage: QuickKey = query.stage ?? 'all';
    const filters: PaperFilters = { ...query };
    const now = Date.now();
    const matching = ordered(
      all.filter((e) => matchesStage(e, stage) && passes(e, filters, now)),
      query.sort,
      query.dir ?? 'asc',
    );
    return this.respond(user, conferenceId, stats, {
      ids: matching.map((e) => e.row.id),
      labelOf,
      all: all.length,
      offset,
      limit,
      idsOnly: query.idsOnly === true,
      extra: query.facets
        ? { facets: facetsOf(all, stage, decisionTypes) }
        : {},
    });
  }

  /** The chair's Dashboard: figures and short lists over every paper, so the browser reads none of them. */
  async dashboard(
    user: AuthUser,
    conferenceId: string,
  ): Promise<ChairDashboard> {
    const db = this.database.db;
    const access = await this.access.requireConference(user, conferenceId, db);
    if (!rules.isChair(access)) {
      throw AppException.forbidden(
        'Only a chair of this conference can see the dashboard.',
      );
    }
    const [rows, decisionTypes, screening, info, stats] = await Promise.all([
      this.submissions.chairIndex(db, conferenceId),
      this.decisions.decisionTypes(user, conferenceId),
      this.screening.getSettings(user, conferenceId),
      this.submissions.conferenceInfo(db, conferenceId),
      this.reviews.paperStats(db, conferenceId),
    ]);
    const flags = {
      initialCheck: screening.settings.initialCheck !== false,
      plagiarism: screening.settings.plagiarism !== false,
    };
    const acronym = info?.acronym ?? '';
    const none = {
      reviewersAssigned: 0,
      reviewsReceived: 0,
      averageScore: null,
    };
    const all = rows.map((row) =>
      entryOf(row, acronym, stats.get(row.id) ?? none, flags, decisionTypes),
    );
    const { entries, target } = await this.buildPeer(db, conferenceId, {
      rows,
      acronym,
      stats,
      flags,
      decisionTypes,
      info,
    });
    const figures = dashboardOf(all, entries, target);
    const people = await this.members.list(db, conferenceId, 'reviewer');
    const pool = people.map((p) => {
      const w =
        figures.workload[
          p.member.userId !== null ? `u:${p.member.userId}` : `m:${p.member.id}`
        ];
      return {
        name: displayName(
          p.firstName,
          p.lastName,
          p.member.displayName ?? p.email ?? p.member.invitedEmail ?? 'Invited',
          p.userStatus,
        ),
        assigned: w?.assigned ?? 0,
        done: w?.done ?? 0,
      };
    });
    const loads = pool.filter((p) => p.assigned > 0).map((p) => p.assigned);
    return {
      ...figures,
      reviewers: {
        total: pool.length,
        top: [...pool]
          .sort((a, b) => b.assigned - a.assigned || b.done - a.done)
          .slice(0, 6),
        withLoad: loads.length,
        heaviest: loads.length ? Math.max(...loads) : 0,
        lightest: loads.length ? Math.min(...loads) : 0,
        loadTotal: loads.reduce((sum, n) => sum + n, 0),
      },
    };
  }

  /** The conference's papers as the Peer Review pages count them (reviewers, reviews, stage), one entry per submitted paper. */
  private async buildPeer(
    db: DatabaseService['db'],
    conferenceId: string,
    c: {
      rows: Awaited<ReturnType<SubmissionsRepository['chairIndex']>>;
      acronym: string;
      stats: Awaited<ReturnType<ReviewsRepository['paperStats']>>;
      flags: { initialCheck: boolean; plagiarism: boolean };
      decisionTypes: Awaited<ReturnType<DecisionsService['decisionTypes']>>;
      info: Awaited<ReturnType<SubmissionsRepository['conferenceInfo']>>;
    },
  ) {
    const none = {
      reviewersAssigned: 0,
      reviewsReceived: 0,
      averageScore: null,
    };
    const [assignments, pending, settings] = await Promise.all([
      this.reviews.assignmentsOfConference(db, conferenceId),
      this.reviews.pendingOfConference(db, conferenceId),
      this.submissions.conferenceSettings(db, conferenceId),
    ]);
    const target = reviewersPerPaperOf(settings);
    const deadline = c.info?.reviewDeadline
      ? c.info.reviewDeadline.toISOString().slice(0, 10)
      : '';
    const byPaper = new Map<string, typeof assignments>();
    for (const b of assignments) {
      const list = byPaper.get(b.assignment.submissionId) ?? [];
      list.push(b);
      byPaper.set(b.assignment.submissionId, list);
    }
    const waiting = new Map<string, typeof pending>();
    for (const b of pending) {
      const list = waiting.get(b.pending.submissionId) ?? [];
      list.push(b);
      waiting.set(b.pending.submissionId, list);
    }
    const now = Date.now();
    const entries = c.rows
      .filter((r) => r.status !== 'draft' && r.status !== 'withdrawn')
      .map((row) =>
        peerEntryOf(
          row,
          c.acronym,
          c.stats.get(row.id) ?? none,
          byPaper.get(row.id) ?? [],
          waiting.get(row.id) ?? [],
          target,
          deadline,
          c.flags,
          c.decisionTypes,
          now,
        ),
      );
    return { entries, target, deadline, now };
  }

  /** The Reviewers page: one row per committee member with their papers and workload, a page at a time. */
  async reviewerRows(
    user: AuthUser,
    conferenceId: string,
    query: ReviewerRowsQuery,
  ): Promise<ReviewerRowsResponse> {
    const db = this.database.db;
    const access = await this.access.requireConference(user, conferenceId, db);
    if (!rules.isChair(access)) {
      throw AppException.forbidden(
        'Only a chair of this conference can see this list.',
      );
    }
    const [rows, decisionTypes, screening, info, stats, people] =
      await Promise.all([
        this.submissions.chairIndex(db, conferenceId),
        this.decisions.decisionTypes(user, conferenceId),
        this.screening.getSettings(user, conferenceId),
        this.submissions.conferenceInfo(db, conferenceId),
        this.reviews.paperStats(db, conferenceId),
        this.members.list(db, conferenceId, 'reviewer'),
      ]);
    const flags = {
      initialCheck: screening.settings.initialCheck !== false,
      plagiarism: screening.settings.plagiarism !== false,
    };
    const { entries } = await this.buildPeer(db, conferenceId, {
      rows,
      acronym: info?.acronym ?? '',
      stats,
      flags,
      decisionTypes,
      info,
    });
    const members: MemberLite[] = people
      .filter((p) => p.member.status !== 'removed')
      .map((p) => ({
        memberId: p.member.id,
        userId: p.member.userId,
        name: displayName(
          p.firstName,
          p.lastName,
          p.member.displayName ?? p.email ?? p.member.invitedEmail ?? 'Invited',
          p.userStatus,
        ),
        email: p.email ?? p.member.invitedEmail ?? '',
        affiliation: p.affiliation ?? '',
        tracks: [...new Set(p.member.expertise ?? [])],
        status:
          p.member.status === 'active'
            ? 'active'
            : p.member.status === 'declined'
              ? 'declined'
              : 'invited',
        invitedAt: p.member.invitedAt.toISOString(),
      }));
    const all = reviewerRowsOf(members, entries);
    const matching = reviewerOrdered(
      all.filter((r) => reviewerPasses(r, query)),
      query.sort,
      query.dir ?? 'asc',
    );
    const offset = query.offset ?? 0;
    return {
      total: matching.length,
      all: all.length,
      offset,
      rows: matching.slice(offset, offset + (query.limit ?? DEFAULT_LIMIT)),
      canAssign: entries.some(
        (e) => !e.decided && e.stage !== 'upload' && e.canAssign,
      ),
    };
  }

  /** Peer Review > Manage > Reviews: one row per reviewer of every submitted paper, a page at a time. */
  async reviewRows(
    user: AuthUser,
    conferenceId: string,
    query: ReviewRowsQuery,
  ): Promise<ReviewRowsResponse> {
    const db = this.database.db;
    const access = await this.access.requireConference(user, conferenceId, db);
    if (!rules.isChair(access)) {
      throw AppException.forbidden(
        'Only a chair of this conference can see this list.',
      );
    }
    const [rows, info, assignments, pending, types] = await Promise.all([
      this.submissions.chairIndex(db, conferenceId),
      this.submissions.conferenceInfo(db, conferenceId),
      this.reviews.assignmentsOfConference(db, conferenceId),
      this.reviews.pendingOfConference(db, conferenceId),
      this.decisions.decisionTypes(user, conferenceId),
    ]);
    const acronym = info?.acronym ?? '';
    const deadline = info?.reviewDeadline
      ? info.reviewDeadline.toISOString().slice(0, 10)
      : '';
    const all = reviewRowsOf(
      rows
        .filter((r) => r.status !== 'draft' && r.status !== 'withdrawn')
        .map((row) => ({ row, label: paperId(acronym, row.paperNo) })),
      assignments,
      pending,
      types,
      deadline,
      Date.now(),
    );
    const matching = reviewRowsOrdered(
      all.filter((r) => reviewRowsPass(r, query)),
      query.dir,
    );
    const offset = query.offset ?? 0;
    return {
      total: matching.length,
      all: all.length,
      offset,
      rows: matching.slice(offset, offset + (query.limit ?? DEFAULT_LIMIT)),
      ...(query.facets
        ? { reviewers: [...new Set(all.map((r) => r.reviewer))].sort() }
        : {}),
      ...(query.from || query.to
        ? { sent: sentSummary(all, query.from, query.to) }
        : {}),
    };
  }

  /** The answer for one list: the ids of every match, then (unless only the ids are wanted) this page's papers in full. */
  private async respond(
    user: AuthUser,
    conferenceId: string,
    stats: Awaited<ReturnType<ReviewsRepository['paperStats']>>,
    o: {
      ids: string[];
      labelOf: Map<string, string>;
      all: number;
      offset: number;
      limit: number;
      idsOnly: boolean;
      extra: Partial<ChairPapersResponse>;
    },
  ): Promise<ChairPapersResponse> {
    if (o.idsOnly) {
      return {
        total: o.ids.length,
        all: o.all,
        offset: 0,
        papers: [],
        ids: o.ids,
        labels: o.ids.map((id) => o.labelOf.get(id) ?? ''),
      };
    }
    const pageIds = o.ids.slice(o.offset, o.offset + o.limit);
    const [full, rounds] = await Promise.all([
      this.papers.presentChairPapers(user, conferenceId, pageIds),
      this.rounds.stateOf(this.database.db, pageIds),
    ]);
    return {
      total: o.ids.length,
      all: o.all,
      offset: o.offset,
      papers: full.map((paper) => ({
        ...paper,
        reviewersAssigned: stats.get(paper.id)?.reviewersAssigned ?? 0,
        reviewsReceived: stats.get(paper.id)?.reviewsReceived ?? 0,
        averageScore: stats.get(paper.id)?.averageScore ?? null,
        reviewRound: rounds.get(paper.id)?.reviewRound ?? 1,
        reviewRoundVersion: rounds.get(paper.id)?.reviewRoundVersion ?? null,
        roundPending: rounds.get(paper.id)?.roundPending ?? false,
      })),
      ...o.extra,
    };
  }
}
