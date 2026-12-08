import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import { PASSWORD_MAX_LENGTH } from '../../../core/auth/password.service.js';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

/** Add an admin: an existing user by their email, or a new person. */
export class InviteAdminDto {
  @ApiProperty({ example: 'lin@example.org' })
  @Transform(trim)
  @IsEmail({}, { message: 'Enter a valid email address.' })
  @MaxLength(254)
  email: string;

  @ApiPropertyOptional({
    description:
      'For a new person (an existing user keeps the name on their profile).',
  })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  firstName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  lastName?: string;
}

export class AdminInviteTokenQuery {
  @ApiProperty()
  @IsString()
  @MinLength(10)
  @MaxLength(200)
  token: string;
}

export class AcceptAdminInviteDto extends AdminInviteTokenQuery {
  @ApiPropertyOptional({
    description:
      'Required when the invitation says needsPassword (a new person, or an account without a password).',
  })
  @IsOptional()
  @IsString()
  @MaxLength(PASSWORD_MAX_LENGTH)
  password?: string;
}

export class AdminTeamMember {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty() name: string;
  @ApiProperty({ nullable: true, type: String }) email: string | null;
  @ApiProperty({ nullable: true, type: String }) photoPath: string | null;
  @ApiProperty({ description: 'May add admins and take admin access away.' })
  mainAdmin: boolean;
  @ApiProperty({
    description:
      'Made admin from an existing user account: they also use the user app.',
  })
  alsoUser: boolean;
  @ApiProperty() twoStepOn: boolean;
  @ApiProperty() status: string;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' })
  lastSignInAt: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    format: 'date-time',
    description:
      'When they accepted the invitation (null for the first admins).',
  })
  adminSince: string | null;
  @ApiProperty({ nullable: true, type: String })
  addedBy: string | null;
}

export class AdminTeamInvite {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty() email: string;
  @ApiProperty() name: string;
  @ApiProperty({ description: 'An existing user is being made admin.' })
  existingUser: boolean;
  @ApiProperty({ nullable: true, type: String }) invitedBy: string | null;
  @ApiProperty({ format: 'date-time' }) sentAt: string;
  @ApiProperty({ format: 'date-time' }) expiresAt: string;
  @ApiProperty({ description: 'The link has expired: resend it.' })
  expired: boolean;
}

export class AdminTeamResponse {
  @ApiProperty({
    description:
      'The signed-in admin is a main admin: may add admins, resend or cancel invitations and take access away.',
  })
  canManage: boolean;
  @ApiProperty({ type: [AdminTeamMember] }) admins: AdminTeamMember[];
  @ApiProperty({ type: [AdminTeamInvite] }) invites: AdminTeamInvite[];
}

export class AdminInvitePreview {
  @ApiProperty() email: string;
  @ApiProperty() name: string;
  @ApiProperty({ nullable: true, type: String }) invitedBy: string | null;
  @ApiProperty({
    description: 'The person already has a Smartconferu account.',
  })
  existingAccount: boolean;
  @ApiProperty({ description: 'A password must be chosen to accept.' })
  needsPassword: boolean;
}
