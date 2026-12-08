import { Body, Controller, Get, Put } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { AuthUser } from '../../core/auth/auth-user.js';
import { CurrentUser } from '../../core/auth/auth.decorators.js';
import { ConferenceRef } from '../../core/http/conference-ref.pipe.js';
import { AnalyticsService } from './analytics.service.js';
import { AnalyticsResponse } from './dto/analytics.response.js';
import { SaveRoundsDto } from './dto/rounds.dto.js';
import type { RoundDef } from './rounds.calc.js';
import { ReviewAnalyticsService } from './review-analytics.service.js';
import type { ReviewAnalytics } from './review-analytics.types.js';

@ApiTags('analytics')
@ApiBearerAuth()
@Controller('conferences/:conferenceId/analytics')
export class AnalyticsController {
  constructor(
    private readonly analytics: AnalyticsService,
    private readonly reviewAnalytics: ReviewAnalyticsService,
  ) {}

  @Get()
  @ApiOperation({
    summary:
      "The chair's Analytics page in one call: summary, submissions over time, decisions, keywords, authors, institutions, countries and regions, worked out from the conference's submitted papers (chairs; the :conferenceId may be the slug)",
  })
  @ApiOkResponse({ type: AnalyticsResponse })
  get(
    @CurrentUser() user: AuthUser,
    @ConferenceRef() conferenceId: string,
  ): Promise<AnalyticsResponse> {
    return this.analytics.get(user, conferenceId);
  }

  @Put('rounds')
  @ApiOperation({
    summary:
      "Save the chair's submission rounds (name + first and last day) shown in the Rounds tab of Analytics; the whole list is replaced, an empty list removes them. Rounds must not overlap (chairs)",
  })
  @ApiOkResponse({ type: Object })
  saveRounds(
    @CurrentUser() user: AuthUser,
    @ConferenceRef() conferenceId: string,
    @Body() dto: SaveRoundsDto,
  ): Promise<RoundDef[]> {
    return this.analytics.saveRounds(user, conferenceId, dto.rounds);
  }

  @Get('reviews')
  @ApiOperation({
    summary:
      "The Review tab of the chair's Analytics page: review progress, reviewer workload, recommendations, confidence, scores and where reviewers disagree (current review round; chairs only)",
  })
  @ApiOkResponse({ type: Object })
  reviews(
    @CurrentUser() user: AuthUser,
    @ConferenceRef() conferenceId: string,
  ): Promise<ReviewAnalytics> {
    return this.reviewAnalytics.get(user, conferenceId);
  }
}
