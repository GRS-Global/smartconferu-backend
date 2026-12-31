import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { DAY, DAY_MESSAGE } from '../../../core/http/date-range.js';
import { QUICK_KEYS, SORT_KEYS } from '../chair-paper-index.js';
import { ChairOverviewPaperResponse } from './chair-overview.dto.js';

const text = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;
const flag = ({ value }: { value: unknown }) =>
  value === true || value === 'true' || value === '1';
const FILTER = { description: 'Column filter; omit or "all" for none.' };

/** One page of the chair's paper list, filtered and sorted on the server. */
export class ChairPapersQuery {
  @ApiPropertyOptional({ enum: QUICK_KEYS, default: 'all' })
  @IsOptional()
  @IsIn(QUICK_KEYS as unknown as string[])
  stage?: (typeof QUICK_KEYS)[number];

  @ApiPropertyOptional({
    enum: ['initial', 'plagiarism'],
    description:
      'Which list: omit for the Submissions list; "initial" = the Initial Check list (its own ic* filters, order and counts).',
  })
  @IsOptional()
  @IsIn(['initial', 'plagiarism', 'peer'])
  list?: 'initial' | 'plagiarism' | 'peer';

  @ApiPropertyOptional({
    description:
      'Peer Review (list=peer): the bucket, a stage card or one of its chips.',
    enum: [
      'all',
      'needs',
      'waiting',
      'ready',
      'decided',
      'declined',
      'overdue',
      'extensions',
      'unsent',
      'assignable',
    ],
  })
  @IsOptional()
  @IsIn([
    'all',
    'needs',
    'waiting',
    'ready',
    'decided',
    'declined',
    'overdue',
    'extensions',
    'unsent',
    'assignable',
  ])
  prFilter?: string;
  @ApiPropertyOptional({ description: 'Peer Review: a track, or all.' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  prTrack?: string;
  @ApiPropertyOptional({ description: 'Peer Review: search the paper id.' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  prId?: string;
  @ApiPropertyOptional({
    description: 'Peer Review: search the title or track.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  prTitle?: string;
  @ApiPropertyOptional({
    description: 'Peer Review: search the paper id, title and track together.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  prQ?: string;
  @ApiPropertyOptional({ enum: ['all', 'none', 'short', 'overdue', 'allin'] })
  @IsOptional()
  @IsIn(['all', 'none', 'short', 'overdue', 'allin'])
  prReviewers?: string;
  @ApiPropertyOptional({ enum: ['all', 'overdue', 'week', 'none'] })
  @IsOptional()
  @IsIn(['all', 'overdue', 'week', 'none'])
  prDue?: string;
  @ApiPropertyOptional({
    description:
      'Peer Review: first day (YYYY-MM-DD, UTC) a review was sent. With prSentFrom / prSentTo only papers with a review sent in the range are listed.',
  })
  @IsOptional()
  @Matches(DAY, { message: DAY_MESSAGE })
  prSentFrom?: string;
  @ApiPropertyOptional({
    description: 'Peer Review: last day (YYYY-MM-DD, UTC) a review was sent.',
  })
  @IsOptional()
  @Matches(DAY, { message: DAY_MESSAGE })
  prSentTo?: string;
  @ApiPropertyOptional({ enum: ['all', 'scored', 'none', 'split'] })
  @IsOptional()
  @IsIn(['all', 'scored', 'none', 'split'])
  prScore?: string;
  @ApiPropertyOptional({
    description: 'Peer Review: undecided, or a decision type id.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  prDecision?: string;
  @ApiPropertyOptional({
    description: 'Peer Review: the Initial check column.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(30)
  prIc?: string;
  @ApiPropertyOptional({ description: 'Peer Review: the Plagiarism column.' })
  @IsOptional()
  @IsString()
  @MaxLength(30)
  prPl?: string;
  @ApiPropertyOptional({
    description:
      'Peer Review: papers the chair just worked on (comma separated ids): they stay in the list whatever the bucket.',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string'
      ? value.split(',').filter(Boolean).slice(0, 200)
      : value,
  )
  prKeep?: string[];
  @ApiPropertyOptional({
    description:
      'Peer Review: only these papers (comma separated ids), whatever the other filters say (the bulk actions read the selected papers with it).',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string'
      ? value.split(',').filter(Boolean).slice(0, 100)
      : value,
  )
  prOnly?: string[];
  @ApiPropertyOptional({ enum: ['id', 'avg', 'due'] })
  @IsOptional()
  @IsIn(['id', 'avg', 'due'])
  prSort?: 'id' | 'avg' | 'due';

  @ApiPropertyOptional({
    enum: ['in', 'out'],
    description:
      'Plagiarism list: "in" = papers in the step (default), "out" = papers the initial check has not cleared.',
  })
  @IsOptional()
  @IsIn(['in', 'out'])
  group?: 'in' | 'out';

  @ApiPropertyOptional({
    description: 'Plagiarism: search the paper id ("ISBM-12 v2").',
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  plId?: string;
  @ApiPropertyOptional({ description: 'Plagiarism: search the title.' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  plTitle?: string;
  @ApiPropertyOptional({ enum: ['all', 'week', 'month', 'older'] })
  @IsOptional()
  @IsIn(['all', 'week', 'month', 'older'])
  plSubmitted?: string;
  @ApiPropertyOptional({
    enum: ['all', 'pending', 'passed', 'hold', 'revision', 'reject'],
  })
  @IsOptional()
  @IsIn(['all', 'pending', 'passed', 'hold', 'revision', 'reject'])
  plInitial?: string;
  @ApiPropertyOptional({ enum: ['all', 'missing', 'added'] })
  @IsOptional()
  @IsIn(['all', 'missing', 'added'])
  plReport?: string;
  @ApiPropertyOptional({
    enum: ['all', 'issue', 'similarity', 'ai', 'clear', 'none'],
  })
  @IsOptional()
  @IsIn(['all', 'issue', 'similarity', 'ai', 'clear', 'none'])
  plFigures?: string;
  @ApiPropertyOptional({
    enum: ['all', 'pending', 'clear', 'hold', 'revision', 'reject'],
  })
  @IsOptional()
  @IsIn(['all', 'pending', 'clear', 'hold', 'revision', 'reject'])
  plDecision?: string;
  @ApiPropertyOptional({ enum: ['all', 'due', 'sent', 'overdue'] })
  @IsOptional()
  @IsIn(['all', 'due', 'sent', 'overdue'])
  plEmail?: string;

  @ApiPropertyOptional({
    description: 'Initial Check: search the paper id ("ISBM-12 v2").',
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  icId?: string;
  @ApiPropertyOptional({
    description: 'Initial Check: search the title and track.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  icTitle?: string;
  @ApiPropertyOptional({ enum: ['all', 'week', 'month', 'older'] })
  @IsOptional()
  @IsIn(['all', 'week', 'month', 'older'])
  icSubmitted?: string;
  @ApiPropertyOptional({ enum: ['all', 'yes', 'no'] })
  @IsOptional()
  @IsIn(['all', 'yes', 'no'])
  icEditable?: string;
  @ApiPropertyOptional({ enum: ['all', 'yes', 'no'] })
  @IsOptional()
  @IsIn(['all', 'yes', 'no'])
  icEnglish?: string;
  @ApiPropertyOptional({ enum: ['all', 'yes', 'no', 'unset'] })
  @IsOptional()
  @IsIn(['all', 'yes', 'no', 'unset'])
  icScope?: string;
  @ApiPropertyOptional({ enum: ['all', 'single', 'double'] })
  @IsOptional()
  @IsIn(['all', 'single', 'double'])
  icColumn?: string;
  @ApiPropertyOptional({ enum: ['all', 'ok', 'short', 'long', 'blank', 'out'] })
  @IsOptional()
  @IsIn(['all', 'ok', 'short', 'long', 'blank', 'out'])
  icLength?: string;
  @ApiPropertyOptional({
    enum: ['all', 'pending', 'passed', 'hold', 'revision', 'reject'],
  })
  @IsOptional()
  @IsIn(['all', 'pending', 'passed', 'hold', 'revision', 'reject'])
  icDecision?: string;
  @ApiPropertyOptional({ enum: ['all', 'due', 'sent', 'overdue'] })
  @IsOptional()
  @IsIn(['all', 'due', 'sent', 'overdue'])
  icEmail?: string;

  @ApiPropertyOptional({ enum: SORT_KEYS })
  @IsOptional()
  @IsIn(SORT_KEYS as unknown as string[])
  sort?: (typeof SORT_KEYS)[number];

  @ApiPropertyOptional({ enum: ['asc', 'desc'], default: 'asc' })
  @IsOptional()
  @IsIn(['asc', 'desc'])
  dir?: 'asc' | 'desc';

  @ApiPropertyOptional({ default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(1_000_000)
  offset?: number;

  @ApiPropertyOptional({ default: 50, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({
    description:
      'Also answer the stage counts and the dropdown options (the first page asks for them).',
  })
  @IsOptional()
  @Transform(flag)
  facets?: boolean;

  @ApiPropertyOptional({
    description: 'Answer only the ids of every matching paper (select all).',
  })
  @IsOptional()
  @Transform(flag)
  idsOnly?: boolean;

  @ApiPropertyOptional(FILTER)
  @IsOptional()
  @Transform(text)
  @IsString()
  @MaxLength(200)
  id?: string;
  @ApiPropertyOptional({
    description: 'Searches the title, keywords and authors.',
  })
  @IsOptional()
  @Transform(text)
  @IsString()
  @MaxLength(200)
  title?: string;
  @ApiPropertyOptional(FILTER)
  @IsOptional()
  @IsString()
  @MaxLength(200)
  track?: string;
  @ApiPropertyOptional(FILTER)
  @IsOptional()
  @IsString()
  @MaxLength(200)
  type?: string;
  @ApiPropertyOptional(FILTER)
  @IsOptional()
  @IsString()
  @MaxLength(200)
  status?: string;
  @ApiPropertyOptional(FILTER)
  @IsOptional()
  @IsString()
  @MaxLength(200)
  decision?: string;
  @ApiPropertyOptional({ enum: ['all', 'week', 'month', 'older'] })
  @IsOptional()
  @IsIn(['all', 'week', 'month', 'older'])
  submittedAt?: string;
  @ApiPropertyOptional({ enum: ['all', 'week', 'month', 'older'] })
  @IsOptional()
  @IsIn(['all', 'week', 'month', 'older'])
  updatedAt?: string;
  @ApiPropertyOptional({
    enum: ['all', 'none', 'waiting', 'partial', 'complete'],
  })
  @IsOptional()
  @IsIn(['all', 'none', 'waiting', 'partial', 'complete'])
  reviewProgress?: string;
  @ApiPropertyOptional({ enum: ['all', 'high', 'mid', 'low', 'none'] })
  @IsOptional()
  @IsIn(['all', 'high', 'mid', 'low', 'none'])
  avgScore?: string;
  @ApiPropertyOptional(FILTER)
  @IsOptional()
  @IsString()
  @MaxLength(200)
  payment?: string;
  @ApiPropertyOptional(FILTER)
  @IsOptional()
  @IsString()
  @MaxLength(200)
  attendance?: string;
  @ApiPropertyOptional(FILTER)
  @IsOptional()
  @IsString()
  @MaxLength(200)
  presenter?: string;
  @ApiPropertyOptional({
    description: 'Submitted on or after this day (yyyy-mm-dd).',
  })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  from?: string;
  @ApiPropertyOptional({
    description: 'Submitted on or before this day (yyyy-mm-dd).',
  })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  to?: string;
}

export class FacetOption {
  @ApiProperty() value: string;
  @ApiProperty() count: number;
}

export class ChairPapersFacets {
  @ApiProperty({
    description: 'Papers per stage card.',
    type: 'object',
    additionalProperties: { type: 'number' },
  })
  stages: Record<string, number>;

  @ApiProperty({
    description:
      'Dropdown options (value → count) for the papers of the chosen stage.',
    type: 'object',
    additionalProperties: {
      type: 'array',
      items: { $ref: '#/components/schemas/FacetOption' },
    },
  })
  options: Record<string, FacetOption[]>;

  @ApiProperty({
    description: 'The Registration chips.',
    type: 'object',
    additionalProperties: {
      type: 'object',
      additionalProperties: { type: 'number' },
    },
  })
  registration: Record<string, Record<string, number>>;
}

export class ChairPapersResponse {
  @ApiProperty({ description: 'Papers that match the filters (all pages).' })
  total: number;
  @ApiProperty({ description: 'Papers in the conference.' }) all: number;
  @ApiProperty() offset: number;
  @ApiProperty({
    type: [ChairOverviewPaperResponse],
    description: 'This page, in full.',
  })
  papers: ChairOverviewPaperResponse[];
  @ApiPropertyOptional({
    type: [String],
    description: 'With idsOnly: the id of every matching paper.',
  })
  ids?: string[];
  @ApiPropertyOptional({
    type: [String],
    description:
      'With idsOnly: the paper id ("ICX-12") of each id above, in the same order.',
  })
  labels?: string[];
  @ApiPropertyOptional({ type: ChairPapersFacets, description: 'With facets.' })
  facets?: ChairPapersFacets;
  @ApiPropertyOptional({
    description:
      'With facets, for list=peer: { target, deadline, buckets, tracks, icCounts, plCounts, ready, unsent, overdueReviews, loads ... }; for list=initial: { decisions, all, toSend, overdue }; for list=plagiarism: { decisions, overdue, all, notPassed, initial, everyone }.',
    type: 'object',
    additionalProperties: true,
  })
  initial?: Record<string, unknown>;
}
