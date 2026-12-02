import { createHmac, timingSafeEqual } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env.js';
import { AppException } from '../errors/app.exception.js';

/** A link stays valid for one to two of these windows (30–60 minutes), so it is the same link for every request inside a window. */
export const SIGNED_LINK_WINDOW_SECONDS = 30 * 60;

/**
 * Short-lived links to files that must show in an <img> without a sign-in token, but must not stay open forever to whoever copies
 * the address: the signatures printed on certificates and receipts. The API hands out a link (in the data a page draws them with)
 * that carries an expiry and an HMAC of the address and expiry; the picture route answers only for a link it signed and that has not
 * expired. A copied link stops working within the hour.
 *
 * Links are rounded to a 30-minute window, so pages that ask again within a window get the same link (and the browser's cached
 * copy). The key is derived from TOKEN_HASH_SECRET: no new setting, and it differs from every other use of that secret.
 */
@Injectable()
export class SignedLinks {
  private readonly key: Buffer;
  private readonly base: string;

  constructor(config: ConfigService<Env, true>) {
    this.key = createHmac(
      'sha256',
      config.get('TOKEN_HASH_SECRET', { infer: true }),
    )
      .update('smartconferu signed picture links v1')
      .digest();
    this.base = `${config.get('API_URL', { infer: true }).replace(/\/+$/, '')}/api/v1`;
  }

  private mac(path: string, expires: number): string {
    return createHmac('sha256', this.key)
      .update(`${path}\n${expires}`)
      .digest('base64url');
  }

  /** The full address of `path` (under /api/v1, e.g. `/certificates/signature-image/<id>`), signed until the end of the next window. */
  sign(path: string, now = Date.now()): string {
    const window = SIGNED_LINK_WINDOW_SECONDS;
    const expires = (Math.floor(now / 1000 / window) + 2) * window;
    return `${this.base}${path}?expires=${expires}&signature=${this.mac(path, expires)}`;
  }

  /**
   * Checks a link's expiry and signature for `path`; answers 404 (as for a file that doesn't exist) when either is wrong.
   * Returns the seconds the link has left (for the response's cache time).
   */
  verify(
    path: string,
    expires: unknown,
    signature: unknown,
    now = Date.now(),
  ): number {
    const at = typeof expires === 'string' ? Number(expires) : NaN;
    const left = at - Math.floor(now / 1000);
    if (
      !Number.isSafeInteger(at) ||
      left <= 0 ||
      left > 2 * SIGNED_LINK_WINDOW_SECONDS ||
      typeof signature !== 'string'
    ) {
      throw AppException.notFound('The picture');
    }
    const expected = Buffer.from(this.mac(path, at));
    const given = Buffer.from(signature);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      throw AppException.notFound('The picture');
    }
    return left;
  }

  /** The signed address of a certificate signature's picture. */
  certificateSignature(id: string, now?: number): string {
    return this.sign(`/certificates/signature-image/${id}`, now);
  }

  /** The signed address of a receipt signature's picture. */
  receiptSignature(id: string, now?: number): string {
    return this.sign(`/receipts/signature-image/${id}`, now);
  }
}
