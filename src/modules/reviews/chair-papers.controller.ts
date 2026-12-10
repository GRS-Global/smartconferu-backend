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
import type { ChairDashboard } from './chair-dashboard.js';
import { ChairPapersService } from './chair-papers.service.js';
import {
  ChairPapersQuery,
  ChairPapersResponse,
} from './dto/chair-papers.dto.js';
import {
  ReviewerRowsQuery,
  ReviewerRowsResponse,
  ReviewRowsQuery,
  ReviewRowsResponse,
} from './dto/review-rows.dto.js';

@ApiTags('reviews')
@ApiBearerAuth()
@Controller('conferences/:conferenceId/chair-papers')
export class ChairPapersController {
  constructor(private readonly service: ChairPapersService) {}

  @Get()
  @ApiOperation({
    summary:
      "One page of the chair's paper list (chairs): stage, column filters and sort are applied on the server; `facets` adds the stage counts and dropdown options; `idsOnly` lists every matching id",
  })
  @ApiOkResponse({ type: ChairPapersResponse })
  page(
    @CurrentUser() user: AuthUser,
    @ConferenceRef() conferenceId: string,
    @Query() query: ChairPapersQuery,
  ): Promise<ChairPapersResponse> {
    return this.service.page(user, conferenceId, query);
  }

  @Get('dashboard')
  @ApiOperation({
    summary:
      "The chair's Dashboard figures and short lists (chairs): stage counts, decisions, review progress, score spread, recommendations, borderline papers, recent papers, topics and reviewer workload, worked out on the server",
  })
  @ApiOkResponse({ description: 'See ChairDashboard in chair-dashboard.ts' })
  dashboard(
    @CurrentUser() user: AuthUser,
    @ConferenceRef() conferenceId: string,
  ): Promise<ChairDashboard> {
    return this.service.dashboard(user, conferenceId);
  }

  @Get('review-rows')
  @ApiOperation({
    summary:
      'Peer Review > Manage > Reviews (chairs): one row per reviewer of every submitted paper, searched, filtered, sorted and paged on the server',
  })
  @ApiOkResponse({ type: ReviewRowsResponse })
  reviewRows(
    @CurrentUser() user: AuthUser,
    @ConferenceRef() conferenceId: string,
    @Query() query: ReviewRowsQuery,
  ): Promise<ReviewRowsResponse> {
    return this.service.reviewRows(user, conferenceId, query);
  }

  @Get('reviewer-rows')
  @ApiOperation({
    summary:
      'The Reviewers page (chairs): one row per committee member with their papers and workload, filtered, sorted and paged on the server',
  })
  @ApiOkResponse({ type: ReviewerRowsResponse })
  reviewerRows(
    @CurrentUser() user: AuthUser,
    @ConferenceRef() conferenceId: string,
    @Query() query: ReviewerRowsQuery,
  ): Promise<ReviewerRowsResponse> {
    return this.service.reviewerRows(user, conferenceId, query);
  }
}
