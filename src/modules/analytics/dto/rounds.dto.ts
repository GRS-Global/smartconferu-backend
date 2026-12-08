import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsString,
  Matches,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';

export class RoundDto {
  @ApiProperty({ example: 'Early Bird' })
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name: string;

  @ApiProperty({ example: '2026-08-01', description: 'First day, YYYY-MM-DD.' })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'start must be a date (YYYY-MM-DD)',
  })
  start: string;

  @ApiProperty({
    example: '2026-09-11',
    description: 'Last day (included), YYYY-MM-DD.',
  })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'end must be a date (YYYY-MM-DD)',
  })
  end: string;
}

export class SaveRoundsDto {
  @ApiProperty({
    type: [RoundDto],
    description: 'The whole list; an empty list removes the rounds.',
  })
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => RoundDto)
  rounds: RoundDto[];
}
