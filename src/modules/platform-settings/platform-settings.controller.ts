import { Body, Controller, Get, Put } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { AuthUser } from '../../core/auth/auth-user.js';
import { CurrentUser } from '../../core/auth/auth.decorators.js';
import { Client, type ClientInfo } from '../../core/http/client-info.js';
import { SuperAdminOnly } from '../../core/rbac/super-admin.guard.js';
import {
  PlatformFeaturesResponse,
  PlatformSettingsResponse,
  UpdatePlatformSettingsDto,
} from './dto/platform-settings.dto.js';
import { PlatformSettingsService } from './platform-settings.service.js';

/** Super Admin: platform-wide switches. */
@ApiTags('admin')
@ApiBearerAuth()
@SuperAdminOnly()
@Controller('admin/platform-settings')
export class PlatformSettingsController {
  constructor(private readonly settings: PlatformSettingsService) {}

  @Get()
  @ApiOperation({ summary: 'The platform-wide switches' })
  @ApiOkResponse({ type: PlatformSettingsResponse })
  async get(): Promise<PlatformSettingsResponse> {
    return this.settings.forAdmin();
  }

  @Put()
  @ApiOperation({
    summary:
      'Change the platform-wide switches. Turning "Switch account" off signs out every parked account at once.',
  })
  @ApiOkResponse({ type: PlatformSettingsResponse })
  async update(
    @CurrentUser() admin: AuthUser,
    @Body() dto: UpdatePlatformSettingsDto,
    @Client() client: ClientInfo,
  ): Promise<PlatformSettingsResponse> {
    return this.settings.update(admin, dto, client);
  }
}

/** Which optional features the Super Admin has switched on; any signed-in screen may ask (it hides what is off). */
@ApiTags('platform')
@ApiBearerAuth()
@Controller('platform')
export class PlatformFeaturesController {
  constructor(private readonly settings: PlatformSettingsService) {}

  @Get('features')
  @ApiOperation({ summary: 'The optional features that are switched on' })
  @ApiOkResponse({ type: PlatformFeaturesResponse })
  async features(): Promise<PlatformFeaturesResponse> {
    return { emailServer: await this.settings.emailServerEnabled() };
  }
}
