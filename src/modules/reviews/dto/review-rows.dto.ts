import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  Matches,
  MaxLength,
  Min,
} from 'class-validator';
import { DAY, DAY_MESSAGE } from '../../../core/http/date-range.js';

const flag = ({ value }: { value: unknown }) =>
  value === true || value === 'true' || value === '1';

/** One page of Peer Review › Manage › Reviews (one row per reviewer of a paper). */
export class ReviewRowsQuery {
  @ApiPropertyOptional({ description: 'Title, paper id or reviewer name.' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  search?: string;

  @ApiPropertyOptional({
    enum: ['all', 'done', 'active', 'overdue', 'waiting', 'invite'],
  })
  @IsOptional()
  @IsIn(['all', 'done', 'active', 'overdue', 'waiting', 'invite'])
  status?: string;

  @ApiPropertyOptional({ description: 'A reviewer name, or all.' })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  reviewer?: string;

  @ApiPropertyOptional({
    description:
      'First day (YYYY-MM-DD, UTC) a review was sent. With from or to, only reviews that were sent in the range are listed.',
  })
  @IsOptional()
  @Matches(DAY, { message: DAY_MESSAGE })
  from?: string;

  @ApiPropertyOptional({
    description: 'Last day (YYYY-MM-DD, UTC) a review was sent.',
  })
  @IsOptional()
  @Matches(DAY, { message: DAY_MESSAGE })
  to?: string;

  @ApiPropertyOptional({
    enum: ['asc', 'desc'],
    description: 'Sort by paper id; omit for the natural order.',
  })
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

  @ApiPropertyOptional({ description: 'Also answer the reviewer names.' })
  @IsOptional()
  @Transform(flag)
  facets?: boolean;
}

export class ReviewRowsResponse {
  @ApiProperty({ description: 'Rows that match (all pages).' }) total: number;
  @ApiProperty({ description: 'Every review row of the conference.' })
  all: number;
  @ApiProperty() offset: number;
  @ApiProperty({ type: 'array', items: { type: 'object' } })
  rows: unknown[];
  @ApiPropertyOptional({ type: [String], description: 'With facets.' })
  reviewers?: string[];
  @ApiPropertyOptional({
    description:
      'With from or to: how many reviews were sent in the range, by how many reviewers, on how many papers (before the other filters).',
  })
  sent?: { reviews: number; reviewers: number; papers: number };
}

/** One page of the Reviewers page (one row per committee member, with their papers and workload). */
export class ReviewerRowsQuery {
  @ApiPropertyOptional({ description: 'Name or email.' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  search?: string;
  @ApiPropertyOptional({ description: 'A track, or all.' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  track?: string;
  @ApiPropertyOptional({ enum: ['all', 'none', 'some', 'alldone'] })
  @IsOptional()
  @IsIn(['all', 'none', 'some', 'alldone'])
  load?: string;
  @ApiPropertyOptional({
    enum: ['all', 'high', 'mid', 'low', 'new', 'overdue'],
  })
  @IsOptional()
  @IsIn(['all', 'high', 'mid', 'low', 'new', 'overdue'])
  ontime?: string;
  @ApiPropertyOptional({ enum: ['all', 'yes', 'no'] })
  @IsOptional()
  @IsIn(['all', 'yes', 'no'])
  helpful?: string;
  @ApiPropertyOptional({
    enum: [
      'all',
      'not_started',
      'in_progress',
      'completed',
      'invited',
      'declined',
    ],
  })
  @IsOptional()
  @IsIn([
    'all',
    'not_started',
    'in_progress',
    'completed',
    'invited',
    'declined',
  ])
  status?: string;
  @ApiPropertyOptional({ enum: ['name', 'assigned', 'ontime', 'helpful'] })
  @IsOptional()
  @IsIn(['name', 'assigned', 'ontime', 'helpful'])
  sort?: 'name' | 'assigned' | 'ontime' | 'helpful';
  @ApiPropertyOptional({ enum: ['asc', 'desc'] })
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
}

export class ReviewerRowsResponse {
  @ApiProperty({ description: 'Reviewers that match (all pages).' })
  total: number;
  @ApiProperty({ description: 'Everyone on the committee.' }) all: number;
  @ApiProperty() offset: number;
  @ApiProperty({ type: 'array', items: { type: 'object' } })
  rows: unknown[];
  @ApiProperty({
    description: 'Some paper can take a reviewer (the Add & assign button).',
  })
  canAssign: boolean;
}
