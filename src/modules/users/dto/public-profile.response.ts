import { ApiProperty } from '@nestjs/swagger';

/** A member's profile as a signed-out visitor sees it (only when the member switched Public profile on). No email, phone or address. */
export class PublicProfileResponse {
  @ApiProperty()
  firstName: string;

  @ApiProperty()
  lastName: string;

  @ApiProperty({ nullable: true, type: String })
  designation: string | null;

  @ApiProperty({ nullable: true, type: String })
  affiliation: string | null;

  @ApiProperty({ nullable: true, type: String })
  country: string | null;

  @ApiProperty({ nullable: true, type: String })
  orcidId: string | null;

  @ApiProperty({
    nullable: true,
    type: String,
    description:
      'Storage path of the photo; read it with GET /files/public?path=.',
  })
  photoPath: string | null;

  @ApiProperty({ format: 'date-time' })
  createdAt: string;

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description:
      'The public part of the profile: bio, links, affiliations, experience, education, memberships, research areas.',
  })
  details: Record<string, unknown>;
}
