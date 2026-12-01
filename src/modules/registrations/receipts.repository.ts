import { Injectable } from '@nestjs/common';
import { and, desc, eq, inArray } from 'drizzle-orm';
import type { Executor, Tx } from '../../core/database/database.types.js';
import {
  certificateAssets,
  receiptSignatures,
  conferenceParticipants,
  conferences,
  participationForms,
  receiptDesigns,
  registrationSettings,
  submissions,
} from '../../core/database/schema/index.js';
import type { ParticipantRow } from '../submissions/submissions.repository.js';

export type RegistrationSettingsRow = typeof registrationSettings.$inferSelect;
export type ParticipationFormRow = typeof participationForms.$inferSelect;
export type SignatureRow = typeof receiptSignatures.$inferSelect;

/** What a receipt prints of the conference. */
export interface ReceiptConferenceRow {
  id: string;
  slug: string;
  title: string;
  acronym: string;
  contactEmail: string | null;
  currency: string | null;
  startDate: string | null;
  endDate: string | null;
  venue: string | null;
  city: string | null;
  country: string | null;
  logoPath: string | null;
  /** The chair's settings (Conference Settings), for the paper id format. */
  settings: unknown;
}

/** Registration settings, receipts and participation forms: the queries (no decisions). */
@Injectable()
export class ReceiptsRepository {
  async settings(
    executor: Executor,
    conferenceId: string,
  ): Promise<RegistrationSettingsRow | undefined> {
    const [row] = await executor
      .select()
      .from(registrationSettings)
      .where(eq(registrationSettings.conferenceId, conferenceId));
    return row;
  }

  async saveSettings(
    tx: Tx,
    conferenceId: string,
    values: Omit<
      typeof registrationSettings.$inferInsert,
      'conferenceId' | 'updatedAt'
    >,
  ): Promise<RegistrationSettingsRow> {
    const [row] = await tx
      .insert(registrationSettings)
      .values({ conferenceId, ...values })
      .onConflictDoUpdate({
        target: registrationSettings.conferenceId,
        set: { ...values, updatedAt: new Date() },
      })
      .returning();
    return row;
  }

  /** A receipt design of the conference (undefined: not one of its). */
  async design(executor: Executor, conferenceId: string, id: string) {
    const [row] = await executor
      .select()
      .from(receiptDesigns)
      .where(
        and(
          eq(receiptDesigns.id, id),
          eq(receiptDesigns.conferenceId, conferenceId),
        ),
      );
    return row;
  }

  /** A picture of the conference's library (undefined: not one of its). */
  async assetOf(executor: Executor, conferenceId: string, id: string) {
    const [row] = await executor
      .select({ id: certificateAssets.id })
      .from(certificateAssets)
      .where(
        and(
          eq(certificateAssets.id, id),
          eq(certificateAssets.conferenceId, conferenceId),
        ),
      );
    return row;
  }

  /** The signature chosen for a receipt, else the conference's default one. */
  async signatureFor(
    executor: Executor,
    conferenceId: string,
    id: string | null,
  ): Promise<SignatureRow | undefined> {
    const [row] = await executor
      .select()
      .from(receiptSignatures)
      .where(
        and(
          eq(receiptSignatures.conferenceId, conferenceId),
          id
            ? eq(receiptSignatures.id, id)
            : eq(receiptSignatures.isDefault, true),
        ),
      )
      .orderBy(desc(receiptSignatures.isDefault))
      .limit(1);
    return row;
  }

  async conference(
    executor: Executor,
    conferenceId: string,
  ): Promise<ReceiptConferenceRow | undefined> {
    const [row] = await executor
      .select({
        id: conferences.id,
        slug: conferences.slug,
        title: conferences.title,
        acronym: conferences.acronym,
        contactEmail: conferences.contactEmail,
        currency: conferences.currency,
        startDate: conferences.startDate,
        endDate: conferences.endDate,
        venue: conferences.venue,
        city: conferences.city,
        country: conferences.country,
        logoPath: conferences.logoPath,
        settings: conferences.settings,
      })
      .from(conferences)
      .where(eq(conferences.id, conferenceId));
    return row;
  }

  /** The paper of an author record (number and title). */
  async paper(executor: Executor, submissionId: string) {
    const [row] = await executor
      .select({ paperNo: submissions.paperNo, title: submissions.title })
      .from(submissions)
      .where(eq(submissions.id, submissionId));
    return row;
  }

  async participant(
    executor: Executor,
    id: string,
  ): Promise<ParticipantRow | undefined> {
    const [row] = await executor
      .select()
      .from(conferenceParticipants)
      .where(eq(conferenceParticipants.id, id));
    return row;
  }

  /** These records of the conference, locked for the rest of the transaction. */
  participantsForUpdate(
    tx: Tx,
    conferenceId: string,
    ids: readonly string[],
  ): Promise<ParticipantRow[]> {
    return tx
      .select()
      .from(conferenceParticipants)
      .where(
        and(
          eq(conferenceParticipants.conferenceId, conferenceId),
          inArray(conferenceParticipants.id, [...ids]),
        ),
      )
      .for('update');
  }

  async byToken(
    executor: Executor,
    token: string,
  ): Promise<ParticipantRow | undefined> {
    const [row] = await executor
      .select()
      .from(conferenceParticipants)
      .where(eq(conferenceParticipants.receiptToken, token));
    return row;
  }

  async markSent(tx: Tx, id: string, token: string, at: Date): Promise<void> {
    await tx
      .update(conferenceParticipants)
      .set({ receiptToken: token, receiptSentAt: at })
      .where(eq(conferenceParticipants.id, id));
  }

  async setAttendance(
    tx: Tx,
    id: string,
    attendance: 'physical' | 'virtual',
  ): Promise<void> {
    await tx
      .update(conferenceParticipants)
      .set({ attendance, updatedAt: new Date() })
      .where(eq(conferenceParticipants.id, id));
  }

  async form(
    executor: Executor,
    participantId: string,
  ): Promise<ParticipationFormRow | undefined> {
    const [row] = await executor
      .select()
      .from(participationForms)
      .where(eq(participationForms.participantId, participantId));
    return row;
  }

  /** Saves the form (the first send creates it; its createdAt is when it was first sent). */
  async saveForm(
    tx: Tx,
    participantId: string,
    values: Omit<
      typeof participationForms.$inferInsert,
      'participantId' | 'createdAt' | 'updatedAt'
    >,
  ): Promise<ParticipationFormRow> {
    const [row] = await tx
      .insert(participationForms)
      .values({ participantId, ...values })
      .onConflictDoUpdate({
        target: participationForms.participantId,
        set: { ...values, updatedAt: new Date() },
      })
      .returning();
    return row;
  }
}
