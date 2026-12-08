import { ApiProperty } from '@nestjs/swagger';
import type { AnalyticsData } from '../analytics.types.js';

/**
 * Same shape as `AnalyticsData` (analytics.types.ts). The inner objects are plain data, so Swagger shows the groups
 * and the real field list is that type (and `API.md`).
 */
export class AnalyticsResponse implements AnalyticsData {
  @ApiProperty({
    type: Object,
    description:
      'Totals, accepted / rejected, acceptance rate, domestic vs international.',
  })
  summary: AnalyticsData['summary'];

  @ApiProperty({
    type: Object,
    nullable: true,
    description:
      "The chair's submission rounds with what came in during each (null when none are set).",
  })
  rounds: AnalyticsData['rounds'];

  @ApiProperty({
    type: [Object],
    nullable: true,
    description:
      'Running total of papers on each day something was submitted; null with fewer than two days.',
  })
  submissionsOverTime: AnalyticsData['submissionsOverTime'];

  @ApiProperty({ type: Object, nullable: true })
  peakDay: AnalyticsData['peakDay'];

  @ApiProperty()
  submissionWindowDays: number;

  @ApiProperty({ type: [Object], nullable: true })
  submissionsPerDay: AnalyticsData['submissionsPerDay'];

  @ApiProperty({ type: [Object] })
  decisionBreakdown: AnalyticsData['decisionBreakdown'];

  @ApiProperty({ type: [Object], description: 'The 25 most used keywords.' })
  topKeywords: AnalyticsData['topKeywords'];

  @ApiProperty({ type: Object, nullable: true })
  keywordStats: AnalyticsData['keywordStats'];

  @ApiProperty({ type: Object, nullable: true })
  authors: AnalyticsData['authors'];

  @ApiProperty({ type: Object, nullable: true })
  institutions: AnalyticsData['institutions'];

  @ApiProperty({ type: Object, nullable: true })
  countries: AnalyticsData['countries'];

  @ApiProperty({ type: Object, nullable: true })
  region: AnalyticsData['region'];
}
