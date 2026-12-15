import {
  assertPublicUrl,
  isPrivateIp,
  pageToText,
  textLiterals,
  unscrambleEmail,
} from './website-reader.js';

describe('website reader', () => {
  it('turns a page into text with its emails listed first', () => {
    const text = pageToText(`<html><head><title>ICX 2027</title>
      <meta name="description" content="The X conference"></head>
      <body><h1>ICX 2027</h1><p>Paper queries: <a href="mailto:papers@icx.org">write to us</a></p>
      <p>Help: info [at] icx [dot] org</p><script>var x = 1;</script></body></html>`);
    expect(text).toContain('Page title: ICX 2027');
    expect(text).toContain('description: The X conference');
    expect(text).toMatch(
      /Emails on this page:\n- papers@icx\.org \(preceded by: "….*Paper queries: write to us \("\)/,
    );
    expect(text).toContain('info@icx.org');
    expect(text).not.toContain('var x');
  });

  it('decodes Cloudflare-protected and ROT13-scrambled addresses', () => {
    // "a@b.co" XOR 0x11
    const hex =
      '11' +
      'a@b.co'
        .split('')
        .map((c) => (c.charCodeAt(0) ^ 0x11).toString(16).padStart(2, '0'))
        .join('');
    expect(
      pageToText(`<span data-cfemail="${hex}">[email protected]</span>`),
    ).toContain('a@b.co');
    expect(unscrambleEmail('zvep2026@fpvraprfpbas.bet')).toBe(
      'mirc2026@sciencesconf.org',
    );
    expect(unscrambleEmail('info@icx.org')).toBe('info@icx.org');
  });

  it('keeps readable text out of a script bundle', () => {
    const text = textLiterals(
      `const a={name:"Grand Hotel Goa",cls:"flex items-center px-4",fn:"() => 1",email:"hi@icx.org"};`,
    );
    expect(text.split('\n')).toEqual([
      'name: Grand Hotel Goa',
      'email: hi@icx.org',
    ]);
  });

  it('refuses private and non-web addresses', async () => {
    for (const url of [
      'http://localhost/',
      'http://10.0.0.5/',
      'ftp://icx.org/',
      'http://[::1]/',
      'http://user:pw@icx.org/',
    ]) {
      await expect(assertPublicUrl(new URL(url))).rejects.toThrow();
    }
  });

  it('refuses every way of writing a private address (security)', async () => {
    for (const ip of [
      '127.0.0.1',
      '169.254.169.254',
      '10.1.2.3',
      '192.168.1.1',
      '172.20.0.1',
      '100.64.0.1',
      '198.18.0.1',
      '192.0.0.8',
      '0.0.0.0',
      '::1',
      '::',
      '::7f00:1',
      '::ffff:7f00:1', // what http://[::ffff:127.0.0.1]/ becomes
      '::ffff:a9fe:a9fe', // cloud metadata, mapped
      '::ffff:127.0.0.1',
      '64:ff9b::7f00:1', // NAT64
      '2002:7f00:1::', // 6to4
      'fec0::1',
      'fe90::1', // inside fe80::/10, not only fe80:
      'fd12::1',
      'not-an-ip',
    ]) {
      expect(isPrivateIp(ip), ip).toBe(true);
    }
    for (const ip of ['8.8.8.8', '93.184.216.34', '2606:4700::1111']) {
      expect(isPrivateIp(ip), ip).toBe(false);
    }
    for (const url of [
      'http://[::ffff:127.0.0.1]/',
      'http://[::ffff:169.254.169.254]/latest/meta-data/',
      'http://[64:ff9b::7f00:1]/',
    ]) {
      await expect(assertPublicUrl(new URL(url))).rejects.toThrow();
    }
  });
});
