import { MembersRepository } from '../conferences/members.repository.js';
import { Module } from '@nestjs/common';
import { AuthRepository } from '../auth/auth.repository.js';
import { AiModule } from '../ai/ai.module.js';
import { SubmissionsModule } from '../submissions/submissions.module.js';
import { ChairOverviewController } from './chair-overview.controller.js';
import { ChairOverviewService } from './chair-overview.service.js';
import { ChairPapersController } from './chair-papers.controller.js';
import { ChairPapersService } from './chair-papers.service.js';
import { DecisionsService } from './decisions.service.js';
import { ReviewRemindersService } from './reminders/review-reminders.service.js';
import { ReviewNoticesService } from './reminders/review-notices.service.js';
import { ReviewBoardController } from './review-board.controller.js';
import { ReviewEmailsService } from './review-emails.service.js';
import {
  AssignmentsController,
  ChairReviewsController,
  ConferenceAssignmentsController,
  DecisionTypesController,
  ExtensionRequestsController,
  MyReviewsController,
  PaperReviewsController,
  PendingAssignmentsController,
} from './reviews.controller.js';
import { ReviewRoundsRepository } from './review-rounds.repository.js';
import { ReviewRoundsService } from './review-rounds.service.js';
import { ReviewsRepository } from './reviews.repository.js';
import { ReviewsService } from './reviews.service.js';

/** Peer review and sending decisions. */
@Module({
  imports: [SubmissionsModule, AiModule],
  controllers: [
    ExtensionRequestsController,
    MyReviewsController,
    PaperReviewsController,
    AssignmentsController,
    PendingAssignmentsController,
    ChairReviewsController,
    ConferenceAssignmentsController,
    DecisionTypesController,
    ChairOverviewController,
    ChairPapersController,
    ReviewBoardController,
  ],
  providers: [
    ReviewsRepository,
    ReviewRoundsRepository,
    ReviewRoundsService,
    ReviewsService,
    DecisionsService,
    ReviewEmailsService,
    ReviewRemindersService,
    ReviewNoticesService,
    ChairOverviewService,
    ChairPapersService,
    MembersRepository,
    AuthRepository,
  ],
  exports: [ReviewsRepository, ReviewRemindersService, ReviewNoticesService],
})
export class ReviewsModule {}
