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
  'overdue_list',
  'inactive_list',
  'issue_text',
  'message',
]);

export type TemplateValues = Record<string, string | number | null | undefined>;

/** Is a condition on? A value that is there and not "0", "false" or "no". */
export function conditionHolds(
  value: string | number | null | undefined,
): boolean {
  const v = String(value ?? '')
    .trim()
    .toLowerCase();
  return v !== '' && v !== '0' && v !== 'false' && v !== 'no';
}

const MARKER = String.raw`{{\s*(?:#if\s+\w+|else|\/if)\s*}}`;
/** A marker alone in a paragraph the editor made (`<p>{{#if x}}</p>`): the paragraph goes, the marker stays. */
const MARKER_PARAGRAPH = new RegExp(
  String.raw`<(p|div)(?:\s[^>]*)?>\s*(${MARKER})\s*(?:<br\s*\/?>)?\s*<\/\1>`,
  'gi',
);
/** The innermost `{{#if name}} … {{else}} … {{/if}}` (no other #if inside it). */
const INNERMOST_IF =
  /{{\s*#if\s+(\w+)\s*}}((?:(?!{{\s*#if\b)[\s\S])*?){{\s*\/if\s*}}/i;
const ELSE = /{{\s*else\s*}}/i;

/**
 * Optional parts of a template: `{{#if similarity_over}} … {{/if}}`, with an optional
 * `{{else}} … ` before the `{{/if}}`; they can be nested. The part is kept when the value named is
 * on (conditionHolds). Markers left unpaired by a typing slip are dropped, never sent. In HTML, a
 * paragraph or list item left empty by a dropped part goes too (`<p><br></p>`, a deliberate blank
 * line, stays).
 */
export function applyConditions(
  text: string,
  values: TemplateValues,
  { html }: { html: boolean },
): string {
  let out = String(text || '');
  if (!/{{\s*#if\b/i.test(out) && !/{{\s*(?:else|\/if)\s*}}/i.test(out)) {
    return out;
  }
  if (html) {
    out = out.replace(MARKER_PARAGRAPH, '$2');
  }
  for (let guard = 0; guard < 500; guard += 1) {
    const m = INNERMOST_IF.exec(out);
    if (!m) break;
    const [whole, name, inner] = m;
    const split = ELSE.exec(inner);
    const yes = split ? inner.slice(0, split.index) : inner;
    const no = split ? inner.slice(split.index + split[0].length) : '';
    out =
      out.slice(0, m.index) +
      (conditionHolds(values[name]) ? yes : no) +
      out.slice(m.index + whole.length);
  }
  out = out.replace(new RegExp(MARKER, 'gi'), '');
  if (html) {
    out = out.replace(/<(p|div|li)(?:\s[^>]*)?>\s*<\/\1>/gi, '');
  }
  return out;
}

/**
 * Whether a template's optional parts are well formed: every `{{#if name}}` closed by a `{{/if}}`,
 * at most one `{{else}}` in each, nothing closed that wasn't opened. null when fine, else what is wrong.
 */
export function conditionProblem(text: string): string | null {
  const tokens = String(text || '').match(
    /{{\s*(?:#if(?:\s+\w*)?|else|\/if)\s*}}/gi,
  );
  const stack: { name: string; elses: number }[] = [];
  for (const raw of tokens ?? []) {
    const t = raw.replace(/[{}\s]/g, '').toLowerCase();
    if (t.startsWith('#if')) {
      const name = raw.replace(/^{{\s*#if\s*|\s*}}$/gi, '');
      if (!/^\w+$/.test(name)) {
        return 'Each {{#if …}} needs the name of a condition, e.g. {{#if ai_over}}.';
      }
      stack.push({ name, elses: 0 });
    } else if (t === 'else') {
      const top = stack.at(-1);
      if (!top)
        return '{{else}} is only allowed between {{#if …}} and {{/if}}.';
      top.elses += 1;
      if (top.elses > 1) {
        return `{{#if ${top.name}}} has more than one {{else}}.`;
      }
    } else {
      if (!stack.pop()) return 'There is a {{/if}} without its {{#if …}}.';
    }
  }
  const open = stack.at(-1);
  return open ? `{{#if ${open.name}}} needs a matching {{/if}}.` : null;
}

/**
 * `{{name}}` → its value, after the optional parts (applyConditions). In HTML, values are escaped
 * and `*_link` URLs become links.
 */
export function renderTemplate(
  text: string,
  values: TemplateValues,
  { html }: { html: boolean },
): string {
  const kept = applyConditions(text, values, { html });
  return kept.replace(/{{\s*(\w+)\s*}}/g, (_, key: string) => {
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
  /** The email's name ("Submission received"), shown as its heading. */
  title: string;
  conferenceName?: string | null;
  conferenceAcronym?: string | null;
}

/**
 * The full HTML document of an email: the body in a plain frame. No logo, no platform name, no
 * sign-off and no footer links: the email carries only the conference's own name, its heading and
 * its message (see docs/EMAIL_BRANDING_REMOVED.md).
 */
export function frameEmail(bodyHtml: string, options: FrameOptions): string {
  const conf = options.conferenceAcronym || options.conferenceName || '';
  const head = conf
    ? `<div style="padding:22px 36px 0;font-family:${FONT};font-size:11px;font-weight:700;letter-spacing:1.2px;text-transform:uppercase;color:#6B7280;">${escapeHtml(conf)}</div>`
    : '';
  const frame =
    `<div style="border:1px solid #E5E7EB;border-radius:10px;overflow:hidden;background:#FFFFFF;">` +
    head +
    `<div style="padding:18px 36px 34px;font-family:${FONT};font-size:14px;line-height:1.6;color:#111827;">` +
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
