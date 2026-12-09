import { Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, ne, sql } from 'drizzle-orm';
import type { AuthUser } from '../../core/auth/auth-user.js';
import { DatabaseService } from '../../core/database/database.service.js';
import {
  conferences,
  decisionTypes,
  regionCountries,
  regions,
  submissionAuthors,
  submissions,
} from '../../core/database/schema/index.js';
import { AppException } from '../../core/errors/app.exception.js';
import * as rules from '../../core/rbac/access-rules.js';
import { AccessService } from '../../core/rbac/access.service.js';
import { buildAnalytics } from './analytics.calc.js';
import type { AnalyticsData, PaperInput } from './analytics.types.js';
import { makeRegionLookup } from './regions.js';
import { roundsProblem, type RoundDef } from './rounds.calc.js';

/** The numbers behind the chair's Analytics page. Read only: nothing here writes. */
@Injectable()
export class AnalyticsService {
  constructor(
    private readonly database: DatabaseService,
    private readonly access: AccessService,
  ) {}

  /** Saves the chair's rounds (the whole list; empty removes them) into conferences.settings.analyticsRounds. */
  async saveRounds(
    user: AuthUser,
    conferenceId: string,
    rounds: RoundDef[],
  ): Promise<RoundDef[]> {
    const db = this.database.db;
    const access = await this.access.requireConference(user, conferenceId, db);
    if (!rules.isChair(access)) {
      throw AppException.forbidden(
        'Only a chair of this conference can change its rounds.',
      );
    }
    const clean = rounds.map((r) => ({
      name: r.name.trim(),
      start: r.start,
      end: r.end,
    }));
    if (clean.some((r) => !r.name)) {
      throw AppException.validation('Every round needs a name.');
    }
    const problem = roundsProblem(clean);
    if (problem) throw AppException.validation(problem);
    clean.sort((a, b) => a.start.localeCompare(b.start));
    await db
      .update(conferences)
      .set({
        settings: clean.length
          ? sql`jsonb_set(coalesce(${conferences.settings}, '{}'::jsonb), '{analyticsRounds}', ${JSON.stringify(clean)}::jsonb)`
          : sql`coalesce(${conferences.settings}, '{}'::jsonb) - 'analyticsRounds'`,
      })
      .where(eq(conferences.id, conferenceId));
    return clean;
  }

  async get(user: AuthUser, conferenceId: string): Promise<AnalyticsData> {
    const db = this.database.db;
    const access = await this.access.requireConference(user, conferenceId, db);
    if (!rules.isChair(access)) {
      throw AppException.forbidden(
        'Only a chair of this conference can see its analytics.',
      );
    }
    const [conference, types, regionRows, rows] = await Promise.all([
      db
        .select({
          country: conferences.country,
          settings: conferences.settings,
        })
        .from(conferences)
        .where(eq(conferences.id, conferenceId))
        .then((r) => r[0]),
      db
        .select({
          id: decisionTypes.id,
          label: decisionTypes.label,
          outcome: decisionTypes.outcome,
          position: decisionTypes.position,
        })
        .from(decisionTypes)
        .where(eq(decisionTypes.conferenceId, conferenceId)),
      // The owner's region list (master data): which region each country is in.
      db
        .select({ country: regionCountries.country, region: regions.name })
        .from(regionCountries)
        .innerJoin(regions, eq(regions.id, regionCountries.regionId)),
      // Papers that were really submitted: a draft was never sent, a withdrawn paper is out of the conference.
      db
        .select({
          id: submissions.id,
          outcome: submissions.outcome,
          decisionTypeId: submissions.decisionTypeId,
          keywords: submissions.keywords,
          submittedAt: submissions.submittedAt,
        })
        .from(submissions)
        .where(
          and(
            eq(submissions.conferenceId, conferenceId),
            ne(submissions.status, 'draft'),
            ne(submissions.status, 'withdrawn'),
          ),
        )
        .orderBy(asc(submissions.paperNo)),
    ]);
    const authors = rows.length
      ? await db
          .select({
            submissionId: submissionAuthors.submissionId,
            name: submissionAuthors.name,
            email: submissionAuthors.email,
            affiliation: submissionAuthors.affiliation,
            country: submissionAuthors.country,
            corresponding: submissionAuthors.isCorresponding,
          })
          .from(submissionAuthors)
          .where(
            inArray(
              submissionAuthors.submissionId,
              rows.map((r) => r.id),
            ),
          )
          .orderBy(asc(submissionAuthors.position))
      : [];
    const byPaper = new Map<string, PaperInput['authors']>();
    for (const a of authors) {
      const list = byPaper.get(a.submissionId) ?? [];
      list.push({
        name: a.name,
        email: a.email ?? '',
        affiliation: a.affiliation ?? '',
        country: a.country ?? '',
        corresponding: a.corresponding,
      });
      byPaper.set(a.submissionId, list);
    }
    const papers: PaperInput[] = rows.map((r) => ({
      id: r.id,
      outcome: r.outcome,
      decisionTypeId: r.decisionTypeId,
      keywords: r.keywords,
      submittedAt: r.submittedAt,
      authors: byPaper.get(r.id) ?? [],
    }));
    return buildAnalytics(
      papers,
      types,
      conference?.country ?? '',
      makeRegionLookup(regionRows),
      roundsOf(conference?.settings),
    );
  }
}

/** The chair's rounds saved in the conference settings (anything that is not a valid round is ignored). */
export function roundsOf(settings: unknown): RoundDef[] {
  const raw = (settings as { analyticsRounds?: unknown } | null | undefined)
    ?.analyticsRounds;
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((r: Partial<RoundDef>) =>
    typeof r?.name === 'string' &&
    typeof r.start === 'string' &&
    typeof r.end === 'string'
      ? [{ name: r.name, start: r.start, end: r.end }]
      : [],
  );
}
