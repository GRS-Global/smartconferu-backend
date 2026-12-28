import { Injectable } from '@nestjs/common';
import { AuditService } from '../../core/audit/audit.service.js';
import type { AuthUser } from '../../core/auth/auth-user.js';
import { DatabaseService } from '../../core/database/database.service.js';
import type { Executor, Tx } from '../../core/database/database.types.js';
import { AppException } from '../../core/errors/app.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import * as rules from '../../core/rbac/access-rules.js';
import { AccessService } from '../../core/rbac/access.service.js';
import { storagePaths } from '../../core/storage/storage-paths.js';
import {
  NO_RECEIPT,
  PaymentReceiptsService,
  type ReceiptFile,
  type ReceiptUpload,
  type StoredReceipt,
} from '../submissions/payment-receipts.service.js';
import {
  taxLines,
  paymentProblems,
  registeredOnProblems,
  todayUtc,
} from '../submissions/payment.js';
import {
  assertPayment,
  paymentAudit,
} from '../submissions/registration.service.js';
import {
  ACCEPTED_OUTCOMES,
  paperId,
  paymentOf,
} from '../submissions/submission.mapper.js';
import {
  SubmissionsRepository,
  type ConferenceInfo,
  type FormSummaryRow,
  type ParticipantRow,
} from '../submissions/submissions.repository.js';
import type {
  ParticipantResponse,
  RegistrationRowsQuery,
  RegistrationRowsResponse,
  SaveParticipantDto,
} from './dto/participant.dto.js';
import {
  ParticipantsRepository,
  type PaperRef,
} from './participants.repository.js';

/**
 * The registration date to keep: none while not registered; else the one sent, else the one
 * recorded, else today (Registered turned on now).
 */
export function registeredOnOf(
  dto: Pick<SaveParticipantDto, 'registered' | 'registeredOn'>,
  before: Pick<ParticipantRow, 'registeredOn'> | null,
): string | null {
  if (!dto.registered) return null;
  return dto.registeredOn ?? before?.registeredOn ?? todayUtc();
}

export const CATEGORY_LABELS: Record<ParticipantRow['category'], string> = {
  author: 'Author',
  standard: 'Standard',
  student: 'Student',
};

/** What the Activity Logs keep of a participant (the note stays out of it). */
export function participantAudit(
  row: Pick<
    ParticipantRow,
    | 'name'
    | 'email'
    | 'category'
    | 'attendance'
    | 'registered'
    | 'registeredOn'
    | 'payment'
    | 'amount'
    | 'taxes'
    | 'currency'
    | 'receiptNo'
    | 'method'
    | 'paidOn'
    | 'transactionRef'
  >,
  conference: { id: string; acronym: string; currency: string | null },
  paper: PaperRef | undefined,
) {
  return {
    conferenceId: conference.id,
    name: row.name,
    email: row.email,
    category: row.category,
    paperId: paper ? paperId(conference.acronym, paper.paperNo) : null,
    attendance: row.attendance,
    currency: row.currency ?? conference.currency,
    ...paymentAudit(row),
  };
}

export function toParticipant(
  row: ParticipantRow,
  conference: Pick<ConferenceInfo, 'acronym' | 'currency'>,
  paper: PaperRef | undefined,
  form?: FormSummaryRow,
): ParticipantResponse {
  return {
    id: row.id,
    category: row.category,
    submissionId: row.submissionId,
    authorId: row.authorId,
    paperId: paper ? paperId(conference.acronym, paper.paperNo) : null,
    paperTitle: paper?.title ?? null,
    paperStatus: paper
      ? paper.status === 'withdrawn'
        ? 'withdrawn'
        : ACCEPTED_OUTCOMES.includes(paper.outcome)
          ? 'accepted'
          : 'not_accepted'
      : null,
    onAuthorList: paper
      ? paper.authorEmails.includes(row.email.toLowerCase())
      : null,
    name: row.name,
    email: row.email,
    affiliation: row.affiliation,
    country: row.country,
    attendance: row.attendance,
    ...paymentOf(row, conference.currency),
    note: row.note,
    participation: form
      ? {
          mode: form.mode,
          conferenceDate: form.conferenceDate,
          submittedAt: form.createdAt.toISOString(),
          updatedAt: form.updatedAt.toISOString(),
        }
      : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * The conference's registrations, each with its own payment: every author of an accepted paper
 * (main author and co-authors, all under the same paper) and the participants without a paper
 * (Standard, Student). Chairs record them by hand (or import them). No email goes out; every
 * change is in the Activity Logs. A fee first recorded as Paid gets its receipt number.
 */
@Injectable()
export class ParticipantsService {
  constructor(
    private readonly database: DatabaseService,
    private readonly participants: ParticipantsRepository,
    private readonly submissions: SubmissionsRepository,
    private readonly access: AccessService,
    private readonly receipts: PaymentReceiptsService,
    private readonly audit: AuditService,
  ) {}

  async list(
    user: AuthUser,
    conferenceId: string,
  ): Promise<ParticipantResponse[]> {
    const db = this.database.db;
    const conference = await this.requireChair(db, user, conferenceId);
    const rows = await this.participants.list(db, conferenceId);
    const papers = await this.participants.papers(db, conferenceId, [
      ...new Set(rows.flatMap((r) => (r.submissionId ? [r.submissionId] : []))),
    ]);
    const forms = await this.participants.formSummaries(db, conferenceId);
    return rows.map((r) =>
      toParticipant(
        r,
        conference,
        papers.find((p) => p.id === r.submissionId),
        forms.find((f) => f.participantId === r.id),
      ),
    );
  }

  /**
   * The Registration page, one page of papers at a time: the accepted papers with every author and
   * their record (matched by email), the papers that have an author the search and filters keep,
   * and the figures of the whole conference for the tiles. The filters are the page's own: payment
   * (a missing record counts as Not paid), "Not registered", how the author attends (the
   * participation form first, else what the chair recorded), the registration date and a search
   * over paper id, title, author name and email.
   */
  async registrationRows(
    user: AuthUser,
    conferenceId: string,
    query: RegistrationRowsQuery,
  ): Promise<RegistrationRowsResponse> {
    const db = this.database.db;
    const conference = await this.requireChair(db, user, conferenceId);
    // Newest paper (highest number) first.
    const papers = (await this.participants.papers(db, conferenceId))
      .filter(
        (p) =>
          p.status !== 'withdrawn' && ACCEPTED_OUTCOMES.includes(p.outcome),
      )
      .sort((a, b) => b.paperNo - a.paperNo);
    const ids = papers.map((p) => p.id);
    const [lines, records, forms] = await Promise.all([
      this.participants.authorLines(db, ids),
      this.participants.list(db, conferenceId),
      this.participants.formSummaries(db, conferenceId),
    ]);
    const recordOf = new Map<string, ParticipantRow>();
    for (const r of records)
      if (r.submissionId)
        recordOf.set(`${r.submissionId}:${r.email.toLowerCase()}`, r);
    const formOf = new Map(forms.map((f) => [f.participantId, f]));

    const q = (query.q ?? '').trim().toLowerCase();
    const payment = query.payment ?? 'all';
    const attends = query.attends ?? 'all';
    const range =
      query.from || query.to
        ? ([query.from ?? '0000-01-01', query.to ?? '9999-12-31'] as const)
        : null;
    const facets = {
      authors: 0,
      registered: 0,
      paid: 0,
      waived: 0,
      forms: 0,
      settled: 0,
      matching: 0,
      received: [] as { currency: string; total: number }[],
      taxes: [] as { name: string; rate: number }[],
    };
    const seenTax = new Set<string>();
    const sums = new Map<string, number>();
    const kept: RegistrationRowsResponse['papers'] = [];
    for (const p of papers) {
      const pid = paperId(conference.acronym, p.paperNo);
      const authors = lines
        .filter((a) => a.submissionId === p.id)
        .map((a) => {
          const row = a.email
            ? recordOf.get(`${p.id}:${a.email.toLowerCase()}`)
            : undefined;
          const record = row
            ? toParticipant(row, conference, p, formOf.get(row.id))
            : null;
          const pay = record?.payment ?? 'not_paid';
          const mode =
            record?.participation?.mode ?? record?.attendance ?? 'unknown';
          const on = record?.registered ? record.registeredOn : null;
          const match =
            (payment === 'unregistered'
              ? !record?.registered
              : payment === 'all' || pay === payment) &&
            (attends === 'all' || mode === attends) &&
            (!range || (!!on && on >= range[0] && on <= range[1])) &&
            (!q ||
              [pid, p.title, a.name, a.email ?? ''].some((x) =>
                x.toLowerCase().includes(q),
              ));
          facets.authors += 1;
          if (record?.registered) facets.registered += 1;
          if (pay === 'paid') facets.paid += 1;
          if (pay === 'waived') facets.waived += 1;
          if (pay === 'paid' || pay === 'waived') facets.settled += 1;
          if (record?.participation) facets.forms += 1;
          if (pay === 'paid' && record?.total != null) {
            const c = record.currency ?? '';
            sums.set(c, (sums.get(c) ?? 0) + record.total);
          }
          if (match) facets.matching += 1;
          return {
            position: a.position,
            name: a.name,
            email: a.email ?? '',
            affiliation: a.affiliation ?? '',
            country: a.country ?? '',
            corresponding: a.corresponding,
            record,
            match,
          };
        });
      if (authors.some((a) => a.match))
        kept.push({
          submissionId: p.id,
          paperId: pid,
          paperTitle: p.title,
          authors,
        });
    }
    for (const r of records)
      for (const x of taxLines(r.amount ?? 0, r.taxes)) {
        const key = `${x.name.toLowerCase()}|${x.rate}`;
        if (seenTax.has(key)) continue;
        seenTax.add(key);
        facets.taxes.push({ name: x.name, rate: x.rate });
      }
    facets.received = [...sums].map(([currency, total]) => ({
      currency,
      total,
    }));
    const offset = query.offset ?? 0;
    return {
      papers: kept.slice(offset, offset + (query.limit ?? 25)),
      total: kept.length,
      facets,
    };
  }

  async create(
    user: AuthUser,
    conferenceId: string,
    dto: SaveParticipantDto,
    client: ClientInfo,
  ): Promise<ParticipantResponse> {
    return this.database.transaction(async (tx) => {
      const conference = await this.requireChair(tx, user, conferenceId);
      const paper = await this.check(tx, conference, dto, null);
      const row = await this.participants.insert(tx, {
        conferenceId,
        ...this.values(dto, paper, null),
        receiptNo:
          dto.payment === 'paid'
            ? await this.participants.nextReceiptNo(tx, conferenceId)
            : null,
        createdBy: user.id,
        updatedBy: user.id,
      });
      await this.audit.record(
        {
          action: 'participant.created',
          actorId: user.id,
          entityType: 'conference_participant',
          entityId: row.id,
          client,
          data: participantAudit(row, conference, paper),
        },
        tx,
      );
      return toParticipant(row, conference, paper);
    });
  }

  async update(
    user: AuthUser,
    conferenceId: string,
    participantId: string,
    dto: SaveParticipantDto,
    client: ClientInfo,
  ): Promise<ParticipantResponse> {
    return this.database.transaction(async (tx) => {
      const conference = await this.requireChair(tx, user, conferenceId);
      const before = await this.participants.findForUpdate(
        tx,
        conferenceId,
        participantId,
      );
      if (!before) throw AppException.notFound('The participant');
      const paper = await this.check(tx, conference, dto, before);
      const beforePaper = before.submissionId
        ? (
            await this.participants.papers(tx, conferenceId, [
              before.submissionId,
            ])
          )[0]
        : undefined;
      // A receipt belongs to a paid fee: it goes when the fee is no longer paid (the file stays in storage).
      const receiptRemoved = dto.payment !== 'paid' && !!before.receiptPath;
      // The receipt number is given once, the first time the fee is Paid, and never changes.
      const receiptNo =
        dto.payment === 'paid' && before.receiptNo === null
          ? await this.participants.nextReceiptNo(tx, conferenceId)
          : before.receiptNo;
      const row = await this.participants.update(tx, participantId, {
        ...this.values(dto, paper, before),
        receiptNo,
        ...(receiptRemoved ? NO_RECEIPT : {}),
        updatedBy: user.id,
      });
      await this.audit.record(
        {
          action: 'participant.updated',
          actorId: user.id,
          entityType: 'conference_participant',
          entityId: participantId,
          client,
          data: {
            ...participantAudit(row, conference, paper),
            before: participantAudit(before, conference, beforePaper),
            ...(receiptRemoved ? { receiptRemoved: true } : {}),
          },
        },
        tx,
      );
      return toParticipant(row, conference, paper);
    });
  }

  /** Removes the participant (their receipts stay in storage, the record in the Activity Logs). */
  async remove(
    user: AuthUser,
    conferenceId: string,
    participantId: string,
    client: ClientInfo,
  ): Promise<void> {
    await this.database.transaction(async (tx) => {
      const conference = await this.requireChair(tx, user, conferenceId);
      const row = await this.participants.findForUpdate(
        tx,
        conferenceId,
        participantId,
      );
      if (!row) throw AppException.notFound('The participant');
      const paper = row.submissionId
        ? (
            await this.participants.papers(tx, conferenceId, [row.submissionId])
          )[0]
        : undefined;
      await this.participants.delete(tx, participantId);
      await this.audit.record(
        {
          action: 'participant.deleted',
          actorId: user.id,
          entityType: 'conference_participant',
          entityId: participantId,
          client,
          data: participantAudit(row, conference, paper),
        },
        tx,
      );
    });
  }

  /** Attaches the payment receipt (the fee must be recorded as paid). Replaces the current one. */
  async uploadReceipt(
    user: AuthUser,
    conferenceId: string,
    participantId: string,
    file: ReceiptUpload | undefined,
    client: ClientInfo,
  ): Promise<ParticipantResponse> {
    let stored: StoredReceipt | undefined;
    try {
      return await this.database.transaction(async (tx) => {
        const conference = await this.requireChair(tx, user, conferenceId);
        const current = await this.participants.findForUpdate(
          tx,
          conferenceId,
          participantId,
        );
        if (!current) throw AppException.notFound('The participant');
        if (current.payment !== 'paid') {
          throw AppException.businessRule(
            'Record the fee as Paid before uploading its receipt.',
          );
        }
        stored = await this.receipts.store(file, (id, ext) =>
          storagePaths.participantReceipt(conferenceId, participantId, id, ext),
        );
        const row = await this.participants.update(tx, participantId, {
          ...stored,
          updatedBy: user.id,
        });
        await this.audit.record(
          {
            action: 'participant.receipt_uploaded',
            actorId: user.id,
            entityType: 'conference_participant',
            entityId: participantId,
            client,
            data: {
              conferenceId,
              name: row.name,
              fileName: stored.receiptName,
              replaced: current.receiptName,
            },
          },
          tx,
        );
        return toParticipant(row, conference, await this.paperOf(tx, row));
      });
    } catch (error) {
      await this.receipts.discard(stored);
      throw error;
    }
  }

  /** Takes the receipt off (the file stays in storage). */
  async removeReceipt(
    user: AuthUser,
    conferenceId: string,
    participantId: string,
    client: ClientInfo,
  ): Promise<ParticipantResponse> {
    return this.database.transaction(async (tx) => {
      const conference = await this.requireChair(tx, user, conferenceId);
      const current = await this.participants.findForUpdate(
        tx,
        conferenceId,
        participantId,
      );
      if (!current) throw AppException.notFound('The participant');
      if (!current.receiptPath) throw AppException.notFound('The receipt');
      const row = await this.participants.update(tx, participantId, {
        ...NO_RECEIPT,
        updatedBy: user.id,
      });
      await this.audit.record(
        {
          action: 'participant.receipt_removed',
          actorId: user.id,
          entityType: 'conference_participant',
          entityId: participantId,
          client,
          data: {
            conferenceId,
            name: row.name,
            fileName: current.receiptName,
          },
        },
        tx,
      );
      return toParticipant(row, conference, await this.paperOf(tx, row));
    });
  }

  async downloadReceipt(
    user: AuthUser,
    conferenceId: string,
    participantId: string,
  ): Promise<ReceiptFile> {
    const db = this.database.db;
    await this.requireChair(db, user, conferenceId);
    const row = await this.submissions.participant(db, participantId);
    if (!row || row.conferenceId !== conferenceId) {
      throw AppException.notFound('The participant');
    }
    return this.receipts.read(row);
  }

  /** The conference (its acronym and currency), for one of its chairs. */
  async requireChair(
    executor: Executor,
    user: AuthUser,
    conferenceId: string,
  ): Promise<ConferenceInfo> {
    const access = await this.access.requireConference(
      user,
      conferenceId,
      executor,
    );
    if (!rules.canManageParticipants(access)) {
      throw AppException.forbidden(
        'Only a chair of this conference can manage its participants.',
      );
    }
    const conference = await this.submissions.conferenceInfo(
      executor,
      conferenceId,
    );
    if (!conference) throw AppException.notFound('The conference');
    return conference;
  }

  private async paperOf(
    executor: Executor,
    row: ParticipantRow,
  ): Promise<PaperRef | undefined> {
    return row.submissionId
      ? (
          await this.participants.papers(executor, row.conferenceId, [
            row.submissionId,
          ])
        )[0]
      : undefined;
  }

  private values(
    dto: SaveParticipantDto,
    paper: PaperRef | undefined,
    before: ParticipantRow | null,
  ) {
    const author = paper?.authors.find(
      (a) => a.email === dto.email.toLowerCase(),
    );
    return {
      category: dto.category,
      submissionId: dto.category === 'author' ? dto.submissionId : null,
      authorId: author?.id ?? null,
      registered: dto.registered,
      registeredOn: registeredOnOf(dto, before),
      name: dto.name,
      email: dto.email,
      affiliation: dto.affiliation ?? null,
      country: dto.country ?? null,
      attendance: dto.attendance ?? null,
      payment: dto.payment,
      amount: dto.amount ?? null,
      taxes:
        dto.payment === 'paid'
          ? (dto.taxes ?? []).map((t) => ({ name: t.name, rate: t.rate }))
          : [],
      currency: dto.currency ?? null,
      method: dto.method ?? null,
      paidOn: dto.paidOn ?? null,
      transactionRef: dto.transactionRef ?? null,
      payerName: dto.payerName ?? null,
      signatureId: dto.payment === 'paid' ? (dto.signatureId ?? null) : null,
      note: dto.note ?? null,
    };
  }

  /**
   * The rules of a record: an author comes with an accepted paper of this conference and the
   * other categories with none, the payment follows the payment rules, the signature is one of the
   * conference's, and the email isn't registered already (in the conference, or on that paper for
   * an author).
   */
  private async check(
    tx: Tx,
    conference: ConferenceInfo,
    dto: SaveParticipantDto,
    current: ParticipantRow | null,
  ): Promise<PaperRef | undefined> {
    let paper: PaperRef | undefined;
    if (dto.category === 'author') {
      if (!dto.submissionId) {
        throw AppException.validation('Choose the paper of this author.', [
          { field: 'submissionId', errors: ['required for an author'] },
        ]);
      }
      paper = (
        await this.participants.papers(tx, conference.id, [dto.submissionId])
      )[0];
      if (!paper) {
        throw AppException.validation('Choose a paper of this conference.', [
          { field: 'submissionId', errors: ['not a paper of this conference'] },
        ]);
      }
      // An author kept on a paper that stopped being accepted can still be edited.
      const samePaper = current?.submissionId === paper.id;
      if (
        !samePaper &&
        (paper.status === 'withdrawn' ||
          !ACCEPTED_OUTCOMES.includes(paper.outcome))
      ) {
        throw AppException.businessRule(
          'Authors can register for accepted papers only.',
        );
      }
    } else if (dto.submissionId) {
      throw AppException.validation('Only an author is linked to a paper.', [
        { field: 'submissionId', errors: ['only for authors'] },
      ]);
    }
    assertPayment(
      paymentProblems(
        {
          payment: dto.payment,
          amount: dto.amount ?? null,
          currency: dto.currency ?? null,
          method: dto.method ?? null,
          paidOn: dto.paidOn ?? null,
          transactionRef: dto.transactionRef ?? null,
          payerName: dto.payerName ?? null,
          taxes: dto.taxes ?? [],
        },
        conference.currency,
        todayUtc(),
      ),
    );
    const dateProblems = registeredOnProblems(
      dto.registered,
      dto.registered
        ? registeredOnOf(dto, current)
        : (dto.registeredOn ?? null),
      todayUtc(),
    );
    if (dateProblems.length > 0) {
      throw AppException.validation(dateProblems[0], [
        { field: 'registeredOn', errors: dateProblems },
      ]);
    }
    // A fee is recorded only for someone registered.
    if (dto.payment !== 'not_paid' && !dto.registered) {
      throw AppException.validation(
        'Mark them as Registered before recording a payment.',
        [
          {
            field: 'registered',
            errors: ['must be on for a Paid or Waived fee'],
          },
        ],
      );
    }
    if (
      dto.payment === 'paid' &&
      dto.signatureId &&
      !(await this.participants.signatureOf(tx, conference.id, dto.signatureId))
    ) {
      throw AppException.validation(
        'Choose a signature of this conference’s signature library.',
        [
          {
            field: 'signatureId',
            errors: ['not a signature of this conference'],
          },
        ],
      );
    }
    const taken = await this.participants.findByKey(
      tx,
      conference.id,
      dto.email,
      paper?.id ?? null,
    );
    if (taken && taken.id !== current?.id) {
      throw AppException.conflict(
        paper
          ? `${taken.email} already has a record as an author of ${paperId(conference.acronym, paper.paperNo)}.`
          : `${taken.email} is already registered as a participant.`,
      );
    }
    return paper;
  }
}
