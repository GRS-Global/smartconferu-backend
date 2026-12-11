import { Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Executor, Tx } from '../../core/database/database.types.js';
import { AppException } from '../../core/errors/app.exception.js';
import {
  conferences,
  receiptSignatures,
  conferenceParticipants,
  participationForms,
  submissionAuthors,
  submissionRegistrations,
  submissions,
} from '../../core/database/schema/index.js';
import type {
  FormSummaryRow,
  ParticipantRow,
  RegistrationRow,
} from '../submissions/submissions.repository.js';

export type ParticipantInsert = typeof conferenceParticipants.$inferInsert;
export type ParticipantValues = Omit<
  ParticipantInsert,
  'id' | 'conferenceId' | 'createdAt' | 'updatedAt' | 'createdBy'
>;

/** A paper of the conference, as the participants page and an import need it. */
export interface PaperRef {
  id: string;
  paperNo: number;
  title: string;
  status: (typeof submissions.$inferSelect)['status'];
  outcome: (typeof submissions.$inferSelect)['outcome'];
  /** The authors' emails, lower case. */
  authorEmails: string[];
  /** The author lines that have an email (lower case), in author order. */
  authors: { id: string; email: string; name: string }[];
}

@Injectable()
export class ParticipantsRepository {
  list(executor: Executor, conferenceId: string): Promise<ParticipantRow[]> {
    return executor
      .select()
      .from(conferenceParticipants)
      .where(eq(conferenceParticipants.conferenceId, conferenceId))
      .orderBy(
        asc(conferenceParticipants.createdAt),
        asc(conferenceParticipants.id),
      );
  }

  /** The participant, locked for the rest of the transaction. */
  async findForUpdate(
    tx: Tx,
    conferenceId: string,
    id: string,
  ): Promise<ParticipantRow | undefined> {
    const [row] = await tx
      .select()
      .from(conferenceParticipants)
      .where(
        and(
          eq(conferenceParticipants.id, id),
          eq(conferenceParticipants.conferenceId, conferenceId),
        ),
      )
      .for('update');
    return row;
  }

  /** Who already holds this email: in the conference (no paper) or on that paper (authors). */
  async findByKey(
    executor: Executor,
    conferenceId: string,
    email: string,
    submissionId: string | null,
  ): Promise<ParticipantRow | undefined> {
    const [row] = await executor
      .select()
      .from(conferenceParticipants)
      .where(
        and(
          eq(conferenceParticipants.conferenceId, conferenceId),
          sql`lower(${conferenceParticipants.email}) = ${email.toLowerCase()}`,
          submissionId === null
            ? isNull(conferenceParticipants.submissionId)
            : eq(conferenceParticipants.submissionId, submissionId),
        ),
      );
    return row;
  }

  async insert(tx: Tx, values: ParticipantInsert): Promise<ParticipantRow> {
    const [row] = await tx
      .insert(conferenceParticipants)
      .values(values)
      .returning();
    return row;
  }

  async update(
    tx: Tx,
    id: string,
    values: Partial<ParticipantValues>,
  ): Promise<ParticipantRow> {
    const [row] = await tx
      .update(conferenceParticipants)
      .set({ ...values, updatedAt: new Date() })
      .where(eq(conferenceParticipants.id, id))
      .returning();
    return row;
  }

  async delete(tx: Tx, id: string): Promise<void> {
    await tx
      .delete(conferenceParticipants)
      .where(eq(conferenceParticipants.id, id));
  }

  /** The conference's submitted papers (or just `ids`), with their authors' emails. */
  async papers(
    executor: Executor,
    conferenceId: string,
    ids?: readonly string[],
  ): Promise<PaperRef[]> {
    if (ids && ids.length === 0) return [];
    const rows = await executor
      .select({
        id: submissions.id,
        paperNo: submissions.paperNo,
        title: submissions.title,
        status: submissions.status,
        outcome: submissions.outcome,
      })
      .from(submissions)
      .where(
        and(
          eq(submissions.conferenceId, conferenceId),
          ids ? inArray(submissions.id, [...ids]) : undefined,
        ),
      )
      .orderBy(asc(submissions.paperNo));
    if (rows.length === 0) return [];
    const authors = await executor
      .select({
        id: submissionAuthors.id,
        name: submissionAuthors.name,
        submissionId: submissionAuthors.submissionId,
        email: submissionAuthors.email,
      })
      .from(submissionAuthors)
      .where(
        inArray(
          submissionAuthors.submissionId,
          rows.map((r) => r.id),
        ),
      )
      .orderBy(asc(submissionAuthors.position));
    return rows.map((r) => {
      // An author added without an email has nothing to match a record on.
      const lines = authors.flatMap((a) =>
        a.submissionId === r.id && a.email
          ? [{ id: a.id, email: a.email.toLowerCase(), name: a.name }]
          : [],
      );
      return { ...r, authorEmails: lines.map((a) => a.email), authors: lines };
    });
  }

  /** The authors of these papers, in paper and author order (all of them: an author without an email has no record). */
  authorLines(executor: Executor, submissionIds: readonly string[]) {
    if (submissionIds.length === 0) return Promise.resolve([]);
    return executor
      .select({
        submissionId: submissionAuthors.submissionId,
        position: submissionAuthors.position,
        name: submissionAuthors.name,
        email: submissionAuthors.email,
        affiliation: submissionAuthors.affiliation,
        country: submissionAuthors.country,
        corresponding: submissionAuthors.isCorresponding,
      })
      .from(submissionAuthors)
      .where(inArray(submissionAuthors.submissionId, [...submissionIds]))
      .orderBy(asc(submissionAuthors.position));
  }

  /**
   * The next receipt number of the conference (1, 2, 3…), from its counter
   * `conferences.next_receipt_no`. The counter only goes up, so a number is never given out twice,
   * even after its record is deleted (that leaves a gap). The row lock on the conference holds until
   * the transaction ends, so two fees recorded at once never get the same number.
   */
  async nextReceiptNo(tx: Tx, conferenceId: string): Promise<number> {
    const [row] = await tx
      .update(conferences)
      .set({ nextReceiptNo: sql`${conferences.nextReceiptNo} + 1` })
      .where(eq(conferences.id, conferenceId))
      .returning({
        receiptNo: sql<number>`${conferences.nextReceiptNo} - 1`,
      });
    if (!row) throw AppException.notFound('The conference');
    return Number(row.receiptNo);
  }

  /** The recorded registrations of these papers. */
  registrations(
    executor: Executor,
    submissionIds: readonly string[],
  ): Promise<RegistrationRow[]> {
    if (submissionIds.length === 0) return Promise.resolve([]);
    return executor
      .select()
      .from(submissionRegistrations)
      .where(inArray(submissionRegistrations.submissionId, [...submissionIds]));
  }

  /** The participation forms of the conference, in short. */
  formSummaries(
    executor: Executor,
    conferenceId: string,
  ): Promise<FormSummaryRow[]> {
    return executor
      .select({
        participantId: participationForms.participantId,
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
      .where(eq(conferenceParticipants.conferenceId, conferenceId));
  }

  /** A signature of the conference's library (undefined: not one of its). */
  async signatureOf(executor: Executor, conferenceId: string, id: string) {
    const [row] = await executor
      .select()
      .from(receiptSignatures)
      .where(
        and(
          eq(receiptSignatures.id, id),
          eq(receiptSignatures.conferenceId, conferenceId),
        ),
      );
    return row;
  }
}
