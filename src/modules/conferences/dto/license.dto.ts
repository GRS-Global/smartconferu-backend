import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
} from 'class-validator';
import { QueueCounts } from '../../../core/http/queue-page.js';

const trimToNull = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() || null : value;

export const LICENSE_STATUSES = [
  'pending',
  'approved',
  'declined',
  'withdrawn',
] as const;
export type LicenseStatus = (typeof LICENSE_STATUSES)[number];
export const LICENSE_FILTERS = [...LICENSE_STATUSES, 'all'] as const;

export class RequestLicenseDto {
  @ApiProperty({
    example: '2027-12-31',
    description: 'The date the chair needs the license until (YYYY-MM-DD).',
  })
  @IsDateString({ strict: true }, { message: 'Pick the date you need.' })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'Pick the date you need.' })
  requestedDate: string;

  @ApiPropertyOptional({ maxLength: 2000, nullable: true, type: String })
  @IsOptional()
  @Transform(trimToNull)
  @IsString()
  @MaxLength(2000)
  reason?: string | null;
}

export class DecideLicenseDto {
  @ApiProperty({ description: 'true approves, false declines.' })
  @IsBoolean()
  approve: boolean;

  @ApiPropertyOptional({
    example: '2027-12-31',
    description:
      'When approving: the date the license now runs until (default: the date asked for).',
  })
  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  newExpiry?: string;

  @ApiPropertyOptional({
    maxLength: 2000,
    nullable: true,
    type: String,
    description: 'Shown to the chair (e.g. why it was declined).',
  })
  @IsOptional()
  @Transform(trimToNull)
  @IsString()
  @MaxLength(2000)
  reason?: string | null;
}

export class LicenseStatusQuery {
  @ApiPropertyOptional({
    enum: LICENSE_FILTERS,
    default: 'pending',
    description: 'One state, or all of them.',
  })
  @IsOptional()
  @IsIn(LICENSE_FILTERS)
  status?: LicenseStatus | 'all';

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Only the requests of this conference.',
  })
  @IsOptional()
  @IsUUID()
  conferenceId?: string;
}

export class LicenseRequestResponse {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ example: '2027-12-31' }) requestedDate: string;
  @ApiProperty({ nullable: true, type: String }) reason: string | null;
  @ApiProperty({ enum: LICENSE_STATUSES }) status: LicenseStatus;
  @ApiProperty({ nullable: true, type: String }) decisionReason: string | null;
  @ApiProperty({ nullable: true, type: String, example: '2027-12-31' })
  newExpiry: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt: string;
}

export class AdminLicenseRequestResponse extends LicenseRequestResponse {
  @ApiProperty({ format: 'uuid' }) conferenceId: string;
  @ApiProperty() conferenceSlug: string;
  @ApiProperty() conferenceAcronym: string;
  @ApiProperty() conferenceTitle: string;
  @ApiProperty({
    nullable: true,
    type: String,
    example: '2027-01-15',
    description: 'The license date now (set by a Super Admin, else null).',
  })
  currentExpiry: string | null;
  @ApiProperty() requestedByName: string;
  @ApiProperty({ nullable: true, type: String }) requestedByEmail:
    string | null;
  @ApiProperty({
    format: 'date',
    description:
      'When the conference license ends now (a Super Admin set it, else a month after the conference ends, else 30 days after it was created).',
  })
  licenseExpiry: string;
  @ApiProperty({ description: 'The conference is still on its trial.' })
  onTrial: boolean;
  @ApiProperty({ description: 'Submitted papers of the conference.' })
  papers: number;
}

export class AdminLicensePageResponse {
  @ApiProperty({ type: [AdminLicenseRequestResponse] })
  rows: AdminLicenseRequestResponse[];
  @ApiProperty({ description: 'Requests on this tab matching the search.' })
  total: number;
  @ApiProperty({ type: QueueCounts }) counts: QueueCounts;
}
