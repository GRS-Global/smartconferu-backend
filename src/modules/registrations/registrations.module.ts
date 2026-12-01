import { Module } from '@nestjs/common';
import { SubmissionsModule } from '../submissions/submissions.module.js';
import {
  ParticipationController,
  PublicReceiptsController,
} from './participation.controller.js';
import { ParticipantsController } from './participants.controller.js';
import { ParticipantsRepository } from './participants.repository.js';
import { ParticipantsService } from './participants.service.js';
import { ParticipationService } from './participation.service.js';
import { ReceiptDesignsService } from './receipt-designs.service.js';
import { ReceiptSignaturesService } from './receipt-signatures.service.js';
import { ReceiptsRepository } from './receipts.repository.js';
import { ReceiptsService } from './receipts.service.js';
import { RegistrationImportService } from './registration-import.service.js';

/**
 * Registrations of a conference: every author's (and participant's) own payment, imports, the
 * receipts and their settings, and the participation form. A paper's attendance lives in
 * submissions.
 */
@Module({
  imports: [SubmissionsModule],
  controllers: [
    ParticipantsController,
    ParticipationController,
    PublicReceiptsController,
  ],
  providers: [
    ParticipantsRepository,
    ParticipantsService,
    RegistrationImportService,
    ReceiptsRepository,
    ReceiptsService,
    ParticipationService,
    ReceiptSignaturesService,
    ReceiptDesignsService,
  ],
})
export class RegistrationsModule {}
