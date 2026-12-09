import { Controller, Get, Param } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '../../core/auth/auth.decorators.js';
import { PublicProfileResponse } from './dto/public-profile.response.js';
import { UsersService } from './users.service.js';

/** Readable without an account: a member's profile, but only when they switched "Public profile" on. */
@ApiTags('public')
@Public()
@Controller('public/profiles')
export class PublicProfilesController {
  constructor(private readonly users: UsersService) {}

  @Get(':slug')
  @ApiOperation({
    summary:
      "A member's public profile by its address (first-last name in lower case, as in /author/<slug>); 404 when there is none or it is private",
  })
  @ApiOkResponse({ type: PublicProfileResponse })
  get(@Param('slug') slug: string): Promise<PublicProfileResponse> {
    return this.users.getPublicProfile(slug);
  }
}
