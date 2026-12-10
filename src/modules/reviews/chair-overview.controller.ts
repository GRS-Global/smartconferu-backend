import { Controller, Get, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { AuthUser } from '../../core/auth/auth-user.js';
import { CurrentUser } from '../../core/auth/auth.decorators.js';
import { ConferenceRef } from '../../core/http/conference-ref.pipe.js';
import { ChairOverviewService } from './chair-overview.service.js';
import { ChairOverviewResponse } from './dto/chair-overview.dto.js';

@ApiTags('reviews')
@ApiBearerAuth()
@Controller('conferences/:conferenceId/chair-overview')
export class ChairOverviewController {
  constructor(private readonly overview: ChairOverviewService) {}

  @Get()
  @ApiOperation({
    summary:
      "The chair's conference pages in one call: papers with review progress, decision types, screening settings, CFP state (chairs; the :conferenceId may be the slug). ?papers=none leaves the papers out; ?paper=ICX-12 returns only that paper (its own page).",
  })
  @ApiOkResponse({ type: ChairOverviewResponse })
  get(
    @CurrentUser() user: AuthUser,
    @ConferenceRef() conferenceId: string,
    @Query('papers') papers?: string,
    @Query('paper') paper?: string,
  ): Promise<ChairOverviewResponse> {
    return this.overview.get(
      user,
      conferenceId,
      papers !== 'none',
      paper?.trim() || undefined,
    );
  }
}
