import { Global, Module } from '@nestjs/common';
import {
  PlatformFeaturesController,
  PlatformSettingsController,
} from './platform-settings.controller.js';
import { PlatformSettingsService } from './platform-settings.service.js';

/** The Super Admin's platform-wide switches (read by other modules, e.g. "Switch account" in auth). */
@Global()
@Module({
  controllers: [PlatformSettingsController, PlatformFeaturesController],
  providers: [PlatformSettingsService],
  exports: [PlatformSettingsService],
})
export class PlatformSettingsModule {}
