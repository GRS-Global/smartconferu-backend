import { Injectable } from '@nestjs/common';
import {
  and,
  asc,
  eq,
  getTableColumns,
  ilike,
  inArray,
  isNull,
  or,
  sql,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { DatabaseService } from '../../core/database/database.service.js';
import type { Executor } from '../../core/database/database.types.js';
import {
  conferences,
  institutions,
  profiles,
  researchAreas,
  societies,
} from '../../core/database/schema/index.js';

export type SocietyRow = typeof societies.$inferSelect;
export type InstitutionRow = typeof institutions.$inferSelect;
export type ResearchAreaRow = typeof researchAreas.$inferSelect;

const escapeLike = (s: string) => s.replace(/[%_\\]/g, '\\$&');

/** Queries for the master-data lists (societies, institutions, research areas). */
@Injectable()
export class MasterDataRepository {
  constructor(private readonly database: DatabaseService) {}

  /** Keys already used that start with `base` (to pick a free one). */
  async keysStartingWith(
    kind: 'society' | 'institution',
    base: string,
    tx: Executor,
  ): Promise<string[]> {
    const table = kind === 'society' ? societies : institutions;
    const rows = await tx
      .select({ key: table.key })
      .from(table)
      .where(sql`${table.key} like ${escapeLike(base) + '%'}`);
    return rows.map((r) => r.key);
  }

  // Societies ----------------------------------------------------------------------------------

  listSocieties(activeOnly: boolean): Promise<SocietyRow[]> {
    return this.database.db
      .select()
      .from(societies)
      .where(activeOnly ? eq(societies.status, 'active') : undefined)
      .orderBy(asc(sql`lower(${societies.acronym})`));
  }

  /** The Super Admin's list: one page, searched, filtered by status and sorted in the database. */
  async pageSocieties(q: {
    search?: string;
    status: 'all' | 'active' | 'inactive';
    sort: 'society' | 'website' | 'status';
    dir: 'asc' | 'desc';
    limit: number;
    offset: number;
  }): Promise<{
    rows: SocietyRow[];
    total: number;
    counts: { all: number; active: number; inactive: number };
  }> {
    const db = this.database.db;
    const like = q.search ? `%${escapeLike(q.search)}%` : undefined;
    const where = and(
      q.status === 'all' ? undefined : eq(societies.status, q.status),
      like
        ? or(ilike(societies.name, like), ilike(societies.acronym, like))
        : undefined,
    );
    const key = {
      society: sql`lower(${societies.acronym})`,
      website: sql`lower(coalesce(${societies.url}, ''))`,
      status: sql`${societies.status}::text`,
    }[q.sort];
    const rows = await db
      .select()
      .from(societies)
      .where(where)
      .orderBy(
        sql`${key} ${sql.raw(q.dir)}`,
        asc(sql`lower(${societies.acronym})`),
        asc(societies.id),
      )
      .limit(q.limit)
      .offset(q.offset);
    const [{ n: total }] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(societies)
      .where(where);
    const byStatus = await db
      .select({ status: societies.status, n: sql<number>`count(*)::int` })
      .from(societies)
      .groupBy(societies.status);
    const count = (s: string) => byStatus.find((r) => r.status === s)?.n ?? 0;
    return {
      rows,
      total,
      counts: {
        all: count('active') + count('inactive'),
        active: count('active'),
        inactive: count('inactive'),
      },
    };
  }

  async findSociety(id: string, tx: Executor): Promise<SocietyRow | undefined> {
    const [row] = await tx.select().from(societies).where(eq(societies.id, id));
    return row;
  }

  async insertSociety(
    values: typeof societies.$inferInsert,
    tx: Executor,
  ): Promise<SocietyRow> {
    const [row] = await tx.insert(societies).values(values).returning();
    return row;
  }

  async updateSociety(
    id: string,
    values: Partial<typeof societies.$inferInsert>,
    tx: Executor,
  ): Promise<SocietyRow> {
    const [row] = await tx
      .update(societies)
      .set(values)
      .where(eq(societies.id, id))
      .returning();
    return row;
  }

  // Institutions -------------------------------------------------------------------------------

  listInstitutions(
    activeOnly: boolean,
    search: string | undefined,
    page: { limit: number; offset: number } = { limit: 500, offset: 0 },
  ): Promise<InstitutionRow[]> {
    const like = search ? `%${escapeLike(search)}%` : undefined;
    return this.database.db
      .select()
      .from(institutions)
      .where(
        and(
          activeOnly ? eq(institutions.status, 'active') : undefined,
          like
            ? or(
                ilike(institutions.name, like),
                sql`exists (select 1 from unnest(${institutions.aliases}) a where a ilike ${like})`,
              )
            : undefined,
        ),
      )
      .orderBy(asc(sql`lower(${institutions.name})`), asc(institutions.id))
      .limit(page.limit)
      .offset(page.offset);
  }

  /** The Super Admin's list: one page, searched, filtered by status and sorted in the database, each row with the profiles that name it. */
  async pageInstitutions(q: {
    search?: string;
    status: 'all' | 'active' | 'retired';
    sort:
      | 'institution'
      | 'aliases'
      | 'country'
      | 'departments'
      | 'people'
      | 'status';
    dir: 'asc' | 'desc';
    limit: number;
    offset: number;
  }): Promise<{
    rows: Array<{ row: InstitutionRow; people: number }>;
    total: number;
    counts: { all: number; active: number; retired: number };
  }> {
    const db = this.database.db;
    const like = q.search ? `%${escapeLike(q.search)}%` : undefined;
    const where = and(
      q.status === 'all' ? undefined : eq(institutions.status, q.status),
      like
        ? or(
            ilike(institutions.name, like),
            ilike(sql`coalesce(${institutions.country}, '')`, like),
            ilike(sql`coalesce(${institutions.city}, '')`, like),
            sql`exists (select 1 from unnest(${institutions.aliases}) a where a ilike ${like})`,
          )
        : undefined,
    );
    const ppl = db
      .select({
        n: sql<string>`lower(${profiles.affiliation})`.as('n'),
        c: sql<number>`count(*)::int`.as('c'),
      })
      .from(profiles)
      .where(sql`${profiles.affiliation} is not null`)
      .groupBy(sql`lower(${profiles.affiliation})`)
      .as('ppl');
    const people = sql<number>`coalesce(${ppl.c}, 0)`;
    const key = {
      institution: sql`lower(${institutions.name})`,
      aliases: sql`cardinality(${institutions.aliases})`,
      country: sql`lower(coalesce(${institutions.country}, ''))`,
      departments: sql`cardinality(${institutions.departments})`,
      // A retired institution has no head count (it sorts last either way).
      people: sql`case when ${institutions.status} = 'retired' then null else ${people} end`,
      status: sql`${institutions.status}::text`,
    }[q.sort];
    const found = await db
      .select({ ...getTableColumns(institutions), people })
      .from(institutions)
      .leftJoin(ppl, sql`${ppl.n} = lower(${institutions.name})`)
      .where(where)
      .orderBy(
        sql`${key} ${sql.raw(q.dir)} nulls last`,
        asc(sql`lower(${institutions.name})`),
        asc(institutions.id),
      )
      .limit(q.limit)
      .offset(q.offset);
    const [{ n: total }] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(institutions)
      .where(where);
    const byStatus = await db
      .select({ status: institutions.status, n: sql<number>`count(*)::int` })
      .from(institutions)
      .groupBy(institutions.status);
    const count = (s: string) => byStatus.find((r) => r.status === s)?.n ?? 0;
    return {
      rows: found.map(({ people: p, ...row }) => ({
        row: row as InstitutionRow,
        people: p,
      })),
      total,
      counts: {
        all: byStatus.reduce((a, r) => a + r.n, 0),
        active: count('active'),
        retired: count('retired'),
      },
    };
  }

  /** Institutions by id (the ones a page's merged rows point at). */
  institutionsByIds(ids: string[]): Promise<InstitutionRow[]> {
    if (ids.length === 0) return Promise.resolve([]);
    return this.database.db
      .select()
      .from(institutions)
      .where(inArray(institutions.id, ids));
  }

  async findInstitution(
    id: string,
    tx: Executor,
  ): Promise<InstitutionRow | undefined> {
    const [row] = await tx
      .select()
      .from(institutions)
      .where(eq(institutions.id, id))
      .for('update');
    return row;
  }

  async insertInstitution(
    values: typeof institutions.$inferInsert,
    tx: Executor,
  ): Promise<InstitutionRow> {
    const [row] = await tx.insert(institutions).values(values).returning();
    return row;
  }

  async updateInstitution(
    id: string,
    values: Partial<typeof institutions.$inferInsert>,
    tx: Executor,
  ): Promise<InstitutionRow> {
    const [row] = await tx
      .update(institutions)
      .set(values)
      .where(eq(institutions.id, id))
      .returning();
    return row;
  }

  /** Profiles per affiliation name (lower-cased), for the admin list's People column. */
  async peopleByAffiliation(): Promise<Map<string, number>> {
    const rows = await this.database.db
      .select({
        name: sql<string>`lower(${profiles.affiliation})`,
        n: sql<number>`count(*)::int`,
      })
      .from(profiles)
      .where(sql`${profiles.affiliation} is not null`)
      .groupBy(sql`lower(${profiles.affiliation})`);
    return new Map(rows.map((r) => [r.name, r.n]));
  }

  // Research areas -----------------------------------------------------------------------------

  listResearchAreas(activeOnly: boolean): Promise<ResearchAreaRow[]> {
    return this.database.db
      .select()
      .from(researchAreas)
      .where(activeOnly ? eq(researchAreas.status, 'active') : undefined)
      .orderBy(asc(researchAreas.sortOrder), asc(researchAreas.name));
  }

  /** Every primary area with how many secondary areas sit under it (no secondary rows). */
  async listPrimaryAreas(): Promise<
    (ResearchAreaRow & { activeSubs: number; totalSubs: number })[]
  > {
    const child = alias(researchAreas, 'child');
    const rows = await this.database.db
      .select({
        area: researchAreas,
        activeSubs: sql<number>`count(${child.id}) filter (where ${child.status} = 'active')::int`,
        totalSubs: sql<number>`count(${child.id})::int`,
      })
      .from(researchAreas)
      .leftJoin(child, eq(child.parentId, researchAreas.id))
      .where(isNull(researchAreas.parentId))
      .groupBy(researchAreas.id)
      .orderBy(asc(researchAreas.sortOrder), asc(researchAreas.name));
    return rows.map((r) => ({
      ...r.area,
      activeSubs: r.activeSubs,
      totalSubs: r.totalSubs,
    }));
  }

  /** One page of the secondary areas under a primary area, matching an optional search. */
  async pageSubareas(
    parentId: string,
    q: { search?: string; limit: number; offset: number },
  ): Promise<{ rows: ResearchAreaRow[]; total: number }> {
    const where = and(
      eq(researchAreas.parentId, parentId),
      q.search
        ? ilike(researchAreas.name, `%${escapeLike(q.search)}%`)
        : undefined,
    );
    const [rows, [count]] = await Promise.all([
      this.database.db
        .select()
        .from(researchAreas)
        .where(where)
        .orderBy(asc(researchAreas.sortOrder), asc(researchAreas.name))
        .limit(q.limit)
        .offset(q.offset),
      this.database.db
        .select({ n: sql<number>`count(*)::int` })
        .from(researchAreas)
        .where(where),
    ]);
    return { rows, total: count?.n ?? 0 };
  }

  async findPrimaryArea(id: string): Promise<ResearchAreaRow | undefined> {
    const [row] = await this.database.db
      .select()
      .from(researchAreas)
      .where(and(eq(researchAreas.id, id), isNull(researchAreas.parentId)));
    return row;
  }

  async findResearchArea(
    id: string,
    tx: Executor,
  ): Promise<ResearchAreaRow | undefined> {
    const [row] = await tx
      .select()
      .from(researchAreas)
      .where(eq(researchAreas.id, id))
      .for('update');
    return row;
  }

  /** The next sort position among the siblings (primary areas, or the secondaries of one). */
  async nextSortOrder(parentId: string | null, tx: Executor): Promise<number> {
    const [row] = await tx
      .select({
        n: sql<number>`coalesce(max(${researchAreas.sortOrder}) + 1, 0)::int`,
      })
      .from(researchAreas)
      .where(
        parentId
          ? eq(researchAreas.parentId, parentId)
          : isNull(researchAreas.parentId),
      );
    return row?.n ?? 0;
  }

  async insertResearchArea(
    values: typeof researchAreas.$inferInsert,
    tx: Executor,
  ): Promise<ResearchAreaRow> {
    const [row] = await tx.insert(researchAreas).values(values).returning();
    return row;
  }

  async updateResearchArea(
    id: string,
    values: Partial<typeof researchAreas.$inferInsert>,
    tx: Executor,
  ): Promise<ResearchAreaRow> {
    const [row] = await tx
      .update(researchAreas)
      .set(values)
      .where(eq(researchAreas.id, id))
      .returning();
    return row;
  }

  /** Conferences per primary area and per "primary › secondary" pair. */
  async conferenceAreaCounts(): Promise<{
    primary: Map<string, number>;
    pair: Map<string, number>;
  }> {
    const rows = await this.database.db
      .select({
        primary: conferences.primaryArea,
        secondary: conferences.secondaryArea,
        n: sql<number>`count(*)::int`,
      })
      .from(conferences)
      .where(sql`${conferences.primaryArea} is not null`)
      .groupBy(conferences.primaryArea, conferences.secondaryArea);
    const primary = new Map<string, number>();
    const pair = new Map<string, number>();
    for (const r of rows) {
      const p = r.primary ?? '';
      primary.set(p, (primary.get(p) ?? 0) + r.n);
      if (r.secondary) {
        pair.set(`${p}\u0000${r.secondary}`, r.n);
      }
    }
    return { primary, pair };
  }

  /** Renames an area on the conferences that use it (they store the names as text). */
  async renameOnConferences(
    level: 'primary' | 'secondary',
    primaryName: string,
    from: string,
    to: string,
    tx: Executor,
  ): Promise<number> {
    const rows =
      level === 'primary'
        ? await tx
            .update(conferences)
            .set({ primaryArea: to })
            .where(eq(conferences.primaryArea, from))
            .returning({ id: conferences.id })
        : await tx
            .update(conferences)
            .set({ secondaryArea: to })
            .where(
              and(
                eq(conferences.primaryArea, primaryName),
                eq(conferences.secondaryArea, from),
              ),
            )
            .returning({ id: conferences.id });
    return rows.length;
  }
}
