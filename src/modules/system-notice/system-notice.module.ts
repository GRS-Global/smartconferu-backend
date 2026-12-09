import { Module } from '@nestjs/common';
import {
  AdminSystemNoticeController,
  SystemNoticeController,
} from './system-notice.controller.js';
import { SystemNoticeService } from './system-notice.service.js';

/** The Super Admin's system update notice, shown at the top of every screen. */
@Module({
  controllers: [SystemNoticeController, AdminSystemNoticeController],
  providers: [SystemNoticeService],
})
export class SystemNoticeModule {}
