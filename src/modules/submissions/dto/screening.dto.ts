import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDefined,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import type {
  ScreeningCriteria,
  ScreeningSettings,
} from '../screening/screening-rules.js';

class ScreeningSettingsDto implements Partial<ScreeningSettings> {
  @ApiPropertyOptional({ description: 'Run the Initial Check step.' })
  @IsOptional()
  @IsBoolean()
  initialCheck?: boolean;

  @ApiPropertyOptional({ description: 'Run the Plagiarism Check step.' })
  @IsOptional()
  @IsBoolean()
  plagiarism?: boolean;

  @ApiPropertyOptional({
    description:
      'Show a Scope column (Yes / No, chosen by the chair) in the Initial Check list. It is only shown: it does not decide the check. On by default.',
  })
  @IsOptional()
  @IsBoolean()
  scopeCheck?: boolean;

  @ApiPropertyOptional({
    description:
      'AI mode: each new version is read automatically and its initial check decided. Off = the chair checks every paper by hand.',
  })
  @IsOptional()
  @IsBoolean()
  autoInitialCheck?: boolean;

  @ApiPropertyOptional({
    enum: ['send_back', 'leave'],
    description:
      'A paper that fails the automatic check: send_back = Revision + the author is emailed; leave = left for the chair.',
  })
  @IsOptional()
  @IsIn(['send_back', 'leave'])
  autoInitialFail?: 'send_back' | 'leave';
}

const Pages = () => (target: object, key: string) => {
  IsOptional()(target, key);
  IsInt()(target, key);
  Min(1)(target, key);
  Max(500)(target, key);
};
const Percent = () => (target: object, key: string) => {
  IsOptional()(target, key);
  IsInt()(target, key);
  Min(0)(target, key);
  Max(100)(target, key);
};
const Days = () => (target: object, key: string) => {
  IsOptional()(target, key);
  IsInt()(target, key);
  Min(1)(target, key);
  Max(90)(target, key);
};

class ScreeningCriteriaDto implements Partial<ScreeningCriteria> {
  @ApiPropertyOptional({ enum: ['single', 'double', 'either'] })
  @IsOptional()
  @IsIn(['single', 'double', 'either'])
  column?: 'single' | 'double' | 'either';

  @ApiPropertyOptional({ description: 'Single column, at least.' })
  @Pages()
  minPages?: number;
  @ApiPropertyOptional({ description: 'Single column, at most.' })
  @Pages()
  maxPages?: number;
  @ApiPropertyOptional({ description: 'Double column, at least.' })
  @Pages()
  doubleMinPages?: number;
  @ApiPropertyOptional({ description: 'Double column, at most.' })
  @Pages()
  doubleMaxPages?: number;

  @ApiPropertyOptional({ description: 'Similarity limit, %.' })
  @Percent()
  similarityLimit?: number;
  @ApiPropertyOptional({ description: 'AI-writing limit, %.' })
  @Percent()
  aiLimit?: number;

  @ApiPropertyOptional({ description: 'Days to send a corrected version.' })
  @Days()
  correctionDays?: number;
  @ApiPropertyOptional({ description: 'Days to send a revised version.' })
  @Days()
  revisionDays?: number;
}

export class UpdateScreeningSettingsDto {
  @ApiPropertyOptional({ type: ScreeningSettingsDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => ScreeningSettingsDto)
  settings?: ScreeningSettingsDto;

  @ApiPropertyOptional({ type: ScreeningCriteriaDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => ScreeningCriteriaDto)
  criteria?: ScreeningCriteriaDto;
}

export class ScreeningSettingsResponse {
  @ApiProperty({ type: ScreeningSettingsDto }) settings: ScreeningSettings;
  @ApiProperty({ type: ScreeningCriteriaDto }) criteria: ScreeningCriteria;
  @ApiProperty({
    description:
      "AI mode is part of the conference's plan (free for every conference for now).",
  })
  aiModeAvailable: boolean;
}

export class PaperFileUploadResponse {
  @ApiProperty() fileId: string;
  @ApiProperty() kind: string;
  @ApiProperty() version: number;
  @ApiProperty() fileName: string;
  @ApiProperty() sizeBytes: number;
  @ApiProperty({
    nullable: true,
    type: 'object',
    additionalProperties: true,
    description:
      "The app's automatic check as stored; with AI mode on, `decision` says what was done (passed, sent_back, left_for_chair, already_decided).",
  })
  autoCheck: Record<string, unknown> | null;
}

export class AutoCheckDto {
  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description:
      "The app's automatic check of the version (src/chair-plagiarism/autoCheck.js): { status: 'done' | 'failed', pages, editable, english, column, confidence: { column, english }, source, missing, aiNote, aiError, error, at, ms }.",
    example: {
      status: 'done',
      pages: 12,
      editable: true,
      english: true,
      column: 'single',
      confidence: { column: 'high', english: 'high' },
      source: { column: 'rules', english: 'rules' },
      missing: [],
      at: '2026-11-13T10:00:00.000Z',
    },
  })
  @IsDefined({ message: 'autoCheck is required.' })
  autoCheck: unknown;
}

/** One plagiarism report after it was read, stored and named. */
export class PlagiarismReportResponse {
  @ApiProperty() originalName: string;
  @ApiProperty({
    description:
      'The name it is kept under: <conference>_<paper no>_plagiarism_similarity_report.pdf or <conference>_<paper no>_plagiarism_ai_report.pdf (AI).',
  })
  name: string;
  @ApiProperty({
    description: 'Where it is stored (for the screening record).',
  })
  path: string;
  @ApiProperty({ enum: ['similarity', 'ai', 'unknown'] }) kind: string;
  @ApiProperty({ nullable: true, type: Number }) percent: number | null;
  @ApiProperty({
    description: 'The percentage as the report prints it ("18%", "*%"), or "".',
  })
  display: string;
  @ApiProperty({ nullable: true, type: Number }) paraphrased: number | null;
  @ApiProperty() paraphrasedDisplay: string;
  @ApiProperty({ description: 'Why a figure is missing, or "".' }) note: string;
}

export class ReadStoredReportsDto {
  @ApiProperty({
    type: [String],
    description:
      "Storage paths of reports already kept with the paper (the screening record's paths), at most 2.",
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(2)
  @IsString({ each: true })
  paths: string[];
}

export class PlagiarismReportsResponse {
  @ApiProperty({ type: [PlagiarismReportResponse] })
  reports: PlagiarismReportResponse[];
}

export class PaperReportFileResponse {
  @ApiProperty({
    description:
      'The report file name, e.g. smartcom_800_plagiarism_similarity_report.pdf.',
  })
  fileName: string;

  @ApiProperty({
    description: 'Storage path: open it with GET /files?path=…',
  })
  path: string;

  @ApiProperty({ enum: ['similarity', 'ai', 'other'] })
  kind: 'similarity' | 'ai' | 'other';
}

export class PaperReportFilesResponse {
  @ApiProperty({ type: [PaperReportFileResponse] })
  reports: PaperReportFileResponse[];
}
