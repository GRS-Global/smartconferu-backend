import {
  Body,
  Controller,
  Delete,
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
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { AuthUser } from '../../core/auth/auth-user.js';
import { CurrentUser, Public } from '../../core/auth/auth.decorators.js';
import { Client, type ClientInfo } from '../../core/http/client-info.js';
import { SuperAdminOnly } from '../../core/rbac/super-admin.guard.js';
import { AdminTeamService } from './admin-team.service.js';
import {
  AcceptAdminInviteDto,
  AdminInvitePreview,
  AdminInviteTokenQuery,
  AdminTeamResponse,
  InviteAdminDto,
} from './dto/admin-team.dto.js';

/** The console's admins. Every admin sees the list; only a main admin may change it. */
@ApiTags('admin')
@ApiBearerAuth()
@SuperAdminOnly()
@Controller('admin/admins')
export class AdminTeamController {
  constructor(private readonly team: AdminTeamService) {}

  @Get()
  @ApiOperation({ summary: 'The admins, and the invitations still open' })
  @ApiOkResponse({ type: AdminTeamResponse })
  list(@CurrentUser() admin: AuthUser): Promise<AdminTeamResponse> {
    return this.team.team(admin);
  }

  @Post()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Main admin: add an admin (an existing user by email, or a new person); emails the invitation link',
  })
  @ApiOkResponse({ type: AdminTeamResponse })
  invite(
    @CurrentUser() admin: AuthUser,
    @Body() dto: InviteAdminDto,
    @Client() client: ClientInfo,
  ): Promise<AdminTeamResponse> {
    return this.team.invite(admin, dto, client);
  }

  @Post('invites/:inviteId/resend')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Main admin: send the invitation again (a new link)',
  })
  @ApiOkResponse({ type: AdminTeamResponse })
  resend(
    @CurrentUser() admin: AuthUser,
    @Param('inviteId', ParseUUIDPipe) inviteId: string,
    @Client() client: ClientInfo,
  ): Promise<AdminTeamResponse> {
    return this.team.resend(admin, inviteId, client);
  }

  @Delete('invites/:inviteId')
  @ApiOperation({ summary: 'Main admin: cancel an invitation' })
  @ApiOkResponse({ type: AdminTeamResponse })
  cancel(
    @CurrentUser() admin: AuthUser,
    @Param('inviteId', ParseUUIDPipe) inviteId: string,
    @Client() client: ClientInfo,
  ): Promise<AdminTeamResponse> {
    return this.team.cancel(admin, inviteId, client);
  }

  @Delete(':userId')
  @ApiOperation({
    summary:
      "Main admin: take an admin's access away (not your own, not a main admin's)",
  })
  @ApiOkResponse({ type: AdminTeamResponse })
  remove(
    @CurrentUser() admin: AuthUser,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Client() client: ClientInfo,
  ): Promise<AdminTeamResponse> {
    return this.team.remove(admin, userId, client);
  }
}

/** The emailed invitation link's page: see it, then accept it. */
@ApiTags('admin')
@Public()
@Throttle({ default: { limit: 20, ttl: 60_000 } })
@Controller('admin-invite')
export class AdminInviteController {
  constructor(private readonly team: AdminTeamService) {}

  @Get()
  @ApiOperation({ summary: 'Who the invitation is for (it stays unused)' })
  @ApiOkResponse({ type: AdminInvitePreview })
  preview(@Query() query: AdminInviteTokenQuery): Promise<AdminInvitePreview> {
    return this.team.preview(query.token);
  }

  @Post('accept')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Accept: admin access starts (a new person chooses their password); then sign in to the console',
  })
  @ApiOkResponse({ description: '{ email }' })
  accept(
    @Body() dto: AcceptAdminInviteDto,
    @Client() client: ClientInfo,
  ): Promise<{ email: string }> {
    return this.team.accept(dto, client);
  }
}
