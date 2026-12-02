import type { ConfigService } from '@nestjs/config';
import { describe, expect, it } from 'vitest';
import type { Env } from '../../config/env.js';
import { SIGNED_LINK_WINDOW_SECONDS, SignedLinks } from './signed-links.js';

const config = (secret: string) =>
  ({
    get: (key: string) =>
      key === 'TOKEN_HASH_SECRET' ? secret : 'https://api.example.test/',
  }) as unknown as ConfigService<Env, true>;

const ID = '9b2d6f4e-1c3a-4e5b-8f7a-0d1e2c3b4a59';
const PATH = `/certificates/signature-image/${ID}`;
const parts = (url: string) => {
  const q = new URL(url).searchParams;
  return { expires: q.get('expires')!, signature: q.get('signature')! };
};

describe('SignedLinks', () => {
  const links = new SignedLinks(config('x'.repeat(32)));
  const now = Date.UTC(2026, 11, 2, 10, 5);

  it('signs the address under /api/v1, the same link within a window', () => {
    const url = links.certificateSignature(ID, now);
    expect(url.split('?')[0]).toBe(`https://api.example.test/api/v1${PATH}`);
    expect(links.certificateSignature(ID, now + 60_000)).toBe(url);
    const left = Number(parts(url).expires) - now / 1000;
    expect(left).toBeGreaterThan(SIGNED_LINK_WINDOW_SECONDS);
    expect(left).toBeLessThanOrEqual(2 * SIGNED_LINK_WINDOW_SECONDS);
  });

  it('accepts its own link until it expires, then not', () => {
    const { expires, signature } = parts(links.certificateSignature(ID, now));
    expect(links.verify(PATH, expires, signature, now)).toBeGreaterThan(0);
    const after = Number(expires) * 1000;
    expect(() => links.verify(PATH, expires, signature, after)).toThrow();
  });

  it('refuses another path, a changed expiry, a forged or missing signature, another key', () => {
    const { expires, signature } = parts(links.certificateSignature(ID, now));
    const other = `/receipts/signature-image/${ID}`;
    expect(() => links.verify(other, expires, signature, now)).toThrow();
    expect(() =>
      links.verify(PATH, String(Number(expires) + 1800), signature, now),
    ).toThrow();
    expect(() => links.verify(PATH, expires, 'forged', now)).toThrow();
    expect(() => links.verify(PATH, expires, undefined, now)).toThrow();
    expect(() => links.verify(PATH, undefined, signature, now)).toThrow();
    const otherKey = new SignedLinks(config('y'.repeat(32)));
    expect(() => otherKey.verify(PATH, expires, signature, now)).toThrow();
  });

  it('refuses a link that claims to last longer than it could have been signed for', () => {
    const far = String(Math.floor(now / 1000) + 3 * SIGNED_LINK_WINDOW_SECONDS);
    expect(() => links.verify(PATH, far, 'anything', now)).toThrow();
  });
});
