import { sanitizeEmailHtml } from './email-sanitize.js';

describe('sanitizeEmailHtml (a chair cannot send phishing HTML from the platform address)', () => {
  it('keeps plain formatting and the default templates as they are', () => {
    const html =
      '<p>Dear {{first_name}},</p><ul><li><b>Paper:</b> {{paper_title}}</li></ul>Thanks,<br>The chairs';
    expect(sanitizeEmailHtml(html)).toBe(html);
    expect(sanitizeEmailHtml('A <br/> B')).toBe('A <br> B');
  });

  it('removes forms, pictures, tracking pixels, styles, scripts and frames', () => {
    const out = sanitizeEmailHtml(
      '<p>Hi</p><img src="https://evil.example/pixel.gif">' +
        '<form action="https://evil.example"><input name="password"><button>Go</button></form>' +
        '<style>p{display:none}</style><script>alert(1)</script>' +
        '<iframe src="https://evil.example"></iframe><svg onload=alert(1)></svg><!-- hidden -->',
    );
    expect(out).toBe('<p>Hi</p>Go');
    for (const bad of [
      'img',
      'form',
      'input',
      'style',
      'script',
      'iframe',
      'svg',
    ]) {
      expect(out).not.toContain(`<${bad}`);
    }
  });

  it('drops every attribute except a safe link address', () => {
    const out = sanitizeEmailHtml(
      '<p style="position:fixed" onclick="x()" class="a">Hi</p><a href="https://ok.example/a?b=1&amp;c=2" onclick="x()" target="_blank">link</a>',
    );
    expect(out).toBe(
      '<p>Hi</p><a href="https://ok.example/a?b=1&amp;c=2" style="color:#4F46E5">link</a>',
    );
  });

  it('keeps only http, https and mailto links, however the scheme is written', () => {
    for (const href of [
      'javascript:alert(1)',
      'JaVaScRiPt:alert(1)',
      'java&#x09;script:alert(1)',
      'jav&#97;script:alert(1)',
      '&#106;avascript:alert(1)',
      'data:text/html;base64,PHNjcmlwdD4=',
      'vbscript:x',
      '//evil.example',
      '/relative',
      '{{paper_title}}',
      '{{submission_link}}',
    ]) {
      const out = sanitizeEmailHtml(`<a href="${href}">click</a>`);
      expect(out, href).toBe('click');
    }
    expect(
      sanitizeEmailHtml('<a href="mailto:chair@conf.example">mail</a>'),
    ).toContain('href="mailto:chair@conf.example"');
    expect(
      sanitizeEmailHtml('<a href="mailto:{{contact_email}}">mail</a>'),
    ).toContain('href="mailto:{{contact_email}}"');
  });

  it('shows a stray "<" as text and closes what was left open', () => {
    expect(sanitizeEmailHtml('1 < 2 and <b>bold')).toBe(
      '1 &lt; 2 and <b>bold</b>',
    );
    expect(sanitizeEmailHtml('<a href="https://x.example>broken')).toBe(
      '&lt;a href="https://x.example>broken',
    );
    expect(sanitizeEmailHtml('text</p></b>')).toBe('text');
  });

  it('is not fooled by a ">" inside a quoted attribute', () => {
    const out = sanitizeEmailHtml(
      '<a title="a>b" href="https://ok.example" onmouseover="x()">go</a>',
    );
    expect(out).toBe(
      '<a href="https://ok.example" style="color:#4F46E5">go</a>',
    );
  });
});
