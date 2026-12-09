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
import { ReviewBoardResponse } from './dto/review.dto.js';
import { ReviewsService } from './reviews.service.js';

@ApiTags('reviews')
@ApiBearerAuth()
@Controller('conferences/:conferenceId/review-board')
export class ReviewBoardController {
  constructor(private readonly reviews: ReviewsService) {}

  @Get()
  @ApiOperation({
    summary:
      "Every submitted paper's reviewers and reviews in one call (chairs; the :conferenceId may be the slug)",
  })
  @ApiOkResponse({ type: ReviewBoardResponse })
  get(
    @CurrentUser() user: AuthUser,
    @ConferenceRef() conferenceId: string,
    @Query('papers') papers?: string,
  ): Promise<ReviewBoardResponse> {
    // `?papers=id,id` keeps the board to those papers (a page of a paged list).
    const only = papers
      ? papers
          .split(',')
          .map((id) => id.trim())
          .filter((id) => /^[0-9a-f-]{36}$/i.test(id))
          .slice(0, 100)
      : undefined;
    return this.reviews.reviewBoard(user, conferenceId, only);
  }
}
