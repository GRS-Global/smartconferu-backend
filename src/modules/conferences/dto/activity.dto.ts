import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, Matches, Max, Min } from 'class-validator';

export class ActivityQuery {
  @ApiPropertyOptional({ default: 50, maximum: 200 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;

  @ApiPropertyOptional({
    description:
      'Cursor: the `nextBefore` of the previous page. Entries older than it are returned.',
  })
  @IsOptional()
  @Matches(/^[0-9]{1,18}$/)
  before?: string;
}

export class MyActivityQuery extends ActivityQuery {
  @ApiPropertyOptional({
    enum: ['author', 'reviewer'],
    default: 'author',
    description:
      'Whose log: the author log (Submissions) or the reviewer log (Peer Review).',
  })
  @IsOptional()
  @IsIn(['author', 'reviewer'])
  role?: 'author' | 'reviewer';
}

export class ActivityEntryResponse {
  @ApiProperty() id: string;
  @ApiProperty({ format: 'date-time' }) at: string;
  @ApiProperty() actorName: string;
  @ApiProperty({ enum: ['chair', 'author', 'reviewer', 'system'] })
  actorRole: 'chair' | 'author' | 'reviewer' | 'system';
  @ApiProperty({ example: 'Assigned' }) action: string;
  @ApiProperty({ example: 'Peer Review' }) module: string;
  @ApiProperty() description: string;
  @ApiProperty({ enum: ['success', 'failed'] }) status: 'success' | 'failed';
  @ApiProperty({
    nullable: true,
    type: String,
    description:
      'Who the reviewer was (chairs only; kept out of the description).',
  })
  reviewerName: string | null;
  @ApiProperty({ nullable: true, type: String }) previousValue: string | null;
  @ApiProperty({ nullable: true, type: String }) newValue: string | null;
}

/** One page of an Activity Log, newest first. */
export class ActivityPageResponse {
  @ApiProperty({ type: [ActivityEntryResponse] })
  entries: ActivityEntryResponse[];

  @ApiProperty({
    nullable: true,
    type: String,
    description:
      'Pass it as `before` to read the next (older) page; null when there is nothing older.',
  })
  nextBefore: string | null;
}
