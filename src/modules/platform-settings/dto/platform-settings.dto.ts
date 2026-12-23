import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsOptional } from 'class-validator';

export class PlatformSettingsResponse {
  @ApiProperty({
    description:
      '"Switch account": a browser may stay signed in to 2 accounts. Off: one account per browser.',
  })
  multiAccountEnabled: boolean;

  @ApiProperty({
    description:
      "Conference Settings > Email Server (a conference's own SMTP server). Off: hidden, all email goes through the platform's sender.",
  })
  emailServerEnabled: boolean;

  @ApiProperty({ format: 'date-time', nullable: true, type: String })
  updatedAt: string | null;

  @ApiProperty({ nullable: true, type: String })
  updatedByName: string | null;
}

/** Only the switches that are sent change. */
export class UpdatePlatformSettingsDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  multiAccountEnabled?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  emailServerEnabled?: boolean;
}

/** What every signed-in screen may ask about: which optional features the platform has switched on. */
export class PlatformFeaturesResponse {
  @ApiProperty()
  emailServer: boolean;
}
