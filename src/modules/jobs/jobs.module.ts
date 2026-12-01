import { Module } from '@nestjs/common';
import { AiModule } from '../ai/ai.module.js';
import { ReviewsModule } from '../reviews/reviews.module.js';
import { SubmissionsModule } from '../submissions/submissions.module.js';
import { JobsRunner } from './jobs.runner.js';

/** The background jobs (review and screening reminders, cleanup). */
@Module({
  imports: [ReviewsModule, SubmissionsModule, AiModule],
  providers: [JobsRunner],
  exports: [JobsRunner],
})
export class JobsModule {}
