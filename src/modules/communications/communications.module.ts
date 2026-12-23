import { Module } from '@nestjs/common';
import { SubmissionsModule } from '../submissions/submissions.module.js';
import {
  AdminEmailsController,
  ConferenceEmailsController,
  ConferenceSmtpController,
} from './communications.controller.js';
import { CommunicationsService } from './communications.service.js';
import { ConferenceSmtpService } from './conference-smtp.service.js';

/** Email Templates, Email Logs and the chair's own emails. */
@Module({
  imports: [SubmissionsModule],
  controllers: [
    ConferenceEmailsController,
    ConferenceSmtpController,
    AdminEmailsController,
  ],
  providers: [CommunicationsService, ConferenceSmtpService],
})
export class CommunicationsModule {}
