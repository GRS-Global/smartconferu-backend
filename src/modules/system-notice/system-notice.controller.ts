import { Body, Controller, Delete, Get, Put } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { AuthUser } from '../../core/auth/auth-user.js';
import { CurrentUser, Public } from '../../core/auth/auth.decorators.js';
import { Client, type ClientInfo } from '../../core/http/client-info.js';
import { SuperAdminOnly } from '../../core/rbac/super-admin.guard.js';
import {
  AdminSystemNoticeResponse,
  ShowSystemNoticeDto,
  ShowUpdatingScreenDto,
  SystemNoticeResponse,
} from './dto/system-notice.dto.js';
import { SystemNoticeService } from './system-notice.service.js';

/** The update notice every screen shows at the top, signed in or not. */
@ApiTags('system-notice')
@Controller('system-notice')
export class SystemNoticeController {
  constructor(private readonly notices: SystemNoticeService) {}

  @Get()
  @Public()
  @ApiOperation({
    summary:
      'The system update notice for the top of every screen, and whether to show the "System is updating" screen (null: none)',
  })
  @ApiOkResponse({ type: SystemNoticeResponse })
  async current(): Promise<SystemNoticeResponse> {
    return this.notices.current();
  }
}

/** Super Admin: warn everyone before an update. */
@ApiTags('admin')
@ApiBearerAuth()
@SuperAdminOnly()
@Controller('admin/system-notice')
export class AdminSystemNoticeController {
  constructor(private readonly notices: SystemNoticeService) {}

  @Get()
  @ApiOperation({
    summary: 'The system update notice: the last message, shown or not',
  })
  @ApiOkResponse({ type: AdminSystemNoticeResponse })
  async get(): Promise<AdminSystemNoticeResponse> {
    return this.notices.forAdmin();
  }

  @Put()
  @ApiOperation({
    summary:
      'Show the notice to everyone now (every open screen gets it at once)',
  })
  @ApiOkResponse({ type: AdminSystemNoticeResponse })
  async show(
    @CurrentUser() admin: AuthUser,
    @Body() dto: ShowSystemNoticeDto,
    @Client() client: ClientInfo,
  ): Promise<AdminSystemNoticeResponse> {
    return this.notices.show(admin, dto, client);
  }

  @Delete()
  @ApiOperation({ summary: 'Turn the notice off for everyone' })
  @ApiOkResponse({ type: AdminSystemNoticeResponse })
  async hide(
    @CurrentUser() admin: AuthUser,
    @Client() client: ClientInfo,
  ): Promise<AdminSystemNoticeResponse> {
    return this.notices.hide(admin, client);
  }

  @Put('updating-screen')
  @ApiOperation({
    summary:
      'Show the "System is updating" screen on every screen now, until turned off or for { minutes }',
  })
  @ApiOkResponse({ type: AdminSystemNoticeResponse })
  async startUpdating(
    @CurrentUser() admin: AuthUser,
    @Body() dto: ShowUpdatingScreenDto,
    @Client() client: ClientInfo,
  ): Promise<AdminSystemNoticeResponse> {
    return this.notices.startUpdating(admin, dto, client);
  }

  @Delete('updating-screen')
  @ApiOperation({
    summary:
      'Turn the "System is updating" screen off (every screen shows "We are back")',
  })
  @ApiOkResponse({ type: AdminSystemNoticeResponse })
  async stopUpdating(
    @CurrentUser() admin: AuthUser,
    @Client() client: ClientInfo,
  ): Promise<AdminSystemNoticeResponse> {
    return this.notices.stopUpdating(admin, client);
  }
}
