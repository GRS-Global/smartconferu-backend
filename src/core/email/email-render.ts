/**
 * Filling in an email template and putting it in the platform frame. Ported from the app's
 * src/shared/emailRequest.js (render) and the plain frame of the app (frontend/src/lib/email-frame.ts), so
 * a template preview in the app and the email really sent look the same.
 */

export const escapeHtml = (value: unknown): string =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        c
      ] ?? c,
  );

export const stripTags = (value: unknown): string =>
  String(value ?? '')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Values that are already HTML (built by the API from escaped parts, such as a list of papers);
 * every other value is escaped.
 */
export const HTML_VALUES = new Set([
  'paper_list',
  'pending_list',
  'chair_note',
  'reviews_for_author',
  'review_copy',
  'correction_reasons',
  'revision_reasons',
  'reason',
  'plagiarism_findings',
  'problem_list',
  'chair_note',
  'overdue_list',
  'inactive_list',
  'issue_text',
  'message',
]);

export type TemplateValues = Record<string, string | number | null | undefined>;

/**
 * A merge field the editor cut in two is one field again: formatting put on part of it, or a hard space inside the
 * braces ("{{correction_<b>deadline</b>}}"), would otherwise go out as the raw `{{...}}`. The tags are kept, after it.
 */
export function joinSplitFields(text: string): string {
  return String(text || '').replace(
    /{{((?:\w|\s|&nbsp;|<\/?(?:b|strong|i|em|u|s|span|a)\b[^<>{}]*>)+)}}/gi,
    (whole: string, inner: string) => {
      const tags = inner.match(/<[^>]*>/g) ?? [];
      const name = inner.replace(/<[^>]*>|&nbsp;/g, '').trim();
      return /^\w+$/.test(name) ? `{{${name}}}${tags.join('')}` : whole;
    },
  );
}

/** `{{name}}` → its value. In HTML, values are escaped and `*_link` URLs become links. */
export function renderTemplate(
  text: string,
  values: TemplateValues,
  { html }: { html: boolean },
): string {
  return joinSplitFields(text).replace(/{{\s*(\w+)\s*}}/g, (_, key: string) => {
    const value = String(values[key] ?? '');
    if (!html) {
      return stripTags(value);
    }
    if (HTML_VALUES.has(key)) {
      return value;
    }
    if (key.endsWith('_link') && /^https?:\/\//.test(value)) {
      return `<a href="${escapeHtml(value)}" style="color:#4F46E5">${escapeHtml(value)}</a>`;
    }
    return escapeHtml(value);
  });
}

/** Plain text typed in a box → HTML paragraphs (a blank line starts a new one). `{{placeholders}}` are kept. */
export function textToHtml(text: string): string {
  return String(text || '')
    .trim()
    .split(/\n{2,}/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean)
    .map(
      (paragraph) => `<p>${escapeHtml(paragraph).replace(/\n/g, '<br>')}</p>`,
    )
    .join('');
}

/** The plain-text version of an email body. */
export function htmlToText(html: string): string {
  return String(html || '')
    .replace(
      /<a\s[^>]*href="([^"]*)"[^>]*>(.*?)<\/a>/gi,
      (_, href: string, label: string) => {
        const text = stripTags(label);
        return text === href ? href : `${text} (${href})`;
      },
    )
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h\d|li|tr)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const FONT = 'Arial,Helvetica,sans-serif';

export interface FrameOptions {
  /** The large title at the top ("Submission received"); empty: the email has none. */
  title: string;
}

/**
 * The full HTML document of an email: the body in a plain frame. No logo, no platform name, no
 * sign-off, no footer links and no conference name added: the email carries only its heading (when it has
 * one) and its message, as the template has them (see docs/EMAIL_BRANDING_REMOVED.md).
 */
export function frameEmail(bodyHtml: string, options: FrameOptions): string {
  const frame =
    `<div style="border:1px solid #E5E7EB;border-radius:10px;overflow:hidden;background:#FFFFFF;">` +
    `<div style="padding:26px 36px 34px;font-family:${FONT};font-size:14px;line-height:1.6;color:#111827;">` +
    (options.title
      ? `<h2 style="margin:0 0 16px;font-size:22px;line-height:1.25;color:#111827;">${escapeHtml(options.title)}</h2>`
      : '') +
    bodyHtml +
    `</div></div>`;
  return (
    `<!doctype html><html><body style="margin:0;padding:24px;background:#F8FAFC;font-family:${FONT};color:#0F172A">` +
    `<div style="max-width:640px;margin:0 auto">${frame}</div></body></html>`
  );
}

/** "Dr. Ada Lovelace" → "Ada"; falls back to the email's name, then "there". */
export function firstName(
  name: string | null | undefined,
  email?: string | null,
): string {
  return (
    String(name || '')
      .replace(/^(Dr\.?|Prof\.?|Mr\.?|Ms\.?|Mrs\.?)\s+/i, '')
      .trim()
      .split(/\s+/)[0] ||
    String(email || '').split('@')[0] ||
    'there'
  );
}

/** `{{first_name}}`, `{{last_name}}` and `{{full_name}}` of one name: "Dr. Ada Lovelace" → "Ada", "Lovelace", "Ada Lovelace". */
export function nameParts(name: string | null | undefined, email: string) {
  const [first, ...rest] = String(name || '')
    .replace(/^(Dr\.?|Prof\.?|Mr\.?|Ms\.?|Mrs\.?)\s+/i, '')
    .trim()
    .split(/\s+/);
  const first_name = first || email.split('@')[0] || 'there';
  const last_name = rest.join(' ');
  return {
    first_name,
    last_name,
    full_name: `${first_name} ${last_name}`.trim(),
  };
}

/** "12 Mar 2027", as the app's emails write dates. */
export function emailDate(value: Date | string | null | undefined): string {
  if (!value) {
    return '';
  }
  const date =
    typeof value === 'string' && value.length === 10
      ? new Date(`${value}T00:00:00Z`)
      : new Date(value);
  return date.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

export const VALID_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
