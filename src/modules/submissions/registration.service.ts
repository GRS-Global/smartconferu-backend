import { Injectable } from '@nestjs/common';
import { AuditService } from '../../core/audit/audit.service.js';
import type { AuthUser } from '../../core/auth/auth-user.js';
import { DatabaseService } from '../../core/database/database.service.js';
import type { Tx } from '../../core/database/database.types.js';
import { AppException } from '../../core/errors/app.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import * as rules from '../../core/rbac/access-rules.js';
import { AccessService } from '../../core/rbac/access.service.js';
import type {
  SaveRegistrationDto,
  SubmissionResponse,
} from './dto/submission.dto.js';
import type { FieldProblem } from './payment.js';
import {
  PaymentReceiptsService,
  type ReceiptFile,
} from './payment-receipts.service.js';
import { ACCEPTED_OUTCOMES } from './submission.mapper.js';
import {
  SubmissionsRepository,
  type ParticipantRow,
  type SubmissionRow,
} from './submissions.repository.js';
import { SubmissionsService } from './submissions.service.js';

/** Throws the payment's problems as one validation error (the first one is the message). */
export function assertPayment(problems: FieldProblem[]): void {
  if (problems.length > 0) {
    throw AppException.validation(problems[0].errors[0], problems);
  }
}

/** What the Activity Logs keep of a payment (the note stays out of it). */
export function paymentAudit(
  row: Partial<
    Pick<
      ParticipantRow,
      | 'registered'
      | 'registeredOn'
      | 'payment'
      | 'amount'
      | 'taxes'
      | 'currency'
      | 'method'
      | 'paidOn'
      | 'transactionRef'
      | 'receiptNo'
    >
  > | null,
) {
  return {
    registered: row?.registered ?? false,
    registeredOn: row?.registeredOn ?? null,
    payment: row?.payment ?? 'not_paid',
    amount: row?.amount ?? null,
    taxes: row?.taxes ?? [],
    method: row?.method ?? null,
    paidOn: row?.paidOn ?? null,
    transactionRef: row?.transactionRef ?? null,
    receiptNo: row?.receiptNo ?? null,
  };
}

/**
 * An accepted paper's attendance and presenter, recorded by hand by a chair. The payments are each
 * author's own (participants, category author). No email goes out; every change is in the
 * Activity Logs.
 */
@Injectable()
export class RegistrationService {
  constructor(
    private readonly database: DatabaseService,
    private readonly submissions: SubmissionsRepository,
    private readonly papers: SubmissionsService,
    private readonly access: AccessService,
    private readonly receipts: PaymentReceiptsService,
    private readonly audit: AuditService,
  ) {}

  async save(
    user: AuthUser,
    submissionId: string,
    dto: SaveRegistrationDto,
    client: ClientInfo,
  ): Promise<SubmissionResponse> {
    return this.database.transaction(async (tx) => {
      await this.lockAccepted(tx, user, submissionId);
      let presenterEmail: string | null = null;
      if (dto.presenterEmail) {
        const wanted = dto.presenterEmail.toLowerCase();
        const author = (await this.submissions.authors(tx, submissionId)).find(
          (a) => a.email?.toLowerCase() === wanted,
        );
        if (!author) {
          throw AppException.validation(
            'The presenter must be one of the paper’s authors.',
            [
              {
                field: 'presenterEmail',
                errors: ['must be an author of this paper'],
              },
            ],
          );
        }
        presenterEmail = author.email;
      }

      const before = await this.submissions.registration(tx, submissionId);
      const after = {
        attendance: dto.attendance ?? null,
        presenterEmail,
        note: dto.note ?? null,
      };
      await this.submissions.saveRegistration(tx, submissionId, after, user.id);
      await this.audit.record(
        {
          action: 'submission.registration_updated',
          actorId: user.id,
          entityType: 'submission',
          entityId: submissionId,
          client,
          data: {
            before: {
              attendance: before?.attendance ?? null,
              presenterEmail: before?.presenterEmail ?? null,
            },
            after: {
              attendance: after.attendance,
              presenterEmail: after.presenterEmail,
            },
          },
        },
        tx,
      );
      return this.papers.view(tx, user, submissionId);
    });
  }

  /**
   * The file a chair attached to an author's payment, from the paper page: for the chairs, and for
   * that author (see the paper's `participants`).
   */
  async downloadParticipantReceipt(
    user: AuthUser,
    submissionId: string,
    participantId: string,
  ): Promise<ReceiptFile> {
    const db = this.database.db;
    const view = await this.papers.view(db, user, submissionId);
    if (!view.participants.find((p) => p.id === participantId)?.receipt) {
      throw AppException.notFound('The receipt');
    }
    const row = await this.submissions.participant(db, participantId);
    return this.receipts.read(row ?? { receiptPath: null, receiptName: null });
  }

  /** Locks the paper for a chair's change to its registration: it must be accepted and not withdrawn. */
  private async lockAccepted(
    tx: Tx,
    user: AuthUser,
    submissionId: string,
  ): Promise<SubmissionRow> {
    // Locks the paper, so a decision recorded at the same moment can't slip in between.
    const submission = await this.submissions.findForUpdate(tx, submissionId);
    if (!submission) throw AppException.notFound('The paper');
    const access = await this.access.requireSubmission(user, submissionId, tx);
    if (!rules.canDecide(access)) {
      throw AppException.forbidden(
        'Only a chair of this conference can record attendance.',
      );
    }
    if (submission.status === 'withdrawn') {
      throw AppException.businessRule(
        'This paper has been withdrawn, so it takes no attendance.',
      );
    }
    if (!ACCEPTED_OUTCOMES.includes(submission.outcome)) {
      throw AppException.businessRule(
        'Attendance can be recorded once the paper is accepted.',
      );
    }
    return submission;
  }
}
