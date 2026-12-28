import { Injectable } from '@nestjs/common';
import { and, asc, eq, gte, inArray, isNotNull, ne, sql } from 'drizzle-orm';
import { authoredBy, isOnBehalf } from '../../core/rbac/authorship.js';
import { paperPolicyOf } from '../../core/policy/conference-policy.js';
import type { PaperPolicy } from '../../core/rbac/access-rules.js';
import type { Executor, Tx } from '../../core/database/database.types.js';
import {
  type AuthorPlace,
  cfps,
  conferenceParticipants,
  participationForms,
  conferences,
  decisionEvents,
  decisionTypes,
  emailLog,
  profileDetails,
  profiles,
  reviewAssignments,
  submissionAuthors,
  submissionFiles,
  submissionRegistrations,
  submissions,
  users,
} from '../../core/database/schema/index.js';

export type SubmissionRow = typeof submissions.$inferSelect;
export type AuthorRow = typeof submissionAuthors.$inferSelect;
export type FileRow = typeof submissionFiles.$inferSelect;
export type RegistrationRow = typeof submissionRegistrations.$inferSelect;
export type ParticipantRow = typeof conferenceParticipants.$inferSelect;
export type RegistrationValues = Pick<
  RegistrationRow,
  'attendance' | 'presenterEmail' | 'note'
>;
/** The current receipt file of a participant (all null: none). */
export type ReceiptValues = Pick<
  ParticipantRow,
  'receiptPath' | 'receiptName' | 'receiptSize' | 'receiptUploadedAt'
>;

export interface ConferenceInfo {
  id: string;
  slug: string;
  acronym: string;
  title: string;
  contactEmail: string | null;
  submissionDeadline: Date | null;
  registrationUrl: string | null;
  registrationDeadline: string | null;
  currency: string | null;
  reviewMode: (typeof conferences.$inferSelect)['reviewMode'];
  reviewDeadline: Date | null;
  cfpStatus: (typeof cfps.$inferSelect)['status'];
}

export interface NewAuthor {
  name: string;
  /** Null while it is still to come. */
  email: string | null;
  affiliation: string | null;
  department: string | null;
  city: string | null;
  country: string | null;
  /** Further affiliations, when the author belongs to several institutions. */
  otherAffiliations: AuthorPlace[];
  corresponding: boolean;
}

/**
 * What a paper needs to be shown: the row, its authors, its files, its attendance (if recorded),
 * its authors' registrations and participation forms, and the conference's currency.
 */
export interface PaperBundle {
  submission: SubmissionRow;
  authors: AuthorRow[];
  /** Accounts of its authors that were deleted (their names show "(Deleted user)"). */
  deletedAuthorIds: string[];
  files: FileRow[];
  registration: RegistrationRow | null;
  /** The authors' own registrations and payments. */
  participants: ParticipantRow[];
  /** Their participation forms, in short. */
  forms: FormSummaryRow[];
  currency: string | null;
  /** What the conference's settings allow on this paper. */
  policy: PaperPolicy;
}

/** One version's screening record cut down to what the stage logic reads (see `chairIndex`). */
export interface ChairIndexVersion {
  decision: string | null;
  passed: boolean;
  correction: boolean;
  kind: string | null;
  report: boolean;
  ithenticate: boolean;
  /** What the chair recorded on the version's check (absent: not recorded; the Initial Check list reads them). */
  editable?: boolean;
  english?: boolean;
  scope?: boolean;
  column?: string;
  pages?: string | number;
  emailedAt?: string;
  correctionEmailedAt?: string;
  deadline?: string;
  /** The plagiarism step: the iThenticate figures, how many report files, and the outcome's email / deadline. */
  similarity?: number;
  ai?: number;
  reportFiles?: number;
  outcomeEmailedAt?: string;
  outcomeDeadline?: string;
}
export type ChairIndexScreening = Record<string, ChairIndexVersion>;

/** A paper as the chair's paged lists see it: just what they filter, sort and count by. */
export interface ChairIndexRow {
  id: string;
  paperNo: number;
  title: string;
  keywords: string[];
  track: string | null;
  presentationType: string | null;
  status: SubmissionRow['status'];
  outcome: SubmissionRow['outcome'];
  decisionTypeId: string | null;
  notifiedOutcome: SubmissionRow['outcome'] | null;
  roundPending: boolean;
  submittedAt: Date;
  updatedAt: Date;
  screening: ChairIndexScreening;
  authors: Array<{
    name: string;
    email: string | null;
    corresponding: boolean;
  }>;
  /** Paper versions uploaded (files that are not supplementary). */
  versions: number;
  /** Those paper files, oldest version first, with what the automatic check found (for the Initial Check list). */
  paperFiles: Array<{
    uploadedAt: Date;
    auto: {
      status?: string;
      pages?: number;
      editable?: boolean;
      english?: boolean;
      column?: string;
    } | null;
  }>;
  attendance: 'physical' | 'virtual' | null;
  presenterEmail: string | null;
  /** Authors' records marked Paid / Waived. */
  paid: number;
  waived: number;
}

export interface FormSummaryRow {
  participantId: string;
  mode: 'physical' | 'virtual';
  conferenceDate: string;
  createdAt: Date;
  updatedAt: Date;
}

const lowerEmail = (email: string) => email.trim().toLowerCase();

@Injectable()
export class SubmissionsRepository {
  async conferenceInfo(
    executor: Executor,
    conferenceId: string,
  ): Promise<ConferenceInfo | undefined> {
    const [row] = await executor
      .select({
        id: conferences.id,
        slug: conferences.slug,
        acronym: conferences.acronym,
        title: conferences.title,
        contactEmail: conferences.contactEmail,
        submissionDeadline: conferences.submissionDeadline,
        registrationUrl: conferences.registrationUrl,
        registrationDeadline: conferences.registrationDeadline,
        currency: conferences.currency,
        reviewMode: conferences.reviewMode,
        reviewDeadline: conferences.reviewDeadline,
        cfpStatus: sql<
          ConferenceInfo['cfpStatus']
        >`coalesce(${cfps.status}, 'draft')`,
      })
      .from(conferences)
      .leftJoin(cfps, eq(cfps.conferenceId, conferences.id))
      .where(eq(conferences.id, conferenceId));
    return row;
  }

  /** The next paper number of the conference (locks the counter until the transaction ends). */
  async registration(
    executor: Executor,
    submissionId: string,
  ): Promise<RegistrationRow | undefined> {
    const [row] = await executor
      .select()
      .from(submissionRegistrations)
      .where(eq(submissionRegistrations.submissionId, submissionId));
    return row;
  }

  async saveRegistration(
    tx: Tx,
    submissionId: string,
    values: RegistrationValues,
    updatedBy: string,
  ): Promise<void> {
    const row = { ...values, updatedBy, updatedAt: new Date() };
    await tx
      .insert(submissionRegistrations)
      .values({ submissionId, ...row })
      .onConflictDoUpdate({
        target: submissionRegistrations.submissionId,
        set: row,
      });
  }

  async participant(
    executor: Executor,
    participantId: string,
  ): Promise<ParticipantRow | undefined> {
    const [row] = await executor
      .select()
      .from(conferenceParticipants)
      .where(eq(conferenceParticipants.id, participantId));
    return row;
  }

  /** Papers sent to the conference (a withdrawn paper or a draft does not count); of one submitter when `submitterId` is given. */
  async countSent(
    executor: Executor,
    conferenceId: string,
    submitterId?: string,
  ): Promise<number> {
    const [row] = await executor
      .select({ n: sql<number>`count(*)::int` })
      .from(submissions)
      .where(
        and(
          eq(submissions.conferenceId, conferenceId),
          eq(submissions.status, 'submitted'),
          submitterId ? eq(submissions.submitterId, submitterId) : undefined,
        ),
      );
    return row?.n ?? 0;
  }

  async nextPaperNo(tx: Tx, conferenceId: string): Promise<number> {
    const [row] = await tx
      .update(conferences)
      .set({ nextPaperNo: sql`${conferences.nextPaperNo} + 1` })
      .where(eq(conferences.id, conferenceId))
      .returning({ paperNo: sql<number>`${conferences.nextPaperNo} - 1` });
    return row.paperNo;
  }

  async insert(
    tx: Tx,
    values: typeof submissions.$inferInsert,
  ): Promise<SubmissionRow> {
    const [row] = await tx.insert(submissions).values(values).returning();
    return row;
  }

  async findForUpdate(
    tx: Tx,
    submissionId: string,
  ): Promise<SubmissionRow | undefined> {
    const [row] = await tx
      .select()
      .from(submissions)
      .where(eq(submissions.id, submissionId))
      .for('update');
    return row;
  }

  /** The papers among `ids` that belong to the conference (drafts are not papers yet). */
  async idsInConference(
    tx: Tx,
    conferenceId: string,
    ids: readonly string[],
  ): Promise<string[]> {
    if (ids.length === 0) return [];
    const rows = await tx
      .select({ id: submissions.id })
      .from(submissions)
      .where(
        and(
          eq(submissions.conferenceId, conferenceId),
          inArray(submissions.id, [...ids]),
        ),
      );
    return rows.map((r) => r.id);
  }

  async setTrack(tx: Tx, ids: readonly string[], track: string): Promise<void> {
    await tx
      .update(submissions)
      .set({
        details: sql`${submissions.details} || ${JSON.stringify({ track })}::jsonb`,
      })
      .where(inArray(submissions.id, [...ids]));
  }

  async deleteMany(tx: Tx, ids: readonly string[]): Promise<void> {
    await tx.delete(submissions).where(inArray(submissions.id, [...ids]));
  }

  async update(
    tx: Tx,
    submissionId: string,
    values: Partial<typeof submissions.$inferInsert>,
  ): Promise<SubmissionRow> {
    const [row] = await tx
      .update(submissions)
      .set(values)
      .where(eq(submissions.id, submissionId))
      .returning();
    return row;
  }

  /** Account ids for these emails (active accounts), keyed by lower-case email. */
  async accountsByEmail(
    executor: Executor,
    emails: readonly string[],
  ): Promise<Map<string, string>> {
    const addresses = [...new Set(emails.map(lowerEmail))];
    if (addresses.length === 0) {
      return new Map();
    }
    const rows = await executor
      .select({ id: users.id, email: sql<string>`lower(${users.email})` })
      .from(users)
      .where(inArray(sql`lower(${users.email})`, addresses));
    return new Map(rows.map((r) => [r.email, r.id]));
  }

  /** The name and the profile bits an author lookup may show, for an active, verified account with this address; undefined otherwise. */
  async profileByEmail(
    executor: Executor,
    email: string,
  ): Promise<
    | {
        name: string;
        affiliation: string | null;
        country: string | null;
        data: Record<string, unknown>;
      }
    | undefined
  > {
    const [row] = await executor
      .select({
        first: profiles.firstName,
        last: profiles.lastName,
        affiliation: profiles.affiliation,
        country: profiles.country,
        data: profileDetails.data,
      })
      .from(users)
      .innerJoin(profiles, eq(profiles.id, users.id))
      .leftJoin(profileDetails, eq(profileDetails.userId, users.id))
      .where(
        and(
          eq(sql`lower(${users.email})`, lowerEmail(email)),
          eq(users.status, 'active'),
          isNotNull(users.emailVerifiedAt),
        ),
      )
      .limit(1);
    if (!row) return undefined;
    return {
      name: [row.first, row.last].filter(Boolean).join(' '),
      affiliation: row.affiliation,
      country: row.country,
      data: (row.data ?? {}) as Record<string, unknown>,
    };
  }

  async authors(
    executor: Executor,
    submissionId: string,
  ): Promise<AuthorRow[]> {
    return executor
      .select()
      .from(submissionAuthors)
      .where(eq(submissionAuthors.submissionId, submissionId))
      .orderBy(asc(submissionAuthors.position));
  }

  /**
   * Replaces the author list. An author is matched to their current row by email, or (while their
   * email is still to come) by name; matched rows are updated in place and keep their account link.
   * Removed authors are deleted. New authors, and authors whose email is given for the first time,
   * are linked to an account with that email and returned: they are the ones to tell. An author
   * with no email yet is never returned (there is nobody to tell).
   */
  /** How many "you were added as a co-author" emails this person's papers have sent since then. */
  async coAuthorEmailsSentBy(
    tx: Executor,
    userId: string,
    since: Date,
  ): Promise<number> {
    const [row] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(emailLog)
      .where(
        and(
          eq(emailLog.sentBy, userId),
          eq(emailLog.templateKey, 'coAuthorAdded'),
          gte(emailLog.createdAt, since),
        ),
      );
    return row?.n ?? 0;
  }

  async replaceAuthors(
    tx: Tx,
    submissionId: string,
    authors: readonly NewAuthor[],
  ): Promise<AuthorRow[]> {
    const current = await this.authors(tx, submissionId);
    const free = new Set(current);
    const byEmail = new Map(
      current.filter((a) => a.email).map((a) => [lowerEmail(a.email!), a]),
    );
    const lowerName = (name: string) => name.trim().toLowerCase();
    // First the email matches, then authors still without an email by name, so an email that
    // moves to another name never takes over someone else's row.
    const matched = authors.map((author) => {
      const row = author.email
        ? byEmail.get(lowerEmail(author.email))
        : undefined;
      if (row) {
        free.delete(row);
      }
      return row;
    });
    authors.forEach((author, i) => {
      if (matched[i]) {
        return;
      }
      const row = [...free].find(
        (a) => !a.email && lowerName(a.name) === lowerName(author.name),
      );
      if (row) {
        free.delete(row);
        matched[i] = row;
      }
    });
    if (free.size > 0) {
      await tx.delete(submissionAuthors).where(
        inArray(
          submissionAuthors.id,
          [...free].map((a) => a.id),
        ),
      );
    }
    // An account to link: for every author whose email is new on this paper.
    const isNewEmail = (author: NewAuthor, i: number) =>
      author.email !== null && !matched[i]?.email;
    const accounts = await this.accountsByEmail(
      tx,
      authors.filter(isNewEmail).map((a) => a.email!),
    );
    const added: AuthorRow[] = [];
    for (const [position, author] of authors.entries()) {
      const fields = {
        position,
        name: author.name,
        email: author.email,
        affiliation: author.affiliation,
        department: author.department,
        city: author.city,
        country: author.country,
        otherAffiliations: author.otherAffiliations,
        isCorresponding: author.corresponding,
      };
      const userId =
        author.email !== null
          ? (accounts.get(lowerEmail(author.email)) ?? null)
          : null;
      const existing = matched[position];
      if (existing) {
        const emailNow = isNewEmail(author, position);
        const [row] = await tx
          .update(submissionAuthors)
          .set(emailNow ? { ...fields, userId } : fields)
          .where(eq(submissionAuthors.id, existing.id))
          .returning();
        if (emailNow) {
          added.push(row);
        }
      } else {
        const [row] = await tx
          .insert(submissionAuthors)
          .values({ submissionId, ...fields, userId })
          .returning();
        if (author.email !== null) {
          added.push(row);
        }
      }
    }
    return added;
  }

  async files(
    executor: Executor,
    submissionIds: readonly string[],
  ): Promise<FileRow[]> {
    if (submissionIds.length === 0) {
      return [];
    }
    return executor
      .select()
      .from(submissionFiles)
      .where(inArray(submissionFiles.submissionId, [...submissionIds]))
      .orderBy(asc(submissionFiles.uploadedAt));
  }

  /** Papers with their authors and files, in paper-number order. */
  async bundles(
    executor: Executor,
    where: ReturnType<typeof and>,
  ): Promise<PaperBundle[]> {
    const rows = await executor
      .select()
      .from(submissions)
      .where(where)
      .orderBy(asc(submissions.conferenceId), asc(submissions.paperNo));
    const ids = rows.map((r) => r.id);
    const conferenceIds = [...new Set(rows.map((r) => r.conferenceId))];
    const [authors, files, registrations, participants, currencies, forms] =
      await Promise.all([
        ids.length === 0
          ? []
          : executor
              .select()
              .from(submissionAuthors)
              .where(inArray(submissionAuthors.submissionId, ids))
              .orderBy(asc(submissionAuthors.position)),
        this.files(executor, ids),
        ids.length === 0
          ? []
          : executor
              .select()
              .from(submissionRegistrations)
              .where(inArray(submissionRegistrations.submissionId, ids)),
        ids.length === 0
          ? []
          : executor
              .select()
              .from(conferenceParticipants)
              .where(inArray(conferenceParticipants.submissionId, ids))
              .orderBy(
                asc(conferenceParticipants.createdAt),
                asc(conferenceParticipants.id),
              ),
        conferenceIds.length === 0
          ? []
          : executor
              .select({
                id: conferences.id,
                currency: conferences.currency,
                settings: conferences.settings,
                submissionDeadline: conferences.submissionDeadline,
              })
              .from(conferences)
              .where(inArray(conferences.id, conferenceIds)),
        ids.length === 0
          ? []
          : executor
              .select({
                participantId: participationForms.participantId,
                submissionId: conferenceParticipants.submissionId,
                mode: participationForms.mode,
                conferenceDate: participationForms.conferenceDate,
                createdAt: participationForms.createdAt,
                updatedAt: participationForms.updatedAt,
              })
              .from(participationForms)
              .innerJoin(
                conferenceParticipants,
                eq(conferenceParticipants.id, participationForms.participantId),
              )
              .where(inArray(conferenceParticipants.submissionId, ids)),
      ]);
    const linked = [
      ...new Set(authors.map((a) => a.userId).filter((u): u is string => !!u)),
    ];
    const deleted = new Set(
      linked.length === 0
        ? []
        : (
            await executor
              .select({ id: users.id })
              .from(users)
              .where(
                and(inArray(users.id, linked), eq(users.status, 'deleted')),
              )
          ).map((u) => u.id),
    );
    return rows.map((submission) => ({
      submission,
      authors: authors.filter((a) => a.submissionId === submission.id),
      deletedAuthorIds: authors
        .filter(
          (a) =>
            a.submissionId === submission.id &&
            a.userId &&
            deleted.has(a.userId),
        )
        .map((a) => a.userId!),
      files: files.filter((f) => f.submissionId === submission.id),
      registration:
        registrations.find((r) => r.submissionId === submission.id) ?? null,
      participants: participants.filter(
        (p) => p.submissionId === submission.id,
      ),
      forms: forms.filter((f) => f.submissionId === submission.id),
      currency:
        currencies.find((c) => c.id === submission.conferenceId)?.currency ??
        null,
      policy: paperPolicyOf(
        currencies.find((c) => c.id === submission.conferenceId)?.settings,
        currencies.find((c) => c.id === submission.conferenceId)
          ?.submissionDeadline ?? null,
      ),
    }));
  }

  async bundle(
    executor: Executor,
    submissionId: string,
  ): Promise<PaperBundle | undefined> {
    const [bundle] = await this.bundles(
      executor,
      eq(submissions.id, submissionId),
    );
    return bundle;
  }

  /**
   * What the chair's paged lists filter, sort and count by, for every paper of a conference, without the heavy parts (files, forms,
   * payments in full, whole screening reports): one row per paper, read by a few small queries. A page of papers is then shown in full
   * with `bundles`. `screening` is cut down to what the stage logic reads.
   */
  async chairIndex(
    executor: Executor,
    conferenceId: string,
  ): Promise<ChairIndexRow[]> {
    const inConference = eq(submissions.conferenceId, conferenceId);
    const [rows, authors, files, registrations, payments] = await Promise.all([
      executor
        .select({
          id: submissions.id,
          paperNo: submissions.paperNo,
          title: submissions.title,
          keywords: submissions.keywords,
          track: sql<string | null>`${submissions.details}->>'track'`,
          presentationType: sql<
            string | null
          >`${submissions.details}->>'presentationType'`,
          status: submissions.status,
          outcome: submissions.outcome,
          decisionTypeId: submissions.decisionTypeId,
          notifiedOutcome: submissions.notifiedOutcome,
          roundPending: submissions.roundPending,
          submittedAt: submissions.submittedAt,
          updatedAt: submissions.updatedAt,
          screening: sql<ChairIndexScreening>`(
            select coalesce(jsonb_object_agg(e.key, jsonb_strip_nulls(jsonb_build_object(
              'decision', e.value #>> '{check,decision}',
              'editable', e.value #> '{check,editable}',
              'english', e.value #> '{check,english}',
              'scope', e.value #> '{check,scope}',
              'column', e.value #> '{check,column}',
              'pages', e.value #> '{check,pages}',
              'emailedAt', e.value #> '{check,emailedAt}',
              'correctionEmailedAt', e.value #> '{correction,emailedAt}',
              'deadline', e.value #> '{correction,deadline}',
              'similarity', e.value #> '{report,similarity}',
              'ai', e.value #> '{report,ai}',
              'reportFiles', (select count(*)::int from jsonb_array_elements_text(case when jsonb_typeof(e.value #> '{report,files}') = 'array' then e.value #> '{report,files}' else jsonb_build_array(coalesce(e.value #>> '{report,file}', '')) end) as t(name) where t.name <> ''),
              'outcomeEmailedAt', e.value #> '{outcome,emailedAt}',
              'outcomeDeadline', e.value #> '{outcome,deadline}',
              'passed', coalesce(e.value #> '{check,passed}', 'null'::jsonb) not in ('null'::jsonb, 'false'::jsonb, '""'::jsonb),
              'correction', coalesce(e.value -> 'correction', 'null'::jsonb) not in ('null'::jsonb, 'false'::jsonb, '""'::jsonb),
              'kind', e.value #>> '{outcome,kind}',
              'report', coalesce(e.value -> 'report', 'null'::jsonb) not in ('null'::jsonb, 'false'::jsonb, '""'::jsonb),
              'ithenticate', coalesce(e.value -> 'ithenticate', 'null'::jsonb) not in ('null'::jsonb, 'false'::jsonb, '""'::jsonb)
            ))), '{}'::jsonb)
            from jsonb_each(case when jsonb_typeof(${submissions.screening}) = 'object' then ${submissions.screening} else '{}'::jsonb end) as e
            where jsonb_typeof(e.value) = 'object'
          )`,
        })
        .from(submissions)
        // A draft is not a paper yet: it is no part of any chair list or figure.
        .where(and(inConference, ne(submissions.status, 'draft'))),
      executor
        .select({
          submissionId: submissionAuthors.submissionId,
          name: sql<string>`${submissionAuthors.name} || case when ${users.status} = 'deleted' then ' (Deleted user)' else '' end`,
          email: submissionAuthors.email,
          corresponding: submissionAuthors.isCorresponding,
        })
        .from(submissionAuthors)
        .innerJoin(
          submissions,
          eq(submissions.id, submissionAuthors.submissionId),
        )
        .leftJoin(users, eq(users.id, submissionAuthors.userId))
        .where(inConference)
        .orderBy(asc(submissionAuthors.position)),
      executor
        .select({
          submissionId: submissionFiles.submissionId,
          uploadedAt: submissionFiles.uploadedAt,
          auto: sql<
            ChairIndexRow['paperFiles'][number]['auto']
          >`case when ${submissionFiles.autoCheck} is null then null else jsonb_strip_nulls(jsonb_build_object(
            'status', ${submissionFiles.autoCheck} -> 'status', 'pages', ${submissionFiles.autoCheck} -> 'pages',
            'editable', ${submissionFiles.autoCheck} -> 'editable', 'english', ${submissionFiles.autoCheck} -> 'english',
            'column', ${submissionFiles.autoCheck} -> 'column')) end`,
        })
        .from(submissionFiles)
        .innerJoin(
          submissions,
          eq(submissions.id, submissionFiles.submissionId),
        )
        .where(and(inConference, ne(submissionFiles.kind, 'supplementary')))
        .orderBy(asc(submissionFiles.version)),
      executor
        .select({
          submissionId: submissionRegistrations.submissionId,
          attendance: submissionRegistrations.attendance,
          presenterEmail: submissionRegistrations.presenterEmail,
        })
        .from(submissionRegistrations)
        .innerJoin(
          submissions,
          eq(submissions.id, submissionRegistrations.submissionId),
        )
        .where(inConference),
      executor
        .select({
          submissionId: conferenceParticipants.submissionId,
          paid: sql<number>`count(*) filter (where ${conferenceParticipants.payment} = 'paid')::int`,
          waived: sql<number>`count(*) filter (where ${conferenceParticipants.payment} = 'waived')::int`,
        })
        .from(conferenceParticipants)
        .where(
          and(
            eq(conferenceParticipants.conferenceId, conferenceId),
            isNotNull(conferenceParticipants.submissionId),
          ),
        )
        .groupBy(conferenceParticipants.submissionId),
    ]);
    const authorsOf = new Map<string, ChairIndexRow['authors']>();
    for (const a of authors) {
      const list = authorsOf.get(a.submissionId) ?? [];
      list.push({
        name: a.name,
        email: a.email,
        corresponding: a.corresponding,
      });
      authorsOf.set(a.submissionId, list);
    }
    const filesOf = new Map<string, ChairIndexRow['paperFiles']>();
    for (const x of files) {
      const list = filesOf.get(x.submissionId) ?? [];
      list.push({ uploadedAt: x.uploadedAt, auto: x.auto });
      filesOf.set(x.submissionId, list);
    }
    const registration = new Map(registrations.map((x) => [x.submissionId, x]));
    const paid = new Map(
      payments.flatMap((x) =>
        x.submissionId ? [[x.submissionId, x] as const] : [],
      ),
    );
    return rows.map((r) => ({
      ...r,
      screening: r.screening ?? {},
      authors: authorsOf.get(r.id) ?? [],
      versions: filesOf.get(r.id)?.length ?? 0,
      paperFiles: filesOf.get(r.id) ?? [],
      attendance: registration.get(r.id)?.attendance ?? null,
      presenterEmail: registration.get(r.id)?.presenterEmail ?? null,
      paid: paid.get(r.id)?.paid ?? 0,
      waived: paid.get(r.id)?.waived ?? 0,
    }));
  }

  /** Some papers of a conference in full, in the order of `ids` (a page of the chair's paged list). */
  async papersByIds(
    executor: Executor,
    conferenceId: string,
    ids: string[],
  ): Promise<PaperBundle[]> {
    if (ids.length === 0) return [];
    const found = await this.bundles(
      executor,
      and(
        eq(submissions.conferenceId, conferenceId),
        inArray(submissions.id, ids),
      ),
    );
    const byId = new Map(found.map((b) => [b.submission.id, b]));
    return ids.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []));
  }

  /** Every paper of a conference (chairs). */
  conferencePapers(executor: Executor, conferenceId: string) {
    return this.bundles(executor, eq(submissions.conferenceId, conferenceId));
  }

  /** The user's papers as an author (listed on it, or submitted it not for someone else), optionally in one conference. */
  authoredPapers(executor: Executor, userId: string, conferenceId?: string) {
    const mine = authoredBy(userId);
    return this.bundles(
      executor,
      conferenceId
        ? and(eq(submissions.conferenceId, conferenceId), mine)
        : and(mine),
    );
  }

  /** Papers of a conference given to the user to review (assignment not declined or removed). */
  assignedPapers(executor: Executor, userId: string, conferenceId: string) {
    return this.bundles(
      executor,
      and(
        eq(submissions.conferenceId, conferenceId),
        inArray(
          submissions.id,
          executor
            .select({ id: reviewAssignments.submissionId })
            .from(reviewAssignments)
            .where(
              and(
                eq(reviewAssignments.reviewerId, userId),
                inArray(reviewAssignments.status, [
                  'assigned',
                  'accepted',
                  'submitted',
                ]),
              ),
            ),
        ),
      ),
    );
  }

  /** Conferences (id → slug, acronym) for a set of papers. */
  async conferenceLabels(
    executor: Executor,
    conferenceIds: readonly string[],
  ): Promise<Map<string, { slug: string; acronym: string }>> {
    const ids = [...new Set(conferenceIds)];
    if (ids.length === 0) {
      return new Map();
    }
    const rows = await executor
      .select({
        id: conferences.id,
        slug: conferences.slug,
        acronym: conferences.acronym,
      })
      .from(conferences)
      .where(inArray(conferences.id, ids));
    return new Map(rows.map((r) => [r.id, r]));
  }

  /**
   * Is a paper with this title (ignoring case, spaces and punctuation) already in the conference,
   * and is the user one of its authors? Withdrawn papers don't count.
   */
  async duplicate(
    executor: Executor,
    conferenceId: string,
    title: string,
    userId: string,
    /** The paper being edited: it doesn't count against itself. */
    exceptId?: string,
  ): Promise<{ found: boolean; mine: boolean }> {
    const normalized = title.toLowerCase().replace(/[^a-z0-9]+/g, '');
    if (normalized === '') {
      return { found: false, mine: false };
    }
    const hits = await executor
      .select({ id: submissions.id, submitterId: submissions.submitterId })
      .from(submissions)
      .where(
        and(
          eq(submissions.conferenceId, conferenceId),
          ne(submissions.status, 'withdrawn'),
          exceptId ? ne(submissions.id, exceptId) : undefined,
          sql`regexp_replace(lower(${submissions.title}), '[^a-z0-9]+', '', 'g') = ${normalized}`,
        ),
      );
    if (hits.length === 0) {
      return { found: false, mine: false };
    }
    if (hits.some((h) => h.submitterId === userId)) {
      return { found: true, mine: true };
    }
    const [coAuthored] = await executor
      .select({ id: submissionAuthors.id })
      .from(submissionAuthors)
      .where(
        and(
          inArray(
            submissionAuthors.submissionId,
            hits.map((h) => h.id),
          ),
          eq(submissionAuthors.userId, userId),
        ),
      )
      .limit(1);
    return { found: true, mine: coAuthored !== undefined };
  }

  /** Takes the paper out of reviewers' queues (sent reviews stay on record). */
  async removeOpenAssignments(tx: Tx, submissionId: string): Promise<void> {
    await tx
      .update(reviewAssignments)
      .set({ status: 'removed' })
      .where(
        and(
          eq(reviewAssignments.submissionId, submissionId),
          inArray(reviewAssignments.status, ['assigned', 'accepted']),
        ),
      );
  }

  /** The automatic check result on the paper file of version `version` (null: none). */
  async versionAutoCheck(
    executor: Executor,
    submissionId: string,
    version: number,
  ): Promise<unknown> {
    const [row] = await executor
      .select({ autoCheck: submissionFiles.autoCheck })
      .from(submissionFiles)
      .where(
        and(
          eq(submissionFiles.submissionId, submissionId),
          eq(submissionFiles.version, version),
          inArray(submissionFiles.kind, ['paper', 'revision']),
        ),
      )
      .limit(1);
    return row?.autoCheck ?? null;
  }

  /**
   * Remembers which version of the Plagiarism Check revision email a version of the paper was sent in
   * (screening.<n>.outcome.emailVersion), so its reminders and last chance use the same one.
   */
  async setScreeningEmailVersion(
    tx: Executor,
    submissionId: string,
    version: number,
    choice: string,
    part: 'outcome' | 'correction' = 'outcome',
  ): Promise<void> {
    await tx
      .update(submissions)
      .set({
        screening: sql`jsonb_set(${submissions.screening}, ${`{${version},${part},emailVersion}`}::text[], to_jsonb(${choice}::text), true)`,
      })
      .where(
        and(
          eq(submissions.id, submissionId),
          sql`${submissions.screening} -> ${String(version)} -> ${part} is not null`,
        ),
      );
  }

  /** Where people with an account are (for emails timed to their morning): their device's time zone and profile country, by lower-case email. */
  async placesByEmail(
    executor: Executor,
    emails: readonly string[],
  ): Promise<Map<string, { timeZone: string | null; country: string | null }>> {
    const wanted = [...new Set(emails.map((e) => e.trim().toLowerCase()))];
    if (wanted.length === 0) return new Map();
    const rows = await executor
      .select({
        email: users.email,
        timeZone: users.timeZone,
        country: profiles.country,
      })
      .from(users)
      .leftJoin(profiles, eq(profiles.id, users.id))
      .where(inArray(sql`lower(${users.email})`, wanted));
    return new Map(
      rows.map((r) => [
        (r.email ?? '').toLowerCase(),
        { timeZone: r.timeZone, country: r.country },
      ]),
    );
  }

  /** Linked accounts of the paper: the submitter (not a chair who submitted it on the authors' behalf) and co-authors with an account. */
  async linkedUserIds(
    executor: Executor,
    submissionId: string,
  ): Promise<string[]> {
    const [row] = await executor
      .select({
        submitterId: submissions.submitterId,
        details: submissions.details,
      })
      .from(submissions)
      .where(eq(submissions.id, submissionId));
    const authors = await executor
      .select({ userId: submissionAuthors.userId })
      .from(submissionAuthors)
      .where(
        and(
          eq(submissionAuthors.submissionId, submissionId),
          isNotNull(submissionAuthors.userId),
        ),
      );
    return [
      ...new Set([
        // A chair who submitted for the authors is not one of them.
        ...(row && !isOnBehalf(row.details) ? [row.submitterId] : []),
        ...authors.map((a) => a.userId!),
      ]),
    ];
  }

  async decisionType(
    executor: Executor,
    conferenceId: string,
    decisionTypeId: string,
  ) {
    const [row] = await executor
      .select()
      .from(decisionTypes)
      .where(
        and(
          eq(decisionTypes.id, decisionTypeId),
          eq(decisionTypes.conferenceId, conferenceId),
        ),
      );
    return row;
  }

  async insertDecisionEvent(
    tx: Tx,
    values: typeof decisionEvents.$inferInsert,
  ): Promise<void> {
    await tx.insert(decisionEvents).values(values);
  }

  // Screening settings and files ----------------------------------------------------------------

  /** Where the conference is (the signature of its emails) and the time zone its deadlines are read in. */
  async conferencePlace(
    executor: Executor,
    conferenceId: string,
  ): Promise<{
    city: string | null;
    country: string | null;
    timezone: string | null;
  }> {
    const [row] = await executor
      .select({
        city: conferences.city,
        country: conferences.country,
        timezone: sql<string | null>`${conferences.details}->>'timezone'`,
      })
      .from(conferences)
      .where(eq(conferences.id, conferenceId));
    return row ?? { city: null, country: null, timezone: null };
  }

  /** The conference's settings (the screening config lives under `screening`). */
  async conferenceSettings(
    executor: Executor,
    conferenceId: string,
  ): Promise<Record<string, unknown> | undefined> {
    const [row] = await executor
      .select({ settings: conferences.settings })
      .from(conferences)
      .where(eq(conferences.id, conferenceId));
    return row?.settings as Record<string, unknown> | undefined;
  }

  async saveScreeningConfig(
    tx: Tx,
    conferenceId: string,
    config: { settings: object; criteria: object },
  ): Promise<void> {
    await tx
      .update(conferences)
      .set({
        settings: sql`coalesce(${conferences.settings}, '{}'::jsonb) || jsonb_build_object('screening', ${JSON.stringify(config)}::jsonb)`,
      })
      .where(eq(conferences.id, conferenceId));
  }

  /** How many paper versions (not supplementary files) the paper has. */
  async paperVersionCount(
    executor: Executor,
    submissionId: string,
  ): Promise<number> {
    const [row] = await executor
      .select({ count: sql<number>`count(*)::int` })
      .from(submissionFiles)
      .where(
        and(
          eq(submissionFiles.submissionId, submissionId),
          ne(submissionFiles.kind, 'supplementary'),
        ),
      );
    return row?.count ?? 0;
  }

  async insertFile(
    tx: Tx,
    values: typeof submissionFiles.$inferInsert,
  ): Promise<FileRow> {
    const [row] = await tx.insert(submissionFiles).values(values).returning();
    return row;
  }

  async fileById(
    executor: Executor,
    fileId: string,
  ): Promise<FileRow | undefined> {
    const [row] = await executor
      .select()
      .from(submissionFiles)
      .where(eq(submissionFiles.id, fileId));
    return row;
  }

  async saveAutoCheck(
    executor: Executor,
    fileId: string,
    autoCheck: Record<string, unknown>,
  ): Promise<void> {
    await executor
      .update(submissionFiles)
      .set({ autoCheck })
      .where(eq(submissionFiles.id, fileId));
  }

  /** The decision type of an outcome in the conference (its first, by position). */
  async decisionTypeFor(
    executor: Executor,
    conferenceId: string,
    outcome: (typeof decisionTypes.$inferSelect)['outcome'],
  ) {
    const [row] = await executor
      .select()
      .from(decisionTypes)
      .where(
        and(
          eq(decisionTypes.conferenceId, conferenceId),
          eq(decisionTypes.outcome, outcome),
        ),
      )
      .orderBy(asc(decisionTypes.position))
      .limit(1);
    return row;
  }

  /**
   * The newest paper version of each paper in the conference that has a result from the app's
   * automatic check but no initial check decision yet: what AI mode decides when turned on.
   */
  async checkedVersionsWaiting(
    tx: Tx,
    conferenceId: string,
  ): Promise<string[]> {
    const rows = await tx.execute<{ id: string }>(sql`
      select f.id from (
        select f.id, f.submission_id, f.auto_check,
               row_number() over (partition by f.submission_id order by f.version desc, f.uploaded_at desc) as newest,
               count(*) over (partition by f.submission_id) as versions
          from ${submissionFiles} f
         where f.kind <> 'supplementary'
      ) f
      join ${submissions} s on s.id = f.submission_id
      where f.newest = 1 and f.auto_check is not null
        and s.conference_id = ${conferenceId} and s.status = 'submitted'
        and coalesce(s.screening -> (f.versions::text) -> 'check' ->> 'decision', 'pending') = 'pending'`);
    return [...rows].map((r) => r.id);
  }

  /**
   * Ids of the papers whose paper id reads `<prefix>-<paperNo>` ("ICX-12"). The prefix is the first
   * word of the conference acronym, letters and digits only (see paperPrefix); two conferences can
   * share a prefix, so the caller checks which one the user may see.
   */
  async idsByLabel(
    executor: Executor,
    prefix: string,
    paperNo: number,
  ): Promise<string[]> {
    const rows = await executor
      .select({ id: submissions.id })
      .from(submissions)
      .innerJoin(conferences, eq(conferences.id, submissions.conferenceId))
      .where(
        and(
          eq(submissions.paperNo, paperNo),
          sql`upper(regexp_replace(split_part(${conferences.acronym}, ' ', 1), '[^A-Za-z0-9]', '', 'g')) = ${prefix.toUpperCase()}`,
        ),
      );
    return rows.map((r) => r.id);
  }
}
