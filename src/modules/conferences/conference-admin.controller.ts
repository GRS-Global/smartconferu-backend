import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsOptional,
  IsUUID,
} from 'class-validator';
import type { AuthUser } from '../../core/auth/auth-user.js';
import { CurrentUser } from '../../core/auth/auth.decorators.js';
import { Client, type ClientInfo } from '../../core/http/client-info.js';
import { ConferenceRef } from '../../core/http/conference-ref.pipe.js';
import { QueueRowsQuery } from '../../core/http/queue-page.js';
import { StepUp } from '../../core/rbac/step-up.guard.js';
import { SuperAdminOnly } from '../../core/rbac/super-admin.guard.js';
import { ConferenceAdminService } from './conference-admin.service.js';
import { LicenseService } from './license.service.js';
import {
  AdminCfpPageResponse,
  AdminCfpResponse,
  AdminConferenceOverviewResponse,
  AdminConferencePageQuery,
  AdminConferencePageResponse,
  AdminConferenceRow,
  AdminRequestPageResponse,
  PendingItemsResponse,
  ConferenceStatusQuery,
  AskInfoDto,
  DecisionDto,
  LicenseExpiryDto,
  SuspendDto,
  DeletionRequestResponse,
} from './dto/conference.dto.js';

const DELETION_STATUSES = ['pending', 'approved', 'rejected', 'cancelled'];

class DeletionRequestQuery {
  @ApiPropertyOptional({ enum: DELETION_STATUSES })
  @IsOptional()
  @IsIn(DELETION_STATUSES)
  status?: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Only the requests this person made.',
  })
  @IsOptional()
  @IsUUID()
  requestedBy?: string;

  @ApiPropertyOptional({
    description:
      'Comma-separated conference ids (at most 100): only the requests about these conferences.',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.split(',').filter(Boolean) : value,
  )
  @IsArray()
  @ArrayMaxSize(100)
  @IsUUID('all', { each: true })
  conferenceIds?: string[];
}

const CFP_STATES = [
  'draft',
  'in_review',
  'published',
  'rejected',
  'closed',
] as const;

class CfpStateQuery {
  @ApiPropertyOptional({ enum: CFP_STATES, default: 'in_review' })
  @IsOptional()
  @IsIn(CFP_STATES)
  status?: (typeof CFP_STATES)[number];
}

/** The super admin console: conference requests and deletion requests. */
@ApiTags('admin')
@ApiBearerAuth()
@SuperAdminOnly()
@Controller('admin')
export class ConferenceAdminController {
  constructor(
    private readonly admin: ConferenceAdminService,
    private readonly license: LicenseService,
  ) {}

  @Post('conferences/:conferenceId/license')
  @StepUp()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary:
      'Extend the license directly (the conference page): it runs until the date; the chairs are told',
  })
  @ApiNoContentResponse()
  extendLicense(
    @CurrentUser() user: AuthUser,
    @ConferenceRef() conferenceId: string,
    @Body() dto: LicenseExpiryDto,
    @Client() client: ClientInfo,
  ): Promise<void> {
    return this.license.setExpiry(user, conferenceId, dto.expiry, client);
  }

  @Get('conferences')
  @ApiOperation({ summary: 'Every conference, with who asked for it' })
  @ApiOkResponse({ type: [AdminConferenceRow] })
  list(@Query() query: ConferenceStatusQuery): Promise<AdminConferenceRow[]> {
    return this.admin.list(query.status);
  }

  @Get('conference-rows')
  @ApiOperation({
    summary:
      'One page of the Conferences list: filters, sort, the counts for the tiles and the countries',
  })
  @ApiOkResponse({ type: AdminConferencePageResponse })
  listPage(
    @Query() query: AdminConferencePageQuery,
  ): Promise<AdminConferencePageResponse> {
    return this.admin.listPage(query);
  }

  @Get('conference-overview')
  @ApiOperation({
    summary:
      'The dashboard’s conference figures: live, trial, waiting, stages, licenses ending first',
  })
  @ApiOkResponse({ type: AdminConferenceOverviewResponse })
  overview(): Promise<AdminConferenceOverviewResponse> {
    return this.admin.overview();
  }

  @Get('conferences/:conferenceId')
  @ApiOperation({ summary: 'One conference as the console shows it' })
  @ApiOkResponse({ type: AdminConferenceRow })
  one(@ConferenceRef() conferenceId: string): Promise<AdminConferenceRow> {
    return this.admin.getRow(conferenceId);
  }

  @Get('decision-emails')
  @ApiOperation({
    summary:
      'The two decision emails (approved, declined) as plain text, for the decision popup',
  })
  @ApiOkResponse({
    description: '{ approved, declined: { subject, body } }',
  })
  decisionEmails() {
    return this.admin.decisionEmails();
  }

  @Post('conferences/:conferenceId/decision')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Approve or decline a conference request' })
  @ApiNoContentResponse()
  decide(
    @CurrentUser() user: AuthUser,
    @ConferenceRef() conferenceId: string,
    @Body() dto: DecisionDto,
    @Client() client: ClientInfo,
  ): Promise<void> {
    return this.admin.decide(
      user,
      conferenceId,
      dto.approve,
      dto.note,
      client,
      {
        subject: dto.emailSubject,
        body: dto.emailBody,
        saveAsDefault: dto.saveEmailAsDefault,
      },
    );
  }

  @Post('conferences/:conferenceId/suspend')
  @StepUp()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary:
      'Suspend: read-only for its chairs, authors and reviewers until reactivated (needs a step-up)',
  })
  @ApiNoContentResponse()
  suspend(
    @CurrentUser() user: AuthUser,
    @ConferenceRef() conferenceId: string,
    @Body() dto: SuspendDto,
    @Client() client: ClientInfo,
  ): Promise<void> {
    return this.admin.setSuspended(
      user,
      conferenceId,
      true,
      dto.reason,
      client,
    );
  }

  @Post('conferences/:conferenceId/reactivate')
  @StepUp()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Lift a suspension (needs a step-up)' })
  @ApiNoContentResponse()
  reactivate(
    @CurrentUser() user: AuthUser,
    @ConferenceRef() conferenceId: string,
    @Client() client: ClientInfo,
  ): Promise<void> {
    return this.admin.setSuspended(user, conferenceId, false, null, client);
  }

  @Post('conferences/:conferenceId/ask-info')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary:
      '"Ask for info" on a conference request: the chair is notified and emailed; it stays waiting',
  })
  @ApiNoContentResponse()
  askForInfo(
    @CurrentUser() user: AuthUser,
    @ConferenceRef() conferenceId: string,
    @Body() dto: AskInfoDto,
    @Client() client: ClientInfo,
  ): Promise<void> {
    return this.admin.askForInfo(user, conferenceId, dto.message, client);
  }

  @Get('pending-items')
  @ApiOperation({
    summary:
      'What waits for a decision (conference requests, Calls for Papers in review), slim: the 500 oldest of each, oldest first',
  })
  @ApiOkResponse({ type: PendingItemsResponse })
  pendingItems(): Promise<PendingItemsResponse> {
    return this.admin.pendingItems();
  }

  @Get('request-rows')
  @ApiOperation({
    summary:
      'One page of Conference Requests: tab (pending / resolved / all), search, sort (conference, by, dates, location, papers, waiting), limit / offset, tab counts',
  })
  @ApiOkResponse({ type: AdminRequestPageResponse })
  requestRows(
    @Query() query: QueueRowsQuery,
  ): Promise<AdminRequestPageResponse> {
    return this.admin.requestPage(query);
  }

  @Get('cfp-rows')
  @ApiOperation({
    summary:
      'One page of CFP Page Review: tab (pending / resolved / all), search, sort (page, chair, deadline, checks, waiting), limit / offset, tab counts',
  })
  @ApiOkResponse({ type: AdminCfpPageResponse })
  cfpRows(@Query() query: QueueRowsQuery): Promise<AdminCfpPageResponse> {
    return this.admin.cfpPage(query);
  }

  @Get('cfps')
  @ApiOperation({
    summary:
      'Calls for Papers by state (default: the ones waiting for approval), with who asked for the conference',
  })
  @ApiOkResponse({ type: [AdminCfpResponse] })
  listCfps(@Query() query: CfpStateQuery): Promise<AdminCfpResponse[]> {
    return this.admin.listCfps(query.status ?? 'in_review');
  }

  @Post('conferences/:conferenceId/cfp/decision')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary:
      'Approve (submissions open) or decline (with a note) a Call for Papers sent for approval',
  })
  @ApiNoContentResponse()
  decideCfp(
    @CurrentUser() user: AuthUser,
    @ConferenceRef() conferenceId: string,
    @Body() dto: DecisionDto,
    @Client() client: ClientInfo,
  ): Promise<void> {
    return this.admin.decideCfp(
      user,
      conferenceId,
      dto.approve,
      dto.note,
      client,
    );
  }

  @Post('conferences/:conferenceId/undelete')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Bring a deleted conference back (as archived)' })
  @ApiNoContentResponse()
  undelete(
    @CurrentUser() user: AuthUser,
    @ConferenceRef() conferenceId: string,
    @Client() client: ClientInfo,
  ): Promise<void> {
    return this.admin.restoreDeleted(user, conferenceId, client);
  }

  @Get('deletion-requests')
  @ApiOperation({ summary: 'Requests from chairs to delete a conference' })
  @ApiOkResponse({ type: [DeletionRequestResponse] })
  listDeletionRequests(
    @Query() query: DeletionRequestQuery,
  ): Promise<DeletionRequestResponse[]> {
    return this.admin.listDeletionRequests(
      query.status,
      query.requestedBy,
      query.conferenceIds,
    );
  }

  @Post('deletion-requests/:requestId/decision')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Approve (the conference is deleted) or reject a deletion request',
  })
  @ApiNoContentResponse()
  decideDeletion(
    @CurrentUser() user: AuthUser,
    @Param('requestId', ParseUUIDPipe) requestId: string,
    @Body() dto: DecisionDto,
    @Client() client: ClientInfo,
  ): Promise<void> {
    return this.admin.decideDeletion(
      user,
      requestId,
      dto.approve,
      dto.note,
      client,
    );
  }
}
