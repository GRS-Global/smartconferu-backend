import { describe, expect, it } from 'vitest';
import { DEFAULT_TEMPLATES } from '../../../core/email/default-templates.js';
import { renderTemplate } from '../../../core/email/email-render.js';
import {
  TEMPLATE_FIELDS,
  TEMPLATE_VERSIONS,
  versionKey,
} from '../../../core/email/template-fields.js';
import type { AutoCheck } from './auto-check.js';
import {
  correctionFacts,
  correctionNote,
  correctionValues,
  correctionVersion,
} from './correction-notice.js';
import { screeningConfigOf } from './screening-rules.js';

const config = screeningConfigOf({}); // single column, 8–30 pages (4–15 double), scope checked
const auto = (a: Partial<AutoCheck>): AutoCheck => ({
  status: 'done',
  at: '2026-12-01T00:00:00Z',
  ...a,
});

describe('the Initial Check correction email', () => {
  it('judges the values the table shows: saved by the chair, else found in the PDF, else the defaults', () => {
    // The PDF says 6 pages, double column; the chair corrected the layout to single.
    const f = correctionFacts(
      { column: 'single', editable: true },
      auto({ pages: 6, column: 'double', english: true }),
      config,
    );
    expect(f).toMatchObject({ column: 'single', pages: 6, min: 8, max: 30 });
    expect(f.failed).toEqual(['pages']);
    // Nothing known: nothing fails.
    expect(correctionFacts(undefined, null, config).failed).toEqual([]);
    // A failed automatic check gives nothing; the chair's string page count counts.
    expect(
      correctionFacts({ pages: '40' }, { status: 'failed', at: '' }, config)
        .failed,
    ).toEqual(['pages']);
  });

  it('fails each check on its own, scope only when the conference checks it', () => {
    const failed = (saved: Record<string, unknown>, c = config) =>
      correctionFacts(saved, null, c).failed;
    expect(failed({ editable: false })).toEqual(['editable']);
    expect(failed({ english: false })).toEqual(['english']);
    expect(failed({ scope: false })).toEqual(['scope']);
    expect(failed({ scope: true })).toEqual([]);
    expect(failed({ column: 'double' })).toEqual(['layout']);
    expect(failed({ pages: 31 })).toEqual(['pages']);
    expect(failed({ pages: 8 })).toEqual([]);
    const noScope = screeningConfigOf({
      screening: { settings: { scopeCheck: false } },
    });
    expect(failed({ scope: false }, noScope)).toEqual([]);
    // A conference that takes either layout: double column, 4–15 pages.
    const either = screeningConfigOf({
      screening: { criteria: { column: 'either' } },
    });
    expect(failed({ column: 'double', pages: 12 }, either)).toEqual([]);
    expect(failed({ column: 'double', pages: 20 }, either)).toEqual(['pages']);
  });

  it('picks the version for one failed check, "Several problems" for more, "Other reason" for none', () => {
    const v = (saved: Record<string, unknown>) =>
      correctionVersion(correctionFacts(saved, null, config));
    expect(v({ english: false })).toBe('english');
    expect(v({ pages: 6 })).toBe('pages');
    expect(v({ pages: 6, editable: false })).toBe('');
    expect(v({})).toBe('other');
  });

  it('lists what failed, with the figures, for the email and the dialog', () => {
    const f = correctionFacts(
      { pages: 20, editable: false, column: 'double' },
      null,
      config,
    );
    const values = correctionValues(f);
    expect(values.problem_list).toBe(
      '<ul><li>PDF editable: No — the PDF is scanned or image-only</li>' +
        '<li>Paper layout: double column — the conference requires single column</li>' +
        '<li>Page count: 20 pages — double column papers need 4–15 pages</li></ul>',
    );
    expect(values).toMatchObject({
      page_count: '20',
      page_min: '4',
      page_max: '15',
      paper_layout: 'double column',
      required_layout: 'single column',
    });
    expect(correctionNote(f)).toBe(
      'Failed: PDF editable: No; Paper layout: double column; Page count: 20 pages.',
    );
    expect(
      correctionValues(correctionFacts({}, null, config)).problem_list,
    ).toBe('');
  });

  it('has plain default texts that use only the fields they offer, for every version', () => {
    for (const v of TEMPLATE_VERSIONS.screeningCorrection) {
      const key = versionKey('screeningCorrection', v.id);
      const t = DEFAULT_TEMPLATES[key];
      expect(t, key).toBeDefined();
      const used = [
        ...`${t.subject} ${t.body}`.matchAll(/{{\s*([^}]*?)\s*}}/g),
      ].map((m) => m[1]);
      expect(
        used.filter((f) => !TEMPLATE_FIELDS[key].includes(f)),
        key,
      ).toEqual([]);
    }
    // The page-count version, filled in.
    const f = correctionFacts({ pages: 6 }, null, config);
    const body = renderTemplate(
      DEFAULT_TEMPLATES.screeningCorrection__pages.body,
      { ...correctionValues(f), conference_name: 'ICX 2027', chair_note: '' },
      { html: true },
    );
    expect(body).toContain(
      'your paper has 6 pages, and single column papers for ICX 2027 need between 8 and 30 pages.',
    );
  });
});
