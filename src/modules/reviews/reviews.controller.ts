import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { AuthUser } from '../../core/auth/auth-user.js';
import { CurrentUser } from '../../core/auth/auth.decorators.js';
import { Client, type ClientInfo } from '../../core/http/client-info.js';
import {
  ConferenceRef,
  ConferenceRefPipe,
} from '../../core/http/conference-ref.pipe.js';
import { DecisionsService } from './decisions.service.js';
import { ReviewRoundsService } from './review-rounds.service.js';
import {
  AssignmentResponse,
  AssignReviewersDto,
  DecisionSentResponse,
  DecisionTypeResponse,
  DecisionTypesDto,
  MyAssignmentResponse,
  MyReviewPageResponse,
  MyReviewRowsQuery,
  NotifyAssignedDto,
  NotifyAssignedResponse,
  NotifyDecisionDto,
  PaperReviewsResponse,
  RespondToAssignmentDto,
  ReviewFieldsDto,
  ReviewForPersonDto,
  ReviewOnBehalfDto,
  ReviewerSearchQuery,
  ReviewerSearchResponse,
  ReviewResponse,
  SaveReviewDto,
  SaveReviewResponse,
  ShareReviewDto,
  ReviewFormResponse,
  DecideExtensionDto,
  RequestExtensionDto,
  MessageReviewerDto,
  RemindReviewerDto,
  SetDueDateDto,
  RoundStartResponse,
  StartRoundDto,
} from './dto/review.dto.js';
import { ReviewsService } from './reviews.service.js';

const Id = (name: string) => Param(name, ParseUUIDPipe);

/** A paper's reviews and decision (chairs; reviewers and authors see their part). */
@ApiTags('reviews')
@ApiBearerAuth()
@Controller('submissions/:submissionId')
export class PaperReviewsController {
  constructor(
    private readonly reviews: ReviewsService,
    private readonly decisions: DecisionsService,
    private readonly rounds: ReviewRoundsService,
  ) {}

  @Get('reviews')
  @ApiOperation({
    summary:
      "The paper's reviews: chairs see every assignment, a reviewer their own, authors the reviews shared with them (anonymised)",
  })
  @ApiOkResponse({ type: PaperReviewsResponse })
  list(
    @CurrentUser() user: AuthUser,
    @Id('submissionId') submissionId: string,
  ): Promise<PaperReviewsResponse> {
    return this.reviews.paperReviews(user, submissionId);
  }

  @Post('assignments')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Give the paper to reviewers (chairs). Active reviewers get it now and are emailed; invited ones when they accept the committee invitation.',
  })
  @ApiOkResponse({ type: PaperReviewsResponse })
  assign(
    @CurrentUser() user: AuthUser,
    @Id('submissionId') submissionId: string,
    @Body() dto: AssignReviewersDto,
    @Client() client: ClientInfo,
  ): Promise<PaperReviewsResponse> {
    return this.reviews.assign(user, submissionId, dto, client);
  }

  @Post('review-rounds')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Send the revised version to the reviewers of the earlier one (chairs): a new review round. Only for a paper whose new version has cleared the checks; the conference does it by itself unless its setting says otherwise.',
  })
  @ApiOkResponse({ type: RoundStartResponse })
  startRound(
    @CurrentUser() user: AuthUser,
    @Id('submissionId') submissionId: string,
    @Body() dto: StartRoundDto,
    @Client() client: ClientInfo,
  ): Promise<RoundStartResponse> {
    return this.rounds.startNow(user, submissionId, dto, client);
  }

  @Put('chair-review')
  @ApiOperation({
    summary:
      "Review the paper as the chair (the first save creates the chair's review)",
  })
  @ApiOkResponse({ type: AssignmentResponse })
  chairReview(
    @CurrentUser() user: AuthUser,
    @Id('submissionId') submissionId: string,
    @Body() dto: ReviewFieldsDto,
    @Client() client: ClientInfo,
  ): Promise<AssignmentResponse> {
    return this.reviews.chairReview(user, submissionId, dto, client);
  }

  @Get('reviewer-search')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'People a chair can add a review for: the reviewers of the conferences they chair, by name or email, and any account by its full email address',
  })
  @ApiOkResponse({ type: ReviewerSearchResponse })
  searchReviewers(
    @CurrentUser() user: AuthUser,
    @Id('submissionId') submissionId: string,
    @Query() query: ReviewerSearchQuery,
  ): Promise<ReviewerSearchResponse> {
    return this.reviews.searchReviewers(user, submissionId, query.q ?? '');
  }

  @Post('reviews-on-behalf')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Add a review for someone by email (chairs): they join the paper as a reviewer, get an account when they have none, and are told. The review is saved as theirs.',
  })
  @ApiOkResponse({ type: AssignmentResponse })
  reviewForPerson(
    @CurrentUser() user: AuthUser,
    @Id('submissionId') submissionId: string,
    @Body() dto: ReviewForPersonDto,
    @Client() client: ClientInfo,
  ): Promise<AssignmentResponse> {
    return this.reviews.reviewForPerson(user, submissionId, dto, client);
  }

  @Post('decision/notify')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Send the recorded decision to the authors (chairs): their bell and email, with the reviews shared; the final decision to the reviewers',
  })
  @ApiOkResponse({ type: DecisionSentResponse })
  notify(
    @CurrentUser() user: AuthUser,
    @Id('submissionId') submissionId: string,
    @Body() dto: NotifyDecisionDto,
    @Client() client: ClientInfo,
  ): Promise<DecisionSentResponse> {
    return this.decisions.notify(user, submissionId, dto, client);
  }
}

/** One review assignment: the reviewer's answer and form, or a chair taking it back. */
@ApiTags('reviews')
@ApiBearerAuth()
@Controller('assignments')
export class AssignmentsController {
  constructor(private readonly reviews: ReviewsService) {}

  @Get(':assignmentId')
  @ApiOperation({
    summary: 'One assignment with its review (its reviewer, or a chair)',
  })
  @ApiOkResponse({ type: AssignmentResponse })
  get(
    @CurrentUser() user: AuthUser,
    @Id('assignmentId') assignmentId: string,
  ): Promise<AssignmentResponse> {
    return this.reviews.assignment(user, assignmentId);
  }

  @Get(':assignmentId/review-form')
  @ApiOperation({
    summary:
      "The review form of this assignment: the conference's own form and instructions, and the decision once the authors were told (its reviewer, or a chair)",
  })
  @ApiOkResponse({ type: ReviewFormResponse })
  reviewForm(
    @CurrentUser() user: AuthUser,
    @Id('assignmentId') assignmentId: string,
  ): Promise<ReviewFormResponse> {
    return this.reviews.reviewForm(user, assignmentId);
  }

  @Post(':assignmentId/remind')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary:
      'Remind this reviewer about this paper (chairs): a bell and an email, with an optional note. Only while the review is not sent.',
  })
  @ApiNoContentResponse()
  async remind(
    @CurrentUser() user: AuthUser,
    @Id('assignmentId') assignmentId: string,
    @Body() dto: RemindReviewerDto,
    @Client() client: ClientInfo,
  ): Promise<void> {
    await this.reviews.remind(user, assignmentId, dto, client);
  }

  @Post(':assignmentId/message')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary:
      'Write to this reviewer about this paper (chairs): a bell and an email.',
  })
  @ApiNoContentResponse()
  async message(
    @CurrentUser() user: AuthUser,
    @Id('assignmentId') assignmentId: string,
    @Body() dto: MessageReviewerDto,
    @Client() client: ClientInfo,
  ): Promise<void> {
    await this.reviews.messageReviewer(user, assignmentId, dto, client);
  }

  @Patch(':assignmentId/due-date')
  @ApiOperation({
    summary:
      "Move this reviewer's deadline on this paper (chairs). The reviewer is told.",
  })
  @ApiOkResponse({ type: AssignmentResponse })
  setDueDate(
    @CurrentUser() user: AuthUser,
    @Id('assignmentId') assignmentId: string,
    @Body() dto: SetDueDateDto,
    @Client() client: ClientInfo,
  ): Promise<AssignmentResponse> {
    return this.reviews.setDueDate(user, assignmentId, dto, client);
  }

  @Post(':assignmentId/extension-request')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "Ask the chairs for more time: the new deadline asked for and why (the assignment's reviewer). One request may wait at a time.",
  })
  @ApiOkResponse({ type: AssignmentResponse })
  requestExtension(
    @CurrentUser() user: AuthUser,
    @Id('assignmentId') assignmentId: string,
    @Body() dto: RequestExtensionDto,
    @Client() client: ClientInfo,
  ): Promise<AssignmentResponse> {
    return this.reviews.requestExtension(user, assignmentId, dto, client);
  }

  @Post(':assignmentId/respond')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Accept or decline a paper given to me (chairs hear about a decline)',
  })
  @ApiOkResponse({ type: AssignmentResponse })
  respond(
    @CurrentUser() user: AuthUser,
    @Id('assignmentId') assignmentId: string,
    @Body() dto: RespondToAssignmentDto,
    @Client() client: ClientInfo,
  ): Promise<AssignmentResponse> {
    return this.reviews.respond(user, assignmentId, dto, client);
  }

  @Put(':assignmentId/review')
  @ApiOperation({
    summary:
      'Save my review as a draft, or send it. A sent review can be corrected until the paper has a decision.',
  })
  @ApiOkResponse({ type: SaveReviewResponse })
  saveReview(
    @CurrentUser() user: AuthUser,
    @Id('assignmentId') assignmentId: string,
    @Body() dto: SaveReviewDto,
    @Client() client: ClientInfo,
  ): Promise<SaveReviewResponse> {
    return this.reviews.saveReview(user, assignmentId, dto, client);
  }

  @Put(':assignmentId/review-on-behalf')
  @ApiOperation({
    summary:
      "Add the review of a reviewer who hasn't sent one, on their behalf (chairs). It is saved as their review and they are told.",
  })
  @ApiOkResponse({ type: AssignmentResponse })
  reviewOnBehalf(
    @CurrentUser() user: AuthUser,
    @Id('assignmentId') assignmentId: string,
    @Body() dto: ReviewOnBehalfDto,
    @Client() client: ClientInfo,
  ): Promise<AssignmentResponse> {
    return this.reviews.reviewOnBehalf(user, assignmentId, dto, client);
  }

  @Delete(':assignmentId')
  @ApiOperation({
    summary:
      'Take the paper away from this reviewer (chairs). A sent review stays on record but no longer counts.',
  })
  @ApiOkResponse({ type: PaperReviewsResponse })
  unassign(
    @CurrentUser() user: AuthUser,
    @Id('assignmentId') assignmentId: string,
    @Client() client: ClientInfo,
  ): Promise<PaperReviewsResponse> {
    return this.reviews.unassign(user, assignmentId, client);
  }
}

/** A reviewer's "Ask for more time", as a chair answers it. */
@ApiTags('reviews')
@ApiBearerAuth()
@Controller('extension-requests')
export class ExtensionRequestsController {
  constructor(private readonly reviews: ReviewsService) {}

  @Post(':extensionId/decision')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "Approve (the reviewer's deadline moves to the date asked for) or decline a request that is waiting (chairs). The reviewer is told.",
  })
  @ApiOkResponse({ type: AssignmentResponse })
  decide(
    @CurrentUser() user: AuthUser,
    @Id('extensionId') extensionId: string,
    @Body() dto: DecideExtensionDto,
    @Client() client: ClientInfo,
  ): Promise<AssignmentResponse> {
    return this.reviews.decideExtension(user, extensionId, dto, client);
  }
}

/** Papers waiting for an invited reviewer. */
@ApiTags('reviews')
@ApiBearerAuth()
@Controller('pending-assignments')
export class PendingAssignmentsController {
  constructor(private readonly reviews: ReviewsService) {}

  @Delete(':pendingId')
  @ApiOperation({
    summary: 'Drop a paper waiting for an invited reviewer (chairs)',
  })
  @ApiOkResponse({ type: PaperReviewsResponse })
  remove(
    @CurrentUser() user: AuthUser,
    @Id('pendingId') pendingId: string,
    @Client() client: ClientInfo,
  ): Promise<PaperReviewsResponse> {
    return this.reviews.removePending(user, pendingId, client);
  }
}

/** One email for the several papers a chair gave a reviewer in one go. */
@ApiTags('reviews')
@ApiBearerAuth()
@Controller('conferences/:conferenceId/review-assignments')
export class ConferenceAssignmentsController {
  constructor(private readonly reviews: ReviewsService) {}

  @Post('notify')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Email a reviewer ONE message listing the papers just given to them (chairs). Pair it with assignments sent with holdEmail.',
  })
  @ApiOkResponse({ type: NotifyAssignedResponse })
  notify(
    @CurrentUser() user: AuthUser,
    @ConferenceRef() conferenceId: string,
    @Body() dto: NotifyAssignedDto,
  ): Promise<NotifyAssignedResponse> {
    return this.reviews.notifyAssigned(user, conferenceId, dto);
  }
}

/** A sent review, as a chair handles it. */
@ApiTags('reviews')
@ApiBearerAuth()
@Controller('reviews')
export class ChairReviewsController {
  constructor(private readonly reviews: ReviewsService) {}

  @Put(':reviewId')
  @ApiOperation({
    summary: "Correct a reviewer's sent review (chairs). The reviewer is told.",
  })
  @ApiOkResponse({ type: AssignmentResponse })
  edit(
    @CurrentUser() user: AuthUser,
    @Id('reviewId') reviewId: string,
    @Body() dto: ReviewFieldsDto,
    @Client() client: ClientInfo,
  ): Promise<AssignmentResponse> {
    return this.reviews.chairEdit(user, reviewId, dto, client);
  }

  @Patch(':reviewId/shared')
  @ApiOperation({
    summary:
      'Show this review to the authors (anonymised), or hide it (chairs)',
  })
  @ApiOkResponse({ type: ReviewResponse })
  share(
    @CurrentUser() user: AuthUser,
    @Id('reviewId') reviewId: string,
    @Body() dto: ShareReviewDto,
    @Client() client: ClientInfo,
  ): Promise<ReviewResponse> {
    return this.reviews.share(user, reviewId, dto.shared, client);
  }
}

/** The reviewer's own queue. */
@ApiTags('reviews')
@ApiBearerAuth()
@Controller('me/review-assignments')
export class MyReviewsController {
  constructor(private readonly reviews: ReviewsService) {}

  @Get('rows')
  @ApiOperation({
    summary:
      'My Reviews / the reviewer Dashboard in one conference, one page at a time: tab, search, column filters and sort on the server, with the counts of the whole list',
  })
  @ApiOkResponse({ type: MyReviewPageResponse })
  rows(
    @CurrentUser() user: AuthUser,
    @Query('conferenceId', ConferenceRefPipe) conferenceId: string,
    @Query() query: MyReviewRowsQuery,
  ): Promise<MyReviewPageResponse> {
    return this.reviews.myAssignmentPage(user, conferenceId, query);
  }

  @Get()
  @ApiQuery({ name: 'conferenceId', required: false, type: String })
  @ApiOperation({
    summary: 'Papers given to me to review (in one conference, or all)',
  })
  @ApiOkResponse({ type: [MyAssignmentResponse] })
  list(
    @CurrentUser() user: AuthUser,
    @Query('conferenceId', ConferenceRefPipe)
    conferenceId?: string,
  ): Promise<MyAssignmentResponse[]> {
    return this.reviews.myAssignments(user, conferenceId);
  }
}

/** What a decision is called in a conference. */
@ApiTags('reviews')
@ApiBearerAuth()
@Controller('conferences/:conferenceId/decision-types')
export class DecisionTypesController {
  constructor(private readonly decisions: DecisionsService) {}

  @Get()
  @ApiOperation({ summary: "The conference's decision types, in order" })
  @ApiOkResponse({ type: [DecisionTypeResponse] })
  list(
    @CurrentUser() user: AuthUser,
    @ConferenceRef() conferenceId: string,
  ): Promise<DecisionTypeResponse[]> {
    return this.decisions.decisionTypes(user, conferenceId);
  }

  @Put()
  @ApiOperation({
    summary: 'Replace the list (chairs). Types a paper uses cannot be removed.',
  })
  @ApiOkResponse({ type: [DecisionTypeResponse] })
  replace(
    @CurrentUser() user: AuthUser,
    @ConferenceRef() conferenceId: string,
    @Body() dto: DecisionTypesDto,
    @Client() client: ClientInfo,
  ): Promise<DecisionTypeResponse[]> {
    return this.decisions.replaceDecisionTypes(user, conferenceId, dto, client);
  }
}
