import { renderEmail } from './layout.js';
import { frameEmail } from './email-render.js';

describe('email frame', () => {
  const html = frameEmail('<p>Hello Ada</p>', {
    title: 'Submission received',
  });

  it('carries no logo, platform name, sign-off or footer link', () => {
    expect(html).not.toContain('<img');
    expect(html).not.toMatch(/smartconferu/i);
    expect(html).not.toContain('Best regards');
    expect(html).not.toContain('mailto:');
    expect(html).not.toContain('unmonitored');
  });

  it('keeps the heading and the message, and adds nothing else', () => {
    expect(html).toContain('Submission received');
    expect(html).toContain('<p>Hello Ada</p>');
  });

  it('leaves the heading out when the email has none', () => {
    const bare = frameEmail('<p>Hello Ada</p>', { title: '' });
    expect(bare).not.toContain('<h2');
    expect(bare).toContain('<p>Hello Ada</p>');
  });

  it('keeps the account emails plain as well', () => {
    const mail = renderEmail({
      to: 'a@example.com',
      subject: 'Your sign-in code',
      heading: 'Sign in',
      paragraphs: ['Enter this code:'],
      code: '123456',
    });
    expect(mail.html).not.toMatch(/smartconferu/i);
    expect(mail.text).not.toMatch(/smartconferu/i);
    expect(mail.text).toContain('123456');
  });
});
