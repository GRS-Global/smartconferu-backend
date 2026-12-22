import { escapeHtml } from './email-render.js';

/**
 * Makes the HTML a chair wrote (an email template of the conference, "Email authors", a custom
 * email) safe to send from the platform's address. Only a short list of formatting tags stays:
 * no forms, pictures, styles, scripts, frames or tracking pixels, no attributes (a link keeps only
 * its address, which must be http, https or mailto).
 * Text is kept; anything that is not an allowed tag is dropped or shown as text, never run.
 *
 * Applied where the chair's words are turned into the email, on the template text before the
 * `{{placeholders}}` are filled in (so the filled-in values are escaped as before).
 */

const ALLOWED = new Set([
  'p',
  'div',
  'br',
  'strong',
  'b',
  'em',
  'i',
  'u',
  's',
  'ul',
  'ol',
  'li',
  'a',
  'h1',
  'h2',
  'h3',
  'h4',
  'blockquote',
  'span',
]);
const VOID = new Set(['br']);
/** Tags whose whole content goes with them (not text a reader should see). */
const DROP_WITH_CONTENT =
  /<(script|style|iframe|object|embed|svg|math|template|noscript|textarea|title|head|select|option|applet|frameset|noframes)\b[\s\S]*?<\/\1\s*>/gi;
const TAG = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
const LINK_STYLE = 'color:#4F46E5';

const decodeEntities = (value: string): string =>
  value
    .replace(/&#x([0-9a-f]+);?/gi, (_, n: string) => safeChar(parseInt(n, 16)))
    .replace(/&#(\d+);?/g, (_, n: string) => safeChar(Number(n)))
    .replace(/&colon;/gi, ':')
    .replace(/&tab;/gi, '\t')
    .replace(/&newline;/gi, '\n')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&amp;/gi, '&');

function safeChar(code: number): string {
  return Number.isFinite(code) && code > 0 && code <= 0x10ffff
    ? String.fromCodePoint(code)
    : '';
}

/** The address a link may point to, or null. A link placeholder is kept for the renderer. */
function safeHref(raw: string): string | null {
  // Browsers ignore tabs, newlines and other control characters inside a scheme ("java\tscript:").
  const href = decodeEntities(raw)
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000- \u007f-\u009f]+/g, '');
  // The conference's contact address as a mail link (its value is escaped when it is filled in).
  if (/^mailto:\{\{contact_email\}\}$/i.test(href)) {
    return href;
  }
  if (/^(https?:\/\/[^\s]+|mailto:[^\s]+)$/i.test(href)) {
    return href;
  }
  return null;
}

function hrefOf(attributes: string): string | null {
  const match =
    /(?:^|[\s"'/])href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(
      attributes,
    );
  const raw = match?.[1] ?? match?.[2] ?? match?.[3];
  return raw === undefined ? null : safeHref(raw);
}

/**
 * Text a chair typed into one of the formatted-text boxes (CFP page, submission guidelines, reviewer instructions), made safe before
 * it is stored: only the editor's own formatting stays (no scripts, pictures, forms, styles, event handlers or javascript: links).
 * Plain text without any tag is left exactly as typed (the screens escape it themselves), so "a < b" is not changed.
 */
export function sanitizeStoredRichText<T>(value: T): T {
  if (typeof value !== 'string' || !/<[a-zA-Z!/?]/.test(value)) return value;
  // The editor writes links that open in a new tab; keep them as the editor makes them (the address is already checked and escaped).
  return sanitizeEmailHtml(value)
    .replace(/ style="color:#4F46E5"/g, '')
    .replace(
      /<a href="([^"]*)">/g,
      '<a href="$1" target="_blank" rel="noopener noreferrer">',
    ) as T;
}

export function sanitizeEmailHtml(input: string): string {
  const html = String(input ?? '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '')
    .replace(/<[!?][^>]*>/g, '')
    .replace(DROP_WITH_CONTENT, '');
  const open: string[] = [];
  let out = '';
  let last = 0;
  // Text between tags: a "<" that did not start an allowed tag is shown as a character.
  const text = (s: string) => s.replace(/</g, '&lt;');
  for (const m of html.matchAll(TAG)) {
    out += text(html.slice(last, m.index));
    last = m.index + m[0].length;
    const closing = m[1] === '/';
    const name = m[2].toLowerCase();
    if (!ALLOWED.has(name)) {
      continue; // the tag goes, its text stays
    }
    if (closing) {
      const at = open.lastIndexOf(name);
      if (at !== -1 && !VOID.has(name)) {
        while (open.length > at) {
          out += `</${open.pop()}>`;
        }
      }
      continue;
    }
    if (VOID.has(name)) {
      out += `<${name}>`;
      continue;
    }
    if (name === 'a') {
      const href = hrefOf(m[3]);
      if (href === null) {
        continue; // a link that may not be one: only its text stays
      }
      open.push('a');
      out += `<a href="${escapeHtml(href)}" style="${LINK_STYLE}">`;
      continue;
    }
    open.push(name);
    out += `<${name}>`;
  }
  out += text(html.slice(last));
  while (open.length > 0) {
    out += `</${open.pop()}>`;
  }
  return out;
}
