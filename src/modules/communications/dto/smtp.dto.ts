import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsEmail,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;
const blankToNull = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() || null : value;

/** A server name or an IP address: letters, digits, dots, dashes (and colons for IPv6). */
export const SMTP_HOST = /^[A-Za-z0-9]([A-Za-z0-9.:-]*[A-Za-z0-9])?$/;

export class SaveSmtpDto {
  @ApiProperty({ example: 'smtp.gmail.com' })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  @Matches(SMTP_HOST, { message: 'host must be a server name or address' })
  host: string;

  @ApiProperty({ example: 587 })
  @IsInt()
  @Min(1)
  @Max(65535)
  port: number;

  @ApiProperty({
    description:
      'true: TLS from the first byte (port 465); false: STARTTLS (port 587).',
  })
  @IsBoolean()
  secure: boolean;

  @ApiProperty({ description: 'The login of the mail server.' })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  username: string;

  @ApiPropertyOptional({
    description:
      'The login password. Leave it out to keep the saved one (required the first time). It is never returned.',
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  password?: string;

  @ApiPropertyOptional({ nullable: true, type: String })
  @IsOptional()
  @Transform(blankToNull)
  @IsString()
  @MaxLength(100)
  fromName?: string | null;

  @ApiProperty({ description: 'The address the emails are sent from.' })
  @Transform(trim)
  @IsEmail()
  @MaxLength(255)
  fromEmail: string;

  @ApiPropertyOptional({ nullable: true, type: String })
  @IsOptional()
  @Transform(blankToNull)
  @IsEmail()
  @MaxLength(255)
  replyTo?: string | null;
}

export class SetSmtpEnabledDto {
  @ApiProperty()
  @IsBoolean()
  enabled: boolean;
}

export class SmtpSettingsResponse {
  @ApiProperty({ description: 'false until the chair has saved a server.' })
  configured: boolean;
  @ApiProperty({ nullable: true, type: String }) host: string | null;
  @ApiProperty({ nullable: true, type: Number }) port: number | null;
  @ApiProperty() secure: boolean;
  @ApiProperty({ nullable: true, type: String }) username: string | null;
  @ApiProperty({
    description: 'Whether a password is saved (it is never returned).',
  })
  passwordSet: boolean;
  @ApiProperty({ nullable: true, type: String }) fromName: string | null;
  @ApiProperty({ nullable: true, type: String }) fromEmail: string | null;
  @ApiProperty({ nullable: true, type: String }) replyTo: string | null;
  @ApiProperty({
    description: 'The conference sends its emails through this server.',
  })
  enabled: boolean;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'When a test email last got through.',
  })
  verifiedAt: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'The newest delivery problem through this server.',
  })
  lastError: string | null;
  @ApiProperty({ nullable: true, type: String }) lastErrorAt: string | null;
}

export class SmtpTestResponse {
  @ApiProperty() ok: boolean;
  @ApiProperty({
    description: "Where the test email went (the chair's own address).",
  })
  sentTo: string;
}
