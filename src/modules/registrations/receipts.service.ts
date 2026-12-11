import { randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { AuthUser } from '../../core/auth/auth-user.js';
import { DatabaseService } from '../../core/database/database.service.js';
import type { Executor } from '../../core/database/database.types.js';
import { EmailQueueService } from '../../core/email/email-queue.service.js';
import { escapeHtml } from '../../core/email/email-render.js';
import { paperIdFormatOf } from '../../core/policy/conference-policy.js';
import { AppException } from '../../core/errors/app.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { SignedLinks } from '../../core/storage/signed-links.js';
import {
  amountInWords,
  receiptNumber,
  taxLines,
  totalOf,
} from '../submissions/payment.js';

const cents = (n: number) => Math.round(n * 100) / 100;
import { hasReceipt, paperId } from '../submissions/submission.mapper.js';
import type { ParticipantRow } from '../submissions/submissions.repository.js';
import { SubmissionsService } from '../submissions/submissions.service.js';
import type {
  ReceiptDataResponse,
  ReceiptNotSent,
  RegistrationSettingsResponse,
  SaveRegistrationSettingsDto,
  SendReceiptsResponse,
} from './dto/receipt.dto.js';
import {
  CATEGORY_LABELS,
  ParticipantsService,
} from './participants.service.js';
import {
  ReceiptsRepository,
  type RegistrationSettingsRow,
} from './receipts.repository.js';

/** How a receipt names the payment method. */
const METHOD_LABELS: Record<NonNullable<ParticipantRow['method']>, string> = {
  online: 'Online Payment',
  offline: 'Offline Payment',
  bank_transfer: 'Bank Transfer',
  card: 'Card',
  cash: 'Cash',
  other: 'Other',
};

/** The settings as the chair sees them (the defaults until the first save). */
export function settingsOf(
  row: RegistrationSettingsRow | undefined,
): RegistrationSettingsResponse {
  return {
    organiserName: row?.organiserName ?? null,
    organiserLogoId: row?.organiserLogoId ?? null,
    activeDesignId: row?.activeDesignId ?? null,
    participationFormOpen: row?.participationFormOpen ?? false,
    taxRegistrationNo: row?.taxRegistrationNo ?? null,
    updatedAt: row?.updatedAt.toISOString() ?? null,
  };
}

/**
 * A conference's registration settings and the receipts of its paid fees. A receipt is drawn by
 * the web app from the data here, with the conference's design in use; its number was given when
 * the fee was first recorded as Paid. Chairs email receipts one or many at once: the email links
 * to the receipt (a random address that opens without signing in, like a certificate's).
 */
@Injectable()
export class ReceiptsService {
  private readonly appUrl: string;

  constructor(
    private readonly database: DatabaseService,
    private readonly receipts: ReceiptsRepository,
    private readonly participants: ParticipantsService,
    private readonly papers: SubmissionsService,
    private readonly emails: EmailQueueService,
    private readonly audit: AuditService,
    private readonly links: SignedLinks,
    config: ConfigService<Env, true>,
  ) {
    this.appUrl = config.get('APP_URL', { infer: true }).replace(/\/$/, '');
  }

  async settings(
    user: AuthUser,
    conferenceId: string,
  ): Promise<RegistrationSettingsResponse> {
    const db = this.database.db;
    await this.participants.requireChair(db, user, conferenceId);
    return settingsOf(await this.receipts.settings(db, conferenceId));
  }

  async saveSettings(
    user: AuthUser,
    conferenceId: string,
    dto: SaveRegistrationSettingsDto,
    client: ClientInfo,
  ): Promise<RegistrationSettingsResponse> {
    return this.database.transaction(async (tx) => {
      await this.participants.requireChair(tx, user, conferenceId);
      if (
        dto.organiserLogoId &&
        !(await this.receipts.assetOf(tx, conferenceId, dto.organiserLogoId))
      ) {
        throw AppException.validation(
          'Choose a picture of this conference’s picture library.',
          [
            {
              field: 'organiserLogoId',
              errors: ['not a picture of this conference'],
            },
          ],
        );
      }
      const before = settingsOf(await this.receipts.settings(tx, conferenceId));
      const row = await this.receipts.saveSettings(tx, conferenceId, {
        organiserName: dto.organiserName ?? null,
        organiserLogoId: dto.organiserLogoId ?? null,
        participationFormOpen: dto.participationFormOpen,
        taxRegistrationNo:
          dto.taxRegistrationNo === undefined
            ? before.taxRegistrationNo
            : dto.taxRegistrationNo,
        updatedBy: user.id,
      });
      const after = settingsOf(row);
      const auditOf = (v: RegistrationSettingsResponse) => ({
        organiserName: v.organiserName,
        organiserLogoId: v.organiserLogoId,
        participationFormOpen: v.participationFormOpen,
        taxRegistrationNo: v.taxRegistrationNo,
      });
      await this.audit.record(
        {
          action: 'registration.settings_updated',
          actorId: user.id,
          entityType: 'conference',
          entityId: conferenceId,
          client,
          data: { before: auditOf(before), after: auditOf(after) },
        },
        tx,
      );
      return after;
    });
  }

  /** A receipt, for a chair of the conference. */
  async forChair(
    user: AuthUser,
    conferenceId: string,
    participantId: string,
  ): Promise<ReceiptDataResponse> {
    const db = this.database.db;
    await this.participants.requireChair(db, user, conferenceId);
    const row = await this.receipts.participant(db, participantId);
    if (!row || row.conferenceId !== conferenceId) {
      throw AppException.notFound('The participant');
    }
    return this.receiptOf(db, row);
  }

  /** A receipt from the paper page: the chairs, and that author once told the paper is accepted. */
  async forPaper(
    user: AuthUser,
    submissionId: string,
    participantId: string,
  ): Promise<ReceiptDataResponse> {
    const db = this.database.db;
    const view = await this.papers.view(db, user, submissionId);
    if (!view.participants.some((p) => p.id === participantId)) {
      throw AppException.notFound('The receipt');
    }
    const row = await this.receipts.participant(db, participantId);
    if (!row) throw AppException.notFound('The receipt');
    return this.receiptOf(db, row);
  }

  /** A receipt by the address in its email (no sign-in). */
  async byToken(token: string): Promise<ReceiptDataResponse> {
    const db = this.database.db;
    const row = /^[A-Za-z0-9_-]{20,64}$/.test(token)
      ? await this.receipts.byToken(db, token)
      : undefined;
    if (!row) throw AppException.notFound('That receipt');
    return this.receiptOf(db, row);
  }

  /**
   * Emails the receipts of these records (each must be Paid and have an email). The others are
   * listed with the reason; nothing else changes for them.
   */
  async send(
    user: AuthUser,
    conferenceId: string,
    participantIds: readonly string[],
    client: ClientInfo,
  ): Promise<SendReceiptsResponse> {
    return this.database.transaction(async (tx) => {
      await this.participants.requireChair(tx, user, conferenceId);
      const conference = (await this.receipts.conference(tx, conferenceId))!;
      const ids = [...new Set(participantIds)];
      const rows = await this.receipts.participantsForUpdate(
        tx,
        conferenceId,
        ids,
      );
      const notSent: ReceiptNotSent[] = [];
      const sentIds: string[] = [];
      const now = new Date();
      for (const id of ids) {
        const row = rows.find((r) => r.id === id);
        if (!row) {
          notSent.push({
            participantId: id,
            name: '',
            reason: 'Not a registration of this conference.',
          });
          continue;
        }
        const reason = !hasReceipt(row)
          ? 'The fee is not recorded as Paid.'
          : row.amount === null
            ? 'The amount is missing.'
            : null;
        if (reason) {
          notSent.push({ participantId: id, name: row.name, reason });
          continue;
        }
        const token = row.receiptToken ?? randomBytes(24).toString('base64url');
        const url = `${this.appUrl}/receipt/${token}`;
        const label = `${conference.acronym} receipt ${receiptNumber(row.receiptNo!)}`;
        // One call per email: two receipts to the same address (two papers) are both sent.
        const queued = await this.emails.enqueue(
          tx,
          'registration.receipt',
          {
            key: 'payment_receipt',
            label: 'Payment receipt',
            to: { email: row.email, name: row.name },
            recipientType: row.category === 'author' ? 'Author' : 'Participant',
            conference: {
              id: conference.id,
              title: conference.title,
              acronym: conference.acronym,
              contactEmail: conference.contactEmail,
            },
            subject: `Your payment receipt: ${label}`,
            body:
              `<p>Dear ${escapeHtml(row.name)},</p>` +
              `<p>Thank you for your payment to ${escapeHtml(conference.title)}. Your receipt (${receiptNumber(row.receiptNo!)}) is ready: open it to view, download or print it.</p>` +
              `<p><a href="${url}">View your receipt</a></p>` +
              `<p>Best regards,<br>The ${escapeHtml(conference.acronym)} Team</p>`,
          },
          { sentBy: user.id },
        );
        if (queued.queued === 0) {
          notSent.push({
            participantId: id,
            name: row.name,
            reason: 'The email address can’t be used.',
          });
          continue;
        }
        await this.receipts.markSent(tx, row.id, token, now);
        sentIds.push(row.id);
      }
      if (sentIds.length > 0) {
        await this.audit.record(
          {
            action: 'participant.receipts_sent',
            actorId: user.id,
            entityType: 'conference',
            entityId: conferenceId,
            client,
            data: {
              count: sentIds.length,
              receiptNos: rows
                .filter((r) => sentIds.includes(r.id))
                .map((r) => r.receiptNo),
            },
          },
          tx,
        );
      }
      return { sent: sentIds.length, notSent };
    });
  }

  private async receiptOf(
    executor: Executor,
    row: ParticipantRow,
  ): Promise<ReceiptDataResponse> {
    if (!hasReceipt(row) || row.amount === null) {
      throw AppException.notFound('The receipt');
    }
    const conference = (await this.receipts.conference(
      executor,
      row.conferenceId,
    ))!;
    const currency = row.currency ?? conference.currency;
    if (!currency) throw AppException.notFound('The receipt');
    const [settings, signature, paper, form] = await Promise.all([
      this.receipts.settings(executor, row.conferenceId),
      this.receipts.signatureFor(executor, row.conferenceId, row.signatureId),
      row.submissionId
        ? this.receipts.paper(executor, row.submissionId)
        : undefined,
      this.receipts.form(executor, row.id),
    ]);
    const shown = settingsOf(settings);
    const taxes = taxLines(row.amount, row.taxes);
    const total = totalOf(row.amount, row.taxes);
    const design = shown.activeDesignId
      ? await this.receipts.design(
          executor,
          row.conferenceId,
          shown.activeDesignId,
        )
      : undefined;
    return {
      participantId: row.id,
      design: design
        ? {
            id: design.id,
            name: design.name,
            templateKey: design.templateKey,
            design: design.design as Record<string, unknown>,
          }
        : null,
      category: CATEGORY_LABELS[row.category],
      attendance: row.attendance,
      receiptNo: row.receiptNo!,
      receiptNumber: receiptNumber(row.receiptNo!),
      date: row.paidOn ?? row.updatedAt.toISOString().slice(0, 10),
      amount: total,
      fee: row.amount,
      taxes,
      taxTotal: cents(total - row.amount),
      taxRegistrationNo: taxes.length > 0 ? shown.taxRegistrationNo : null,
      currency,
      amountInWords: amountInWords(total, currency),
      method: row.method,
      methodLabel: row.method ? METHOD_LABELS[row.method] : null,
      reference: row.transactionRef,
      name: form?.receiptName ?? row.payerName ?? row.name,
      paperId: paper ? paperId(conference.acronym, paper.paperNo) : null,
      paperNo: paper?.paperNo ?? null,
      paperIdFormat: paperIdFormatOf(conference.settings),
      paperTitle: paper?.title ?? null,
      conference: {
        title: conference.title,
        acronym: conference.acronym,
        startDate: conference.startDate,
        endDate: conference.endDate,
        venue: conference.venue,
        city: conference.city,
        country: conference.country,
        logoPath: conference.logoPath,
      },
      organiser:
        shown.organiserName || shown.organiserLogoId
          ? { name: shown.organiserName, logoId: shown.organiserLogoId }
          : null,
      signature: signature
        ? {
            id: signature.id,
            name: signature.name,
            designation: signature.designation,
            imageUrl: this.links.receiptSignature(signature.id),
          }
        : null,
    };
  }
}
