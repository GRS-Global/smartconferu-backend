import { describe, expect, it } from 'vitest';
import {
  guardProfileLinks,
  onlyWebAddresses,
  safeWebAddress,
} from './profile-links.js';

describe('safeWebAddress', () => {
  it('keeps http(s), adds https:// to a bare address, keeps empty', () => {
    expect(safeWebAddress('https://a.org/x')).toBe('https://a.org/x');
    expect(safeWebAddress('HTTP://a.org')).toBe('HTTP://a.org');
    expect(safeWebAddress('a.org/x')).toBe('https://a.org/x');
    expect(safeWebAddress('  ')).toBe('');
    expect(safeWebAddress('example.org:8080/x')).toBe(
      'https://example.org:8080/x',
    );
  });
  it('refuses other schemes and spaces', () => {
    for (const v of [
      'javascript:alert(1)',
      'data:text/html,x',
      'vbscript:x',
      'ftp://a.org',
      'https://a b.org',
      'a b.org',
    ])
      expect(safeWebAddress(v)).toBeNull();
  });
});

describe('guardProfileLinks / onlyWebAddresses', () => {
  it('reports the bad key and fixes the others', () => {
    const r = guardProfileLinks({
      webPage: 'a.org',
      githubUrl: 'javascript:1',
      city: 'x',
    });
    expect(r.problems.map((p) => p.field)).toEqual(['details.githubUrl']);
    expect(r.details.webPage).toBe('https://a.org');
  });
  it('drops an unsafe stored value when shown', () => {
    expect(
      onlyWebAddresses({ webPage: 'javascript:1', dblpUrl: 'dblp.org/x' }),
    ).toEqual({ dblpUrl: 'https://dblp.org/x' });
  });
});
