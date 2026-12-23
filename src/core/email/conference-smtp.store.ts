import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { eq, sql } from 'drizzle-orm';
import type { Env } from '../../config/env.js';
import { decrypt, encrypt } from '../auth/secrets.js';
import { DatabaseService } from '../database/database.service.js';
import {
  conferenceSmtpSettings,
  platformSettings,
} from '../database/schema/index.js';
import { SmtpTransport, type SmtpSettings } from './email.transport.js';

type SmtpRow = typeof conferenceSmtpSettings.$inferSelect;

/** What the email worker needs to send one conference's email through the conference's own server. */
export interface ActiveSmtp {
  transport: SmtpTransport;
  /** `"Name" <address>`. */
  from: string;
  replyTo: string | null;
}

/** true for loopback, private, link-local and other addresses that are not on the public internet. */
export function isPrivateAddress(address: string): boolean {
  const a = address.toLowerCase();
  if (a.includes(':')) {
    if (a.startsWith('::ffff:')) return isPrivateAddress(a.slice(7));
    return (
      a === '::1' ||
      a === '::' ||
      a.startsWith('fc') ||
      a.startsWith('fd') ||
      a.startsWith('fe8') ||
      a.startsWith('fe9') ||
      a.startsWith('fea') ||
      a.startsWith('feb')
    );
  }
  const [x, y] = a.split('.').map(Number);
  return (
    x === 0 ||
    x === 10 ||
    x === 127 ||
    (x === 169 && y === 254) ||
    (x === 172 && y >= 16 && y <= 31) ||
    (x === 192 && y === 168) ||
    (x === 100 && y >= 64 && y <= 127) ||
    x >= 224
  );
}

/** `"Name" <address>`, with anything that could break the header taken out. */
export function fromHeader(name: string | null, address: string): string {
  const clean = (name ?? '').replace(/["<>\r\n\\]/g, '').trim();
  return clean ? `"${clean}" <${address}>` : address;
}

/**
 * The conferences' own mail servers (Conference Settings > Email Server): reads and unseals a conference's settings, keeps one
 * SMTP connection per conference, and records how the last delivery went. Used by the email worker; the chair's routes
 * (modules/communications) save the settings through it.
 */
@Injectable()
export class ConferenceSmtpStore {
  private readonly key: Buffer;
  private readonly allowPrivate: boolean;
  private readonly cache = new Map<
    string,
    { stamp: string; transport: SmtpTransport }
  >();

  constructor(
    private readonly database: DatabaseService,
    config: ConfigService<Env, true>,
  ) {
    this.key = Buffer.from(
      config.get('MFA_ENCRYPTION_KEY', { infer: true }),
      'base64',
    );
    this.allowPrivate = config.get('CONFERENCE_SMTP_ALLOW_PRIVATE_HOSTS', {
      infer: true,
    });
  }

  seal(password: string): string {
    return encrypt(this.key, password);
  }

  open(sealed: string): string {
    return decrypt(this.key, sealed);
  }

  /** Makes the transport (tests replace this). */
  build(settings: SmtpSettings): SmtpTransport {
    return new SmtpTransport(settings);
  }

  /** A chair's server must be on the public internet: not this machine, not a private network. */
  async assertHostAllowed(host: string): Promise<void> {
    if (this.allowPrivate) return;
    const addresses = isIP(host)
      ? [host]
      : (await lookup(host, { all: true }).catch(() => [])).map(
          (r) => r.address,
        );
    if (addresses.length === 0) {
      throw new Error(`The server name "${host}" could not be found.`);
    }
    if (addresses.some(isPrivateAddress)) {
      throw new Error(
        'This server address is not on the public internet, so it cannot be used.',
      );
    }
  }

  /** A transport for the saved settings (reused until they change). */
  async transportOf(row: SmtpRow): Promise<SmtpTransport> {
    const stamp = `${row.updatedAt.getTime()}`;
    const cached = this.cache.get(row.conferenceId);
    if (cached?.stamp === stamp) return cached.transport;
    await this.assertHostAllowed(row.host);
    const transport = this.build({
      host: row.host,
      port: row.port,
      secure: row.secure,
      user: row.username,
      pass: this.open(row.passwordEncrypted),
    });
    cached?.transport.close();
    this.cache.set(row.conferenceId, { stamp, transport });
    return transport;
  }

  /** Drops the connection of a conference whose settings changed or were removed. */
  forget(conferenceId: string): void {
    this.cache.get(conferenceId)?.transport.close();
    this.cache.delete(conferenceId);
  }

  async rowOf(conferenceId: string): Promise<SmtpRow | undefined> {
    const [row] = await this.database.db
      .select()
      .from(conferenceSmtpSettings)
      .where(eq(conferenceSmtpSettings.conferenceId, conferenceId));
    return row;
  }

  /** Has the Super Admin made the Email Server available (Platform settings)? Off: every conference sends through the platform's sender. */
  async platformEnabled(): Promise<boolean> {
    try {
      const [row] = await this.database.db
        .select({ on: platformSettings.emailServerEnabled })
        .from(platformSettings)
        .where(eq(platformSettings.id, 1));
      return row?.on ?? false;
    } catch {
      return false;
    }
  }

  /** The server to send a conference's email through, or null when it uses the platform's. Throws when its server cannot be used. */
  async activeFor(conferenceId: string): Promise<ActiveSmtp | null> {
    if (!(await this.platformEnabled())) {
      return null;
    }
    const row = await this.rowOf(conferenceId);
    if (!row?.enabled) {
      this.forget(conferenceId);
      return null;
    }
    return {
      transport: await this.transportOf(row),
      from: fromHeader(row.fromName, row.fromEmail),
      replyTo: row.replyTo,
    };
  }

  /** The last delivery through the conference's server: its error (shown to the chair), or null after a success. */
  async recordResult(
    conferenceId: string,
    error: string | null,
  ): Promise<void> {
    await this.database.db
      .update(conferenceSmtpSettings)
      .set(
        error
          ? { lastError: error.slice(0, 500), lastErrorAt: sql`now()` }
          : { lastError: null, lastErrorAt: null },
      )
      .where(eq(conferenceSmtpSettings.conferenceId, conferenceId));
  }
}
