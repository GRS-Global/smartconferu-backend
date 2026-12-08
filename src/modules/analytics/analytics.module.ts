import { Module } from '@nestjs/common';
import { AnalyticsController } from './analytics.controller.js';
import { AnalyticsService } from './analytics.service.js';
import { ReviewAnalyticsService } from './review-analytics.service.js';

/** The chair's Analytics page (read only; no tables of its own). */
@Module({
  controllers: [AnalyticsController],
  providers: [AnalyticsService, ReviewAnalyticsService],
})
export class AnalyticsModule {}
