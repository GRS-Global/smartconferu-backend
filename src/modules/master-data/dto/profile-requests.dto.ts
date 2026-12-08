import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
} from 'class-validator';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class ProfileRequestPerson {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ type: String, nullable: true }) email!: string | null;
}

export class InstitutionLookupSource {
  @ApiProperty() title!: string;
  @ApiProperty() url!: string;
}

/** What "Look it up with AI" found on the web. */
export class InstitutionLookupResponse {
  @ApiProperty({ description: 'False when no real institution matched' })
  found!: boolean;
  @ApiProperty({ example: 'Gujarat Technological University' }) name!: string;
  @ApiProperty({ example: 'Ahmedabad' }) city!: string;
  @ApiProperty({ example: 'Gujarat' }) state!: string;
  @ApiProperty({ example: 'India' }) country!: string;
  @ApiProperty({ example: 'https://www.gtu.ac.in' }) website!: string;
  @ApiProperty({ type: [String], example: ['GTU'] }) aliases!: string[];
  @ApiProperty({
    type: [String],
    description: 'The typed names that are this institution',
  })
  typedMatches!: string[];
  @ApiProperty({ enum: ['high', 'medium', 'low'] }) confidence!:
    'high' | 'medium' | 'low';
  @ApiProperty() note!: string;
  @ApiProperty({ type: [InstitutionLookupSource] })
  sources!: InstitutionLookupSource[];
  @ApiProperty() lookedUpAt!: string;
}

export class ListedInstitutionRef {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ type: String, nullable: true }) country!: string | null;
}

export class ProfileRequestResponse {
  @ApiProperty() id!: string;
  @ApiProperty({ enum: ['institution', 'society', 'research_area'] }) kind!:
    'institution' | 'society' | 'research_area';
  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'Secondary research areas: the primary area it was typed under',
  })
  parentName!: string | null;
  @ApiProperty() name!: string;
  @ApiProperty({ type: String, nullable: true }) url!: string | null;
  @ApiProperty({ enum: ['pending', 'approved', 'rejected'] }) status!:
    'pending' | 'approved' | 'rejected';
  @ApiProperty({ type: String, nullable: true }) resolvedName!: string | null;
  @ApiProperty({ type: String, nullable: true }) reason!: string | null;
  @ApiProperty() createdAt!: string;
  @ApiProperty({ type: String, nullable: true }) resolvedAt!: string | null;
  @ApiProperty({ type: [ProfileRequestPerson] })
  requesters!: ProfileRequestPerson[];
  @ApiProperty({
    description:
      'Waiting institutions: spellings that look like the same place share this value (the id of the first one)',
  })
  cluster!: string;
  @ApiProperty({
    type: ListedInstitutionRef,
    nullable: true,
    description:
      'Waiting institutions: an entry already on the list that looks like the same place',
  })
  onList!: ListedInstitutionRef | null;
  @ApiProperty({
    type: InstitutionLookupResponse,
    nullable: true,
    description: 'Waiting institutions: the saved AI lookup, if one was run',
  })
  lookup!: InstitutionLookupResponse | null;
}

export class InstitutionLookupDto {
  @ApiPropertyOptional({
    type: [String],
    description:
      'Other waiting requests (ids) whose spellings are looked up together with this one',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @IsUUID('all', { each: true })
  alsoIds?: string[];

  @ApiPropertyOptional({
    description: 'Search again instead of returning the saved answer',
  })
  @IsOptional()
  @IsBoolean()
  refresh?: boolean;
}

export class ProfileRequestsQuery {
  @IsOptional()
  @IsIn(['institution', 'society', 'research_area'])
  kind?: 'institution' | 'society' | 'research_area';

  @IsOptional()
  @IsIn(['pending', 'resolved'])
  status?: 'pending' | 'resolved';
}

export class ApproveProfileRequestDto {
  @ApiPropertyOptional({
    description: 'The official name to list (defaults to what was typed)',
  })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(2)
  @MaxLength(200)
  name?: string;

  @ApiPropertyOptional({
    description: 'Societies: the official acronym (required)',
  })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(40)
  acronym?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(300)
  url?: string;

  @ApiPropertyOptional({
    description: 'New primary research area: the heading it sits under',
  })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  group?: string;

  @ApiPropertyOptional({
    description:
      'New secondary research area: the primary area (defaults to the one it was typed under)',
  })
  @IsOptional()
  @IsUUID()
  parentId?: string;

  @ApiPropertyOptional({ description: 'Institutions: the country' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  country?: string;

  @ApiPropertyOptional({ description: 'Institutions: the city' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  city?: string;

  @ApiPropertyOptional({ description: 'Institutions: the official website' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(300)
  website?: string;

  @ApiPropertyOptional({
    type: [String],
    description:
      'Institutions: other names people use. Every spelling approved is kept as one too.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @IsString({ each: true })
  @MaxLength(200, { each: true })
  aliases?: string[];

  @ApiPropertyOptional({
    type: [String],
    description:
      'Institutions: other waiting requests (ids) approved together with this one, as spellings of the same place',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @IsUUID('all', { each: true })
  alsoIds?: string[];

  @ApiPropertyOptional({
    description: 'Link to an entry already on the list instead of adding one',
  })
  @IsOptional()
  @IsUUID()
  intoId?: string;
}

export class RejectProfileRequestDto {
  @ApiProperty({ description: 'Shown to the member' })
  @Transform(trim)
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason!: string;

  @ApiPropertyOptional({
    type: [String],
    description:
      'Institutions: other waiting requests (ids) rejected together with this one',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @IsUUID('all', { each: true })
  alsoIds?: string[];
}
