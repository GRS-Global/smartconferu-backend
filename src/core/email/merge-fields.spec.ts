import { describe, expect, it } from 'vitest';
import { joinSplitFields, renderTemplate } from './email-render.js';
import { EMAIL_SAMPLE_VALUES } from './email-samples.js';
import { TEMPLATE_ALSO_FILLED, TEMPLATE_FIELDS } from './template-fields.js';

describe('merge fields', () => {
  it('has a sample value for every field of every email, so a preview or test email never shows a gap', () => {
    const missing = [TEMPLATE_FIELDS, TEMPLATE_ALSO_FILLED].flatMap((lists) =>
      Object.entries(lists).flatMap(([key, fields]) =>
        fields
          .filter((f) => !EMAIL_SAMPLE_VALUES[f])
          .map((f) => `${key}: ${f}`),
      ),
    );
    expect(missing).toEqual([]);
  });

  it('fills a field that formatting or a hard space cut in two', () => {
    const fill = (text: string) =>
      renderTemplate(text, { due: '13 Jan 2027' }, { html: true });
    expect(fill('by {{d<b>ue</b>}}.')).toBe('by 13 Jan 2027<b></b>.');
    expect(fill('by <b>{{d</b>ue}}.')).toBe('by <b>13 Jan 2027</b>.');
    expect(fill('by {{&nbsp;due\u00a0}}.')).toBe('by 13 Jan 2027.');
  });

  it('leaves text that is not one field alone', () => {
    expect(joinSplitFields('{{first name}} {{a</p><p>b}} { x }')).toBe(
      '{{first name}} {{a</p><p>b}} { x }',
    );
  });
});
