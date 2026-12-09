import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';

export const NOTICE_TONES = ['info', 'warning', 'urgent'] as const;
export type NoticeTone = (typeof NOTICE_TONES)[number];
export const NOTICE_MAX_LENGTH = 300;

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

/** Show the notice to everyone (replaces the message there was). */
export class ShowSystemNoticeDto {
  @ApiProperty({
    example:
      "We'll update the system today at 6:00 PM (about 5 minutes). Please save your work before then.",
    maxLength: NOTICE_MAX_LENGTH,
  })
  @Transform(trim)
  @IsString()
  @MinLength(1, { message: 'Write the message people will see.' })
  @MaxLength(NOTICE_MAX_LENGTH, {
    message: `Keep the message under ${NOTICE_MAX_LENGTH} characters.`,
  })
  message: string;

  @ApiProperty({ enum: NOTICE_TONES, example: 'warning' })
  @IsIn(NOTICE_TONES, { message: 'Choose Information, Warning or Urgent.' })
  tone: NoticeTone;

  @ApiPropertyOptional({
    nullable: true,
    description:
      'Hide it by itself at this time (ISO 8601, in the future). Leave out or null: until turned off.',
  })
  @IsOptional()
  @IsDateString({}, { message: 'Choose when to hide it.' })
  hideAt?: string | null;
}

/** The notice as every screen shows it. */
export class SystemNoticeView {
  @ApiProperty()
  message: string;
  @ApiProperty({ enum: NOTICE_TONES })
  tone: NoticeTone;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' })
  hideAt: string | null;
  @ApiProperty({
    format: 'date-time',
    description:
      'A new value means a new message: show it again to people who hid it.',
  })
  updatedAt: string;
}

export const UPDATING_MINUTES = [15, 30, 60] as const;

/** Show the "System is updating" screen to everyone. */
export class ShowUpdatingScreenDto {
  @ApiProperty({
    enum: UPDATING_MINUTES,
    example: 30,
    description:
      'It turns off by itself after this many minutes, in case nobody turns it off.',
  })
  @IsInt()
  @IsIn(UPDATING_MINUTES, { message: 'Choose 15, 30 or 60 minutes.' })
  minutes: number;
}

/** The "System is updating" screen, while an admin has it on. */
export class UpdatingScreenView {
  @ApiProperty({ format: 'date-time' })
  since: string;
  @ApiProperty({
    format: 'date-time',
    description: 'It turns off by itself at this time.',
  })
  until: string;
}

export class SystemNoticeResponse {
  @ApiProperty({ type: SystemNoticeView, nullable: true })
  notice: SystemNoticeView | null;
  @ApiProperty({
    type: UpdatingScreenView,
    nullable: true,
    description: 'Show the "System is updating" screen (null: not now).',
  })
  updating: UpdatingScreenView | null;
}

/** The Super Admin's view: the last message, shown or not, to start from. */
export class AdminSystemNotice extends SystemNoticeView {
  @ApiProperty({ description: 'Showing to everyone right now.' })
  active: boolean;
  @ApiProperty({ nullable: true, type: String })
  updatedByName: string | null;
}

export class AdminSystemNoticeResponse {
  @ApiProperty({ type: AdminSystemNotice, nullable: true })
  notice: AdminSystemNotice | null;
  @ApiProperty({ type: UpdatingScreenView, nullable: true })
  updating: UpdatingScreenView | null;
}
