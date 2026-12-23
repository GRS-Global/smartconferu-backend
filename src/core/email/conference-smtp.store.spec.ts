import { fromHeader, isPrivateAddress } from './conference-smtp.store.js';

describe('a conference mail server address', () => {
  it('refuses this machine and private networks', () => {
    for (const a of [
      '127.0.0.1',
      '10.1.2.3',
      '172.16.0.1',
      '172.31.255.1',
      '192.168.1.5',
      '169.254.169.254',
      '0.0.0.0',
      '100.64.0.1',
      '::1',
      'fd00::1',
      'fe80::1',
      '::ffff:127.0.0.1',
    ]) {
      expect(isPrivateAddress(a), a).toBe(true);
    }
  });
  it('allows public addresses', () => {
    for (const a of [
      '8.8.8.8',
      '74.125.0.1',
      '172.32.0.1',
      '2607:f8b0:4004::1',
    ]) {
      expect(isPrivateAddress(a), a).toBe(false);
    }
  });
});

describe('the From header', () => {
  it('quotes the name and drops what could break the header', () => {
    expect(fromHeader('ICX Chairs', 'a@b.org')).toBe('"ICX Chairs" <a@b.org>');
    expect(fromHeader('Evil"\r\nBcc: x@y.z <', 'a@b.org')).toBe(
      '"EvilBcc: x@y.z" <a@b.org>',
    );
    expect(fromHeader(null, 'a@b.org')).toBe('a@b.org');
  });
});
