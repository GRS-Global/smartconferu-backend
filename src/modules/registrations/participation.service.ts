import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { AuditService } from '../../core/audit/audit.service.js';
import type { AuthUser } from '../../core/auth/auth-user.js';
import { DatabaseService } from '../../core/database/database.service.js';
import type { Executor } from '../../core/database/database.types.js';
import { AppException } from '../../core/errors/app.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { AccessService } from '../../core/rbac/access.service.js';
import { FileStorage } from '../../core/storage/file-storage.js';
import { storagePaths } from '../../core/storage/storage-paths.js';
import {
  isDate,
  receiptContentType,
  receiptType,
} from '../submissions/payment.js';
import type { ReceiptFile } from '../submissions/payment-receipts.service.js';
import {
  ACCEPTED_OUTCOMES,
  isOwnRecord,
  paperId,
} from '../submissions/submission.mapper.js';
import {
  SubmissionsRepository,
  type PaperBundle,
} from '../submissions/submissions.repository.js';
import type {
  ParticipationAnswers,
  ParticipationResponse,
  SaveParticipationDto,
} from './dto/receipt.dto.js';
import { ParticipantsService } from './participants.service.js';
import {
  ReceiptsRepository,
  type ParticipationFormRow,
} from './receipts.repository.js';

/** A photograph as Multer hands it over. */
export interface PhotoUpload {
  originalname: string;
  size: number;
  buffer: Buffer;
}

export const MAX_PHOTO_BYTES = 25 * 1024 * 1024;

export function answersOf(form: ParticipationFormRow): ParticipationAnswers {
  return {
    mode: form.mode,
    conferenceDate: form.conferenceDate,
    fullName: form.fullName,
    email: form.email,
    organization: form.organization,
    designation: form.designation,
    country: form.country,
    contactNumber: form.contactNumber,
    receiptName: form.receiptName,
    travellingFrom: form.travellingFrom,
    photoName: form.photoName,
    photoSize: form.photoSize,
    submittedAt: form.createdAt.toISOString(),
    updatedAt: form.updatedAt.toISOString(),
  };
}

/**
 * The participation form: once the chair opened it, an author whose own fee is Paid or Waived
 * fills it in on their paper page to confirm their seat (and may change it later). It sets the
 * author's attendance and the name printed on their receipt. Chairs read every form.
 */
@Injectable()
export class ParticipationService {
  constructor(
    private readonly database: DatabaseService,
    private readonly submissions: SubmissionsRepository,
    private readonly receipts: ReceiptsRepository,
    private readonly participants: ParticipantsService,
    private readonly access: AccessService,
    private readonly storage: FileStorage,
    private readonly audit: AuditService,
  ) {}

  async get(
    user: AuthUser,
    submissionId: string,
  ): Promise<ParticipationResponse> {
    return this.stateOf(this.database.db, user, submissionId);
  }

  async save(
    user: AuthUser,
    submissionId: string,
    dto: SaveParticipationDto,
    photo: PhotoUpload | undefined,
    client: ClientInfo,
  ): Promise<ParticipationResponse> {
    let storedPhoto: string | undefined;
    try {
      return await this.database.transaction(async (tx) => {
        const state = await this.stateOf(tx, user, submissionId);
        if (!state.canFill || !state.participantId) {
          throw AppException.businessRule(
            state.reason ?? 'You can’t fill in the participation form.',
          );
        }
        const participantId = state.participantId;
        const record = (await this.receipts.participant(tx, participantId))!;
        const problems: { field: string; errors: string[] }[] = [];
        if (!isDate(dto.conferenceDate)) {
          problems.push({
            field: 'conferenceDate',
            errors: ['Choose the conference date.'],
          });
        } else if (
          (state.startDate && dto.conferenceDate < state.startDate) ||
          (state.endDate && dto.conferenceDate > state.endDate)
        ) {
          problems.push({
            field: 'conferenceDate',
            errors: ['Choose one of the conference’s dates.'],
          });
        }
        if (dto.mode === 'physical' && !dto.travellingFrom) {
          problems.push({
            field: 'travellingFrom',
            errors: ['Enter where you are travelling from.'],
          });
        }
        const before = await this.receipts.form(tx, participantId);
        if (!photo && !before) {
          problems.push({
            field: 'photo',
            errors: ['Upload your photograph.'],
          });
        }
        if (problems.length > 0) {
          throw AppException.validation(problems[0].errors[0], problems);
        }
        let photoValues = before
          ? {
              photoPath: before.photoPath,
              photoName: before.photoName,
              photoSize: before.photoSize,
            }
          : undefined;
        if (photo) {
          const stored = await this.storePhoto(
            record.conferenceId,
            participantId,
            photo,
          );
          storedPhoto = stored.photoPath;
          photoValues = stored;
        }
        const form = await this.receipts.saveForm(tx, participantId, {
          mode: dto.mode,
          conferenceDate: dto.conferenceDate,
          fullName: dto.fullName,
          email: dto.email,
          organization: dto.organization,
          designation: dto.designation,
          country: dto.country,
          contactNumber: dto.contactNumber,
          receiptName: dto.receiptName,
          travellingFrom: dto.mode === 'physical' ? dto.travellingFrom : null,
          ...photoValues!,
          submittedBy: user.id,
        });
        // The form says how they attend.
        await this.receipts.setAttendance(tx, participantId, dto.mode);
        await this.audit.record(
          {
            action: before
              ? 'participation.updated'
              : 'participation.submitted',
            actorId: user.id,
            entityType: 'conference_participant',
            entityId: participantId,
            client,
            data: {
              conferenceId: record.conferenceId,
              paperId: state.paperId,
              name: form.fullName,
              mode: form.mode,
              conferenceDate: form.conferenceDate,
            },
          },
          tx,
        );
        return Object.assign({}, state, { form: answersOf(form) });
      });
    } catch (error) {
      if (storedPhoto) {
        await this.storage.delete(storedPhoto).catch(() => undefined);
      }
      throw error;
    }
  }

  /** The author's own photograph. */
  async ownPhoto(user: AuthUser, submissionId: string): Promise<ReceiptFile> {
    const db = this.database.db;
    const state = await this.stateOf(db, user, submissionId);
    const form = state.participantId
      ? await this.receipts.form(db, state.participantId)
      : undefined;
    if (!form) throw AppException.notFound('The photograph');
    return this.readPhoto(form);
  }

  /** A participation form, for a chair of the conference (null: not filled in yet). */
  async forChair(
    user: AuthUser,
    conferenceId: string,
    participantId: string,
  ): Promise<ParticipationAnswers | null> {
    const db = this.database.db;
    await this.participants.requireChair(db, user, conferenceId);
    const row = await this.receipts.participant(db, participantId);
    if (!row || row.conferenceId !== conferenceId) {
      throw AppException.notFound('The participant');
    }
    const form = await this.receipts.form(db, participantId);
    return form ? answersOf(form) : null;
  }

  async photoForChair(
    user: AuthUser,
    conferenceId: string,
    participantId: string,
  ): Promise<ReceiptFile> {
    const db = this.database.db;
    await this.participants.requireChair(db, user, conferenceId);
    const row = await this.receipts.participant(db, participantId);
    const form =
      row && row.conferenceId === conferenceId
        ? await this.receipts.form(db, participantId)
        : undefined;
    if (!form) throw AppException.notFound('The photograph');
    return this.readPhoto(form);
  }

  /**
   * Where the user stands with the form of this paper: their own record on it (an author line
   * linked to their account), whether the form is open and their fee lets them fill it in.
   */
  private async stateOf(
    executor: Executor,
    user: AuthUser,
    submissionId: string,
  ): Promise<ParticipationResponse> {
    // 404 for someone who may not see the paper.
    await this.access.requireSubmission(user, submissionId, executor);
    const bundle = await this.submissions.bundle(executor, submissionId);
    if (!bundle) throw AppException.notFound('The paper');
    const { submission: s, authors } = bundle;
    const conference = (await this.receipts.conference(
      executor,
      s.conferenceId,
    ))!;
    const settings = await this.receipts.settings(executor, s.conferenceId);
    const open = settings?.participationFormOpen ?? false;
    const mine = authors.find((a) => a.userId === user.id);
    const record = bundle.participants.find((p) =>
      isOwnRecord(p, authors, user.id),
    );
    const form = record
      ? await this.receipts.form(executor, record.id)
      : undefined;
    const accepted =
      s.status !== 'withdrawn' &&
      s.notifiedOutcome !== null &&
      ACCEPTED_OUTCOMES.includes(s.notifiedOutcome);
    const reason = this.reasonNotToFill(open, accepted, !!mine, record);
    return {
      open,
      canFill: reason === null,
      reason,
      participantId: record?.id ?? null,
      paperId: paperId(conference.acronym, s.paperNo),
      paperTitle: s.title,
      conferenceYear: conference.startDate
        ? Number(conference.startDate.slice(0, 4))
        : null,
      startDate: conference.startDate,
      endDate: conference.endDate,
      prefill: {
        fullName: mine?.name ?? record?.name ?? '',
        email: mine?.email ?? record?.email ?? '',
        organization: mine?.affiliation ?? record?.affiliation ?? null,
        country: mine?.country ?? record?.country ?? null,
        receiptName: record?.payerName ?? mine?.name ?? null,
      },
      form: form ? answersOf(form) : null,
    };
  }

  private reasonNotToFill(
    open: boolean,
    accepted: boolean,
    isAuthor: boolean,
    record: PaperBundle['participants'][number] | undefined,
  ): string | null {
    if (!isAuthor) return 'Only the paper’s authors fill in this form.';
    if (!accepted) return 'The form is for accepted papers.';
    if (!open)
      return 'The organisers haven’t opened the participation form yet.';
    if (!record || (record.payment !== 'paid' && record.payment !== 'waived'))
      return 'The form opens once your registration fee is recorded as paid.';
    return null;
  }

  private async storePhoto(
    conferenceId: string,
    participantId: string,
    photo: PhotoUpload,
  ) {
    if (photo.size === 0) {
      throw AppException.validation('Upload your photograph.');
    }
    if (photo.size > MAX_PHOTO_BYTES) {
      throw AppException.validation(
        'That photograph is too large: at most 25 MB.',
      );
    }
    const type = receiptType(photo.originalname, photo.buffer);
    if (!type || type.mime === 'application/pdf') {
      throw AppException.validation(
        'The photograph must be a JPG, PNG or WebP picture.',
      );
    }
    const key = storagePaths.participationPhoto(
      conferenceId,
      participantId,
      randomUUID(),
      type.ext,
    );
    await this.storage.put(key, photo.buffer, type.mime);
    return {
      photoPath: key,
      photoName: photo.originalname.slice(-200) || `photo.${type.ext}`,
      photoSize: photo.size,
    };
  }

  private async readPhoto(form: ParticipationFormRow): Promise<ReceiptFile> {
    return {
      data: await this.storage.get(form.photoPath),
      fileName: form.photoName,
      contentType: receiptContentType(form.photoPath),
    };
  }
}
