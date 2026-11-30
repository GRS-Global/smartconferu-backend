import { renderEmail } from './layout.js';
import { frameEmail } from './email-render.js';

describe('email frame', () => {
  const html = frameEmail('<p>Hello Ada</p>', {
    title: 'Submission received',
    conferenceAcronym: 'ICTIS 2027',
  });

  it('carries no logo, platform name, sign-off or footer link', () => {
    expect(html).not.toContain('<img');
    expect(html).not.toMatch(/smartconferu/i);
    expect(html).not.toContain('Best regards');
    expect(html).not.toContain('mailto:');
    expect(html).not.toContain('unmonitored');
  });

  it('keeps the heading, the message and the conference name', () => {
    expect(html).toContain('Submission received');
    expect(html).toContain('<p>Hello Ada</p>');
    expect(html).toContain('ICTIS 2027');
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
