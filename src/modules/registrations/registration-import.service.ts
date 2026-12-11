import { Injectable } from '@nestjs/common';
import { AuditService } from '../../core/audit/audit.service.js';
import type { AuthUser } from '../../core/auth/auth-user.js';
import { DatabaseService } from '../../core/database/database.service.js';
import type { Executor } from '../../core/database/database.types.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { NO_RECEIPT } from '../submissions/payment-receipts.service.js';
import {
  parseAmount,
  parseAttendance,
  parseCategory,
  parseYesNo,
  parseDate,
  parseMethod,
  parsePaperNo,
  parsePayment,
  parseTaxes,
  paymentProblems,
  registeredOnProblems,
  taxesText,
  todayUtc,
  type AttendanceMode,
  type ParticipantCategory,
  type PaymentValues,
} from '../submissions/payment.js';
import {
  ACCEPTED_OUTCOMES,
  paperId,
  paperPrefix,
} from '../submissions/submission.mapper.js';
import {
  SubmissionsRepository,
  type ConferenceInfo,
  type ParticipantRow,
} from '../submissions/submissions.repository.js';
import type {
  ImportChange,
  ImportKind,
  ImportRowResult,
  RegistrationImportDto,
  RegistrationImportResponse,
} from './dto/participant.dto.js';
import {
  ParticipantsRepository,
  type PaperRef,
} from './participants.repository.js';
import {
  CATEGORY_LABELS,
  ParticipantsService,
  participantAudit,
} from './participants.service.js';

const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

/** A cell as text ('' when empty). Numbers come as they are, e.g. an amount or a paper number. */
function cell(row: Record<string, unknown>, key: string): string {
  const value = row[key];
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

/** How a value looks in the preview's "from → to". */
function shown(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean')
    return String(value);
  return JSON.stringify(value);
}

/** The row's payment, or what's wrong with it. */
function readPayment(
  row: Record<string, unknown>,
  errors: string[],
): PaymentValues | null {
  const status = cell(row, 'payment');
  const payment = parsePayment(status);
  if (!status) errors.push('Payment is missing (Paid, Not paid or Waived).');
  else if (!payment)
    errors.push(
      `Payment "${status}" isn't known: use Paid, Not paid or Waived.`,
    );

  const amountText = cell(row, 'amount');
  const amount = amountText ? parseAmount(amountText) : null;
  if (amountText && amount === null)
    errors.push(`Amount "${amountText}" isn't a number.`);

  const methodText = cell(row, 'method');
  const method = methodText ? parseMethod(methodText) : null;
  if (methodText && !method)
    errors.push(
      `Method "${methodText}" isn't known: use Online or Offline (or Bank transfer, Card, Cash, Other).`,
    );

  const dateText = cell(row, 'paidOn');
  const paidOn = dateText ? parseDate(dateText) : null;
  if (dateText && !paidOn)
    errors.push(
      `Payment date "${dateText}" isn't a date: use YYYY-MM-DD or DD/MM/YYYY.`,
    );

  const currencyText = cell(row, 'currency').toUpperCase();
  const currency = currencyText || null;
  if (currency && !/^[A-Z]{3}$/.test(currency))
    errors.push(
      `Currency "${currencyText}" isn't a 3-letter code (e.g. USD, INR).`,
    );
  // Taxes: "GST 18%; VAT 5%". A sheet without the column keeps what was recorded (undefined here).
  let taxes: PaymentValues['taxes'];
  if ('taxes' in row) {
    const taxText = cell(row, 'taxes');
    const read = parseTaxes(taxText);
    if (read === null)
      errors.push(
        `Taxes "${taxText}" can't be read: write each as a name and a rate, e.g. "GST 18%; VAT 5%".`,
      );
    else taxes = read;
  }
  const transactionRef = cell(row, 'transactionRef') || null;
  const payerName = cell(row, 'payerName') || null;
  if ((transactionRef?.length ?? 0) > 200)
    errors.push('Transaction ID is longer than 200 characters.');
  if ((payerName?.length ?? 0) > 200)
    errors.push('Payer name is longer than 200 characters.');
  if (!payment) return null;
  return {
    payment,
    amount,
    ...(taxes ? { taxes } : {}),
    currency,
    method: method ?? null,
    paidOn,
    transactionRef,
    payerName,
  };
}

const PAYMENT_FIELDS = [
  'registered',
  'registeredOn',
  'payment',
  'amount',
  'currency',
  'method',
  'paidOn',
  'transactionRef',
  'payerName',
] as const;

/** The fields that change from `before` to `after` (only the keys `after` has). */
function changesOf(
  before: Record<string, unknown> | null,
  after: Record<string, unknown>,
): ImportChange[] {
  return Object.entries(after).flatMap(([field, to]) => {
    const from = before ? before[field] : null;
    return shown(from) === shown(to)
      ? []
      : [{ field, from: shown(from), to: shown(to) }];
  });
}

interface ParticipantPlan {
  result: ImportRowResult;
  paper?: PaperRef;
  before?: ParticipantRow;
  values?: {
    category: ParticipantCategory;
    submissionId: string | null;
    authorId: string | null;
    registered: boolean;
    name: string;
    email: string;
    affiliation: string | null;
    country: string | null;
    attendance: AttendanceMode | null;
    note: string | null;
  } & PaymentValues;
}

/**
 * Registration payments from a sheet: first a preview (every row checked and compared with what's
 * recorded), then saved all at once, only when no row has an error.
 *
 * Rows are matched by email, and by paper ID too for authors (each author of a paper has their own
 * record). A row sets the payment; the other details change only where a cell has a value. The
 * "papers" sheet is the same, with Author as the category when the sheet has none.
 * A fee that becomes Paid gets its receipt number.
 */
@Injectable()
export class RegistrationImportService {
  constructor(
    private readonly database: DatabaseService,
    private readonly participantsService: ParticipantsService,
    private readonly participants: ParticipantsRepository,
    private readonly submissions: SubmissionsRepository,
    private readonly audit: AuditService,
  ) {}

  async run(
    user: AuthUser,
    conferenceId: string,
    dto: RegistrationImportDto,
    client: ClientInfo,
  ): Promise<RegistrationImportResponse> {
    if (!dto.apply) {
      const db = this.database.db;
      const conference = await this.participantsService.requireChair(
        db,
        user,
        conferenceId,
      );
      return this.respond(
        dto.kind,
        false,
        (await this.plan(db, conference, dto)).map((p) => p.result),
      );
    }
    return this.database.transaction(async (tx) => {
      const conference = await this.participantsService.requireChair(
        tx,
        user,
        conferenceId,
      );
      const plans = await this.plan(tx, conference, dto);
      const results = plans.map((p) => p.result);
      if (results.some((r) => r.status === 'error')) {
        return this.respond(dto.kind, false, results);
      }
      const today = todayUtc();
      for (const plan of plans) {
        if (plan.result.status === 'unchanged' || !plan.values) continue;
        const p = plan;
        const v = p.values!;
        const receiptNo =
          v.payment === 'paid' && !p.before?.receiptNo
            ? await this.participants.nextReceiptNo(tx, conferenceId)
            : undefined;
        if (p.before) {
          const receiptRemoved =
            v.payment !== 'paid' && Boolean(p.before.receiptPath);
          const row = await this.participants.update(tx, p.before.id, {
            ...v,
            ...(receiptNo ? { receiptNo } : {}),
            ...(receiptRemoved ? NO_RECEIPT : {}),
            updatedBy: user.id,
          });
          await this.audit.record(
            {
              action: 'participant.updated',
              actorId: user.id,
              entityType: 'conference_participant',
              entityId: row.id,
              client,
              data: {
                source: 'import',
                ...participantAudit(row, conference, p.paper),
                before: participantAudit(p.before, conference, p.paper),
                ...(receiptRemoved ? { receiptRemoved: true } : {}),
              },
            },
            tx,
          );
        } else {
          const row = await this.participants.insert(tx, {
            conferenceId,
            ...v,
            ...(receiptNo ? { receiptNo } : {}),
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
              data: {
                source: 'import',
                ...participantAudit(row, conference, p.paper),
              },
            },
            tx,
          );
        }
      }
      const response = this.respond(dto.kind, true, results);
      await this.audit.record(
        {
          action: 'conference.registrations_imported',
          actorId: user.id,
          entityType: 'conference',
          entityId: conferenceId,
          client,
          data: {
            kind: dto.kind,
            new: response.counts.new,
            update: response.counts.update,
            unchanged: response.counts.unchanged,
            error: response.counts.error,
            on: today,
          },
        },
        tx,
      );
      return response;
    });
  }

  private respond(
    kind: ImportKind,
    applied: boolean,
    rows: ImportRowResult[],
  ): RegistrationImportResponse {
    const counts = { new: 0, update: 0, unchanged: 0, error: 0 };
    for (const r of rows) counts[r.status] += 1;
    return { kind, applied, counts, rows };
  }

  private async plan(
    executor: Executor,
    conference: ConferenceInfo,
    dto: RegistrationImportDto,
  ): Promise<ParticipantPlan[]> {
    const papers = await this.participants.papers(executor, conference.id);
    return this.planParticipants(
      executor,
      conference,
      papers,
      dto.rows,
      dto.kind === 'papers' ? 'author' : undefined,
    );
  }

  private async planParticipants(
    executor: Executor,
    conference: ConferenceInfo,
    papers: PaperRef[],
    rows: Record<string, unknown>[],
    defaultCategory?: ParticipantCategory,
  ): Promise<ParticipantPlan[]> {
    const prefix = paperPrefix(conference.acronym);
    const byNo = new Map(papers.map((p) => [p.paperNo, p]));
    const existing = await this.participants.list(executor, conference.id);
    const keyOf = (email: string, submissionId: string | null) =>
      `${email.toLowerCase()}|${submissionId ?? ''}`;
    const byKey = new Map(
      existing.map((p) => [keyOf(p.email, p.submissionId), p]),
    );
    const seen = new Map<string, number>();
    const today = todayUtc();
    return rows.map((row, i) => {
      const rowNo = rowNumber(row, i);
      const errors: string[] = [];
      const warnings: string[] = [];

      const categoryText = cell(row, 'category');
      const category = categoryText
        ? parseCategory(categoryText)
        : defaultCategory;
      if (!categoryText && !category)
        errors.push('Category is missing (Author, Standard or Student).');
      else if (!category)
        errors.push(
          `Category "${categoryText}" isn't known: use Author, Standard or Student.`,
        );

      const email = cell(row, 'email');
      if (!email) errors.push('Email is missing.');
      else if (!EMAIL.test(email) || email.length > 320)
        errors.push(`Email "${email}" isn't a valid address.`);

      let paper: PaperRef | undefined;
      const idText = cell(row, 'paperId');
      if (category === 'author') {
        const no = idText ? parsePaperNo(idText, prefix) : null;
        paper = no === null ? undefined : byNo.get(no);
        if (!idText) errors.push('Paper ID is missing (needed for an author).');
        else if (no === null)
          errors.push(
            `Paper ID "${idText}" isn't one of this conference's (e.g. ${prefix}-12 or 12).`,
          );
        else if (!paper) errors.push(`There is no paper ${prefix}-${no}.`);
      } else if (category && idText) {
        errors.push(
          'Only an Author is linked to a paper: clear the paper ID or change the category.',
        );
      }

      const before =
        email && category
          ? byKey.get(keyOf(email, paper?.id ?? null))
          : undefined;
      if (
        paper &&
        paper.id !== before?.submissionId &&
        (paper.status === 'withdrawn' ||
          !ACCEPTED_OUTCOMES.includes(paper.outcome))
      ) {
        errors.push(
          `${paperId(conference.acronym, paper.paperNo)} is not an accepted paper.`,
        );
      }
      const author =
        paper && email
          ? paper.authors.find((a) => a.email === email.toLowerCase())
          : undefined;
      if (paper && email && !author)
        warnings.push(
          `${email} is not on the author list of ${paperId(conference.acronym, paper.paperNo)}.`,
        );

      const name = cell(row, 'name');
      if (!name && !before && !author) errors.push('Name is missing.');
      const text = (key: string, label: string, max: number) => {
        const value = cell(row, key);
        if (value.length > max)
          errors.push(`${label} is longer than ${max} characters.`);
        return value || null;
      };
      if (name.length > 200) errors.push('Name is longer than 200 characters.');
      const affiliation = text('affiliation', 'Affiliation', 300);
      const country = text('country', 'Country', 100);
      const note = text('note', 'Note', 1000);
      const attendanceText = cell(row, 'attendance');
      const attendance = attendanceText
        ? parseAttendance(attendanceText)
        : undefined;
      if (attendanceText && !attendance)
        errors.push(
          `Attendance "${attendanceText}" isn't known: use Physical or Virtual.`,
        );

      const registeredText = cell(row, 'registered');
      const registeredCell = registeredText
        ? parseYesNo(registeredText)
        : undefined;
      if (registeredText && registeredCell === undefined)
        errors.push(
          `Registered "${registeredText}" isn't known: use Yes or No.`,
        );

      const payment = readPayment(row, errors);
      // A sheet without a Taxes column keeps the taxes recorded (while the fee stays Paid).
      if (payment && payment.taxes === undefined)
        payment.taxes =
          payment.payment === 'paid' && before?.payment === 'paid'
            ? before.taxes
            : [];
      const registeredOnText = cell(row, 'registeredOn');
      const registeredOnCell = registeredOnText
        ? parseDate(registeredOnText)
        : null;
      if (registeredOnText && !registeredOnCell)
        errors.push(
          `Registered on "${registeredOnText}" isn't a date: use YYYY-MM-DD or DD/MM/YYYY.`,
        );
      if (payment) {
        for (const p of paymentProblems(payment, conference.currency, today))
          errors.push(...p.errors.map((e) => `${fieldLabel(p.field)}: ${e}`));
        // A fee is recorded only for someone registered.
        if (registeredCell === false && payment.payment !== 'not_paid')
          errors.push('Registered is No, so the payment must be Not paid.');
      }

      const key = paper
        ? `${email} · ${paperId(conference.acronym, paper.paperNo)}`
        : email;
      if (email && category) {
        const k = keyOf(email, paper?.id ?? null);
        const first = seen.get(k);
        if (first !== undefined) errors.push(`Already in row ${first}.`);
        else seen.set(k, rowNo);
      }

      const result: ImportRowResult = {
        row: rowNo,
        status: 'error',
        key: key || `Row ${rowNo}`,
        label: name || before?.name || author?.name || '',
        changes: [],
        errors,
        warnings,
      };
      if (errors.length > 0 || !category || !payment) return { result };

      const registered =
        payment.payment !== 'not_paid' ||
        (registeredCell ?? before?.registered ?? false);
      const registeredOn = registered
        ? (registeredOnCell ?? before?.registeredOn ?? today)
        : null;
      for (const e of registeredOnProblems(
        registered,
        registeredOnCell ?? registeredOn,
        today,
      ))
        errors.push(`Registered on: ${e}`);
      if (errors.length > 0) return { result };

      const values = {
        category,
        submissionId: paper?.id ?? null,
        authorId: author?.id ?? before?.authorId ?? null,
        // A paid or waived fee means registered; otherwise the sheet's Yes / No, else what was recorded.
        registered,
        registeredOn,
        name: name || before?.name || author!.name,
        email: before && !name ? before.email : email,
        affiliation: affiliation ?? before?.affiliation ?? null,
        country: country ?? before?.country ?? null,
        attendance: attendance ?? before?.attendance ?? null,
        note: note ?? before?.note ?? null,
        ...payment,
        taxes: payment.taxes ?? [],
      };
      const compared: Record<string, unknown> = {
        category: CATEGORY_LABELS[values.category],
        name: values.name,
        affiliation: values.affiliation,
        country: values.country,
        attendance: values.attendance,
        note: values.note,
      };
      for (const f of PAYMENT_FIELDS) compared[f] = values[f];
      compared.taxes = taxesText(values.taxes) || null;
      result.changes = changesOf(
        before
          ? {
              ...before,
              category: CATEGORY_LABELS[before.category],
              taxes: taxesText(before.taxes) || null,
            }
          : null,
        compared,
      );
      result.status = !before
        ? 'new'
        : result.changes.length === 0
          ? 'unchanged'
          : 'update';
      if (before?.receiptPath && payment.payment !== 'paid')
        warnings.push('Their receipt will be removed (no longer paid).');
      return { result, paper, before, values };
    });
  }
}

/** The row number the chair sees: the one the app sent, else the sheet's (headers on row 1). */
function rowNumber(row: Record<string, unknown>, index: number): number {
  const sent = row.row;
  return typeof sent === 'number' && Number.isInteger(sent) && sent > 0
    ? sent
    : index + 2;
}

const FIELD_LABELS: Record<string, string> = {
  amount: 'Amount',
  currency: 'Currency',
  method: 'Method',
  paidOn: 'Payment date',
  transactionRef: 'Transaction ID',
  payerName: 'Payer name',
  taxes: 'Taxes',
};
const fieldLabel = (field: string) => FIELD_LABELS[field] ?? field;
