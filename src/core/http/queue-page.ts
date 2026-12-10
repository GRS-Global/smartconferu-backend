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
import { AppException } from '../errors/app.exception.js';
import { DAY, DAY_MESSAGE, inDayRange } from './date-range.js';

export const QUEUE_TABS = ['pending', 'resolved', 'all'] as const;

/** The Super Admin's approval queues (requests, licenses, CFPs): one page, filtered and sorted on the server. */
export class QueueRowsQuery {
  @ApiPropertyOptional({
    enum: QUEUE_TABS,
    description: 'Default pending (waiting for a decision).',
  })
  @IsOptional()
  @IsIn(QUEUE_TABS)
  tab?: (typeof QUEUE_TABS)[number];

  @ApiPropertyOptional({ description: 'Matches the words the table shows.' })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional({
    example: '2026-12-01',
    description: 'Only what was asked on or after this day (YYYY-MM-DD, UTC).',
  })
  @IsOptional()
  @Matches(DAY, { message: DAY_MESSAGE })
  from?: string;

  @ApiPropertyOptional({
    example: '2026-12-31',
    description: 'Only what was asked on or before this day (YYYY-MM-DD, UTC).',
  })
  @IsOptional()
  @Matches(DAY, { message: DAY_MESSAGE })
  to?: string;

  @ApiPropertyOptional({
    description:
      'A column of the queue (see its route); default waiting: oldest first while pending, newest first once resolved.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(30)
  sort?: string;

  @ApiPropertyOptional({ enum: ['asc', 'desc'] })
  @IsOptional()
  @IsIn(['asc', 'desc'])
  dir?: 'asc' | 'desc';

  @ApiPropertyOptional({ description: 'Default 50, at most 200.' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;

  @ApiPropertyOptional({ description: 'Rows to skip. Default 0.' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

export class QueueCounts {
  @ApiProperty() pending: number;
  @ApiProperty() resolved: number;
  @ApiProperty() all: number;
}

/** What a queue says about its rows, so one function can filter, sort and page any of them. */
export interface QueueSpec<T> {
  isPending: (row: T) => boolean;
  /** The words the search looks in. */
  text: (row: T) => string;
  /** When it was asked (ISO). */
  since: (row: T) => string;
  /** When it was decided (ISO); falls back to `since`. */
  resolvedAt?: (row: T) => string | null;
  /** The columns the table can sort by. */
  sorts: Record<string, (row: T) => string | number>;
}

/**
 * One page of a queue. The tab counts ignore the search; `waiting` (the default) lists what is
 * pending first, oldest first, then what is resolved, newest first.
 */
export function pageQueue<T>(
  all: T[],
  q: QueueRowsQuery,
  spec: QueueSpec<T>,
): { rows: T[]; total: number; counts: QueueCounts } {
  const sortKey = q.sort ?? 'waiting';
  if (sortKey !== 'waiting' && !spec.sorts[sortKey]) {
    throw AppException.validation(`Unknown sort "${sortKey}".`);
  }
  const pending = all.filter((r) => spec.isPending(r));
  const counts: QueueCounts = {
    pending: pending.length,
    resolved: all.length - pending.length,
    all: all.length,
  };
  const tab = q.tab ?? 'pending';
  const needle = (q.search ?? '').toLowerCase();
  const matches = all
    .filter((r) =>
      tab === 'all'
        ? true
        : tab === 'pending'
          ? spec.isPending(r)
          : !spec.isPending(r),
    )
    .filter((r) => !needle || spec.text(r).toLowerCase().includes(needle))
    // The day it was asked (the tab counts ignore the dates, like the search).
    .filter((r) => inDayRange(spec.since(r), q.from, q.to));
  const decidedAt = (r: T) => spec.resolvedAt?.(r) ?? spec.since(r);
  const waiting = (r: T) => (spec.isPending(r) ? spec.since(r) : decidedAt(r));
  const ordered = [...matches].sort((a, b) => {
    if (sortKey === 'waiting' && !q.dir) {
      const pa = spec.isPending(a);
      if (pa !== spec.isPending(b)) {
        return pa ? -1 : 1;
      }
      return pa
        ? spec.since(a).localeCompare(spec.since(b))
        : decidedAt(b).localeCompare(decidedAt(a));
    }
    const value = sortKey === 'waiting' ? waiting : spec.sorts[sortKey];
    const x = value(a);
    const y = value(b);
    const sign = (q.dir ?? 'asc') === 'asc' ? 1 : -1;
    if (x !== y) {
      return (x < y ? -1 : 1) * sign;
    }
    return spec.since(a).localeCompare(spec.since(b));
  });
  const offset = q.offset ?? 0;
  return {
    rows: ordered.slice(offset, offset + (q.limit ?? 50)),
    total: matches.length,
    counts,
  };
}
