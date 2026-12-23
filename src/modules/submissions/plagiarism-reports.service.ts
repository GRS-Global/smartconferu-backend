import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env.js';
import type { AuthUser } from '../../core/auth/auth-user.js';
import { DatabaseService } from '../../core/database/database.service.js';
import { AppException } from '../../core/errors/app.exception.js';
import * as rules from '../../core/rbac/access-rules.js';
import { AccessService } from '../../core/rbac/access.service.js';
import { FileStorage } from '../../core/storage/file-storage.js';
import { storagePaths } from '../../core/storage/storage-paths.js';
import { eq } from 'drizzle-orm';
import { submissions } from '../../core/database/schema/index.js';
import type {
  PaperReportFilesResponse,
  PlagiarismReportsResponse,
} from './dto/screening.dto.js';
import {
  type ScreeningRecord,
  screeningReportFiles,
} from './submission-emails.service.js';
import { Logger } from '@nestjs/common';
import {
  type ReportKind,
  type ReportReading,
  inspectReportPdf,
  readReportPdf,
} from './screening/ithenticate-report.js';
import { SubmissionsRepository } from './submissions.repository.js';

export interface UploadedReport {
  originalname: string;
  size: number;
  buffer: Buffer;
}

const MAX_FILES = 2;

/** "SmartCom 2027" -> "smartcom": the first word of the acronym, lower case, letters and digits only, without the digits at its end (the year). */
export const reportTag = (acronym: string): string =>
  acronym
    .trim()
    .split(/\s+/)[0]
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '')
    .replace(/\d+$/, '') || 'conf';

/** The name a report is kept (and downloaded) under: smartcom_800_plagiarism_similarity_report.pdf, smartcom_800_plagiarism_ai_report.pdf; anything else keeps its own name. */
export function reportName(
  kind: ReportKind,
  acronym: string,
  paperNo: number,
  original: string,
): string {
  if (kind === 'similarity') {
    return `${reportTag(acronym)}_${paperNo}_plagiarism_similarity_report.pdf`;
  }
  if (kind === 'ai') {
    return `${reportTag(acronym)}_${paperNo}_plagiarism_ai_report.pdf`;
  }
  const base = original
    .replace(/[^A-Za-z0-9._ -]+/g, '_')
    .replace(/\.pdf$/i, '')
    .trim();
  return `${base || 'report'}.pdf`;
}

/**
 * The plagiarism step: the chair sends the iThenticate reports (the similarity report and the AI report, in
 * either order, one or both). Each PDF is read (its text tells which report it is and its percentage), stored,
 * and named after the paper; the page then fills the two percentages into the paper's row.
 */
@Injectable()
export class PlagiarismReportsService {
  private readonly maxBytes: number;
  private readonly logger = new Logger(PlagiarismReportsService.name);

  constructor(
    private readonly database: DatabaseService,
    private readonly submissions: SubmissionsRepository,
    private readonly access: AccessService,
    private readonly storage: FileStorage,
    config: ConfigService<Env, true>,
  ) {
    this.maxBytes = config.get('MAX_UPLOAD_MB', { infer: true }) * 1024 * 1024;
  }

  /**
   * The plagiarism reports kept with a paper (the newest version that has any), for the review screens: the
   * conference's chairs, and the paper's assigned reviewers (a report holds the paper's own text, like the paper file they already read).
   */
  async listForReview(
    user: AuthUser,
    submissionId: string,
  ): Promise<PaperReportFilesResponse> {
    const db = this.database.db;
    const access = await this.access.requireSubmission(user, submissionId, db);
    const reviewerOk = rules.isAssignedReviewer(access);
    if (!rules.isChair(access.conference) && !reviewerOk) {
      throw AppException.forbidden(
        'Only a chair or an assigned reviewer can see the plagiarism reports.',
      );
    }
    const [row] = await db
      .select({ screening: submissions.screening })
      .from(submissions)
      .where(eq(submissions.id, submissionId));
    const byVersion = Object.entries(
      (row?.screening ?? {}) as Record<string, ScreeningRecord>,
    ).sort(([a], [b]) => Number(b) - Number(a));
    for (const [, record] of byVersion) {
      if (!record || typeof record !== 'object') continue;
      const files = screeningReportFiles(record);
      if (!files.length) continue;
      return {
        reports: files.map((f) => ({
          fileName: f.fileName,
          path: f.path,
          kind: /similarity/i.test(f.fileName)
            ? 'similarity'
            : /(^|[_\W])ai([_\W]|$)/i.test(f.fileName)
              ? 'ai'
              : 'other',
        })),
      };
    }
    return { reports: [] };
  }

  /**
   * Reads reports that were stored earlier (uploaded before the percentages were read, or a reading that failed):
   * nothing is stored again, the figures come back for the page to put in the paper's row.
   */
  async readStored(
    user: AuthUser,
    submissionId: string,
    paths: readonly string[],
  ): Promise<PlagiarismReportsResponse> {
    const db = this.database.db;
    const access = await this.access.requireSubmission(user, submissionId, db);
    if (!rules.isChair(access.conference)) {
      throw AppException.forbidden(
        'Only a chair of this conference can read plagiarism reports.',
      );
    }
    const folder = storagePaths.paperFolder(
      access.conference.conferenceId,
      submissionId,
    );
    const out: PlagiarismReportsResponse['reports'] = [];
    for (const path of paths.slice(0, MAX_FILES)) {
      if (!path.startsWith(folder) || path.includes('..')) {
        throw AppException.validation(
          'That file is not a report of this paper.',
        );
      }
      let reading: ReportReading | null = null;
      let problem = '';
      try {
        reading = await readReportPdf(
          new Uint8Array(await this.storage.get(path)),
        );
      } catch (error) {
        this.logger.warn(
          { err: error, path },
          'Stored report could not be read',
        );
        problem =
          "This file can't be opened: it is damaged, empty or a scanned picture. Upload the report again.";
      }
      const kind = reading?.kind ?? 'unknown';
      out.push({
        originalName: path.split('/').pop() ?? path,
        name: '',
        path,
        kind,
        percent: reading?.percent ?? null,
        display: reading?.display ?? '',
        paraphrased: reading?.paraphrased ?? null,
        paraphrasedDisplay: reading?.paraphrasedDisplay ?? '',
        note:
          problem ||
          (kind === 'unknown'
            ? 'This PDF does not look like an iThenticate similarity or AI report.'
            : !reading?.display
              ? 'The percentage could not be found in this report.'
              : ''),
      });
    }
    return { reports: out };
  }

  async process(
    user: AuthUser,
    submissionId: string,
    files: readonly UploadedReport[],
  ): Promise<PlagiarismReportsResponse> {
    const db = this.database.db;
    const access = await this.access.requireSubmission(user, submissionId, db);
    if (!rules.isChair(access.conference)) {
      throw AppException.forbidden(
        'Only a chair of this conference can upload plagiarism reports.',
      );
    }
    if (files.length === 0) {
      throw AppException.validation('Choose the report to upload.');
    }
    if (files.length > MAX_FILES) {
      throw AppException.validation(
        `Upload at most ${MAX_FILES} report files at a time.`,
      );
    }
    for (const f of files) {
      if (
        f.size === 0 ||
        f.buffer.subarray(0, 5).toString('latin1') !== '%PDF-'
      ) {
        throw AppException.validation(
          `"${f.originalname}" is not a PDF file. Upload the report as a PDF.`,
        );
      }
      if (f.size > this.maxBytes) {
        throw AppException.validation(
          `"${f.originalname}" is too large (limit ${Math.round(this.maxBytes / 1024 / 1024)} MB).`,
        );
      }
    }
    const bundle = await this.submissions.bundle(db, submissionId);
    const info = bundle
      ? await this.submissions.conferenceInfo(
          db,
          bundle.submission.conferenceId,
        )
      : undefined;
    if (!bundle || !info) {
      throw AppException.notFound('The paper');
    }
    const paper = bundle.submission;

    // The reports are read together (each only for its first pages), so two files cost about one.
    // A report that cannot be opened, or is blank, is refused before anything is stored: the chair is told which file and what to do.
    const inspected = await Promise.all(
      files.map(async (f) => {
        try {
          return {
            ...(await inspectReportPdf(new Uint8Array(f.buffer))),
            damaged: false,
          };
        } catch (error) {
          this.logger.warn(
            { err: error, file: f.originalname },
            'Report PDF could not be opened',
          );
          return { reading: null, blank: false, damaged: true };
        }
      }),
    );
    const refused = files.flatMap((f, i) => {
      if (inspected[i].damaged) {
        return [
          `"${f.originalname}" can't be opened: the file is damaged or incomplete.`,
        ];
      }
      if (inspected[i].blank) {
        return [
          `"${f.originalname}" is blank: there is no text in it (an empty PDF or a scanned picture).`,
        ];
      }
      return [];
    });
    if (refused.length > 0) {
      throw AppException.validation(
        `${refused.join(' ')} Nothing was uploaded. Download the report again from iThenticate and upload the new file.`,
      );
    }
    const readings: Array<{ reading: ReportReading | null; problem: string }> =
      inspected.map((r) => ({ reading: r.reading, problem: '' }));

    const used = new Set<string>();
    const out: PlagiarismReportsResponse['reports'] = [];
    for (const [i, f] of files.entries()) {
      const { reading, problem } = readings[i];
      const kind = reading?.kind ?? 'unknown';
      let name = reportName(kind, info.acronym, paper.paperNo, f.originalname);
      // Two reports of one kind in the same go keep apart: smartcom_800_plagiarism_similarity_report_2.pdf.
      const stem = name.replace(/.pdf$/i, '');
      for (let n = 2; used.has(name); n++) {
        name = `${stem}_${n}.pdf`;
      }
      used.add(name);
      const path = storagePaths.plagiarismReport(
        paper.conferenceId,
        submissionId,
        randomUUID(),
      );
      await this.storage.put(path, f.buffer, 'application/pdf');
      out.push({
        originalName: f.originalname,
        name,
        path,
        kind,
        percent: reading?.percent ?? null,
        display: reading?.display ?? '',
        paraphrased: reading?.paraphrased ?? null,
        paraphrasedDisplay: reading?.paraphrasedDisplay ?? '',
        note:
          problem ||
          (kind === 'unknown'
            ? 'This PDF does not look like an iThenticate similarity or AI report.'
            : !reading?.display
              ? 'The percentage could not be found in this report.'
              : ''),
      });
    }
    return { reports: out };
  }
}
