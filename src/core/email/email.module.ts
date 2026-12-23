import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env.js';
import { ConferenceSmtpStore } from './conference-smtp.store.js';
import { EmailQueueService } from './email-queue.service.js';
import { EmailRecipientsService } from './email-recipients.service.js';
import { EmailWorker } from './email-worker.service.js';
import { EmailService } from './email.service.js';
import {
  EmailTransport,
  LogTransport,
  ResendTransport,
  SmtpTransport,
} from './email.transport.js';

/**
 * Email. Two ways to send:
 * - EmailService.send: right away, for account emails the user is waiting for (codes, links);
 * - EmailQueueService.enqueue: queued with the change it reports and sent by EmailWorker, for
 *   everything about conferences, papers and reviews (one email or thousands).
 */
@Global()
@Module({
  providers: [
    {
      provide: EmailTransport,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => {
        const kind = config.get('EMAIL_TRANSPORT', { infer: true });
        if (kind === 'smtp') {
          return new SmtpTransport({
            host: config.get('SMTP_HOST', { infer: true }) ?? '',
            port: config.get('SMTP_PORT', { infer: true }),
            secure: config.get('SMTP_SECURE', { infer: true }),
            user: config.get('SMTP_USER', { infer: true }) ?? '',
            pass: config.get('SMTP_PASS', { infer: true }) ?? '',
          });
        }
        return kind === 'resend'
          ? new ResendTransport(
              config.get('RESEND_API_KEY', { infer: true }) ?? '',
            )
          : new LogTransport();
      },
    },
    EmailService,
    EmailQueueService,
    EmailRecipientsService,
    ConferenceSmtpStore,
    EmailWorker,
  ],
  // EmailTransport and EmailWorker are exported so tests can read the outbox and send the queue.
  exports: [
    EmailService,
    EmailTransport,
    EmailQueueService,
    EmailRecipientsService,
    ConferenceSmtpStore,
    EmailWorker,
  ],
})
export class EmailModule {}
