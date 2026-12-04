import { describe, expect, it } from 'vitest';
import { recipientNames } from './email-queue.service.js';
import {
  applyConditions,
  conditionHolds,
  conditionProblem,
  renderTemplate,
} from './email-render.js';

describe('{{#if …}} parts of a template', () => {
  it('keeps a part only when its condition is on, with an optional else', () => {
    const t = 'A{{#if x}} yes{{else}} no{{/if}}.';
    expect(applyConditions(t, { x: 'yes' }, { html: false })).toBe('A yes.');
    expect(applyConditions(t, { x: '' }, { html: false })).toBe('A no.');
    expect(applyConditions(t, {}, { html: false })).toBe('A no.');
    for (const off of ['0', 'false', 'No', ' '])
      expect(conditionHolds(off)).toBe(false);
    for (const on of ['yes', '1', 'a@b.c', 42])
      expect(conditionHolds(on)).toBe(true);
  });

  it('nests, and a data field can be the condition', () => {
    const t =
      '{{#if a}}{{#if b}}both{{else}}a only{{/if}}{{else}}{{#if b}}b only{{else}}none{{/if}}{{/if}}';
    const r = (a: string, b: string) =>
      applyConditions(t, { a, b }, { html: false });
    expect([r('y', 'y'), r('y', ''), r('', 'y'), r('', '')]).toEqual([
      'both',
      'a only',
      'b only',
      'none',
    ]);
    expect(
      renderTemplate(
        '{{#if contact_email}}Write to {{contact_email}}.{{else}}Use the site.{{/if}}',
        { contact_email: 'help@icx.org' },
        { html: false },
      ),
    ).toBe('Write to help@icx.org.');
  });

  it('leaves no empty paragraph behind, but keeps a deliberate blank line', () => {
    // As the rich-text editor saves a marker typed on its own line.
    const body =
      '<p>Dear Ada,</p><p>{{#if ai_over}}</p><p>AI is over.</p><p>{{/if}}</p><p><br></p><p>{{#if x}}Gone{{/if}}</p><p>Bye</p>';
    expect(renderTemplate(body, { ai_over: '' }, { html: true })).toBe(
      '<p>Dear Ada,</p><p><br></p><p>Bye</p>',
    );
    expect(renderTemplate(body, { ai_over: 'yes' }, { html: true })).toBe(
      '<p>Dear Ada,</p><p>AI is over.</p><p><br></p><p>Bye</p>',
    );
  });

  it('never sends a marker, even a stray one', () => {
    expect(renderTemplate('Hi {{/if}}there{{else}}', {}, { html: false })).toBe(
      'Hi there',
    );
    expect(renderTemplate('{{#if x}}open', { x: 'yes' }, { html: false })).toBe(
      'open',
    );
  });

  it('tells what is wrong with a malformed template', () => {
    expect(conditionProblem('{{#if a}}x{{else}}y{{/if}}')).toBeNull();
    expect(conditionProblem('plain text')).toBeNull();
    expect(conditionProblem('{{#if a}}x')).toBe(
      '{{#if a}} needs a matching {{/if}}.',
    );
    expect(conditionProblem('x{{/if}}')).toBe(
      'There is a {{/if}} without its {{#if …}}.',
    );
    expect(conditionProblem('{{#if a}}1{{else}}2{{else}}3{{/if}}')).toBe(
      '{{#if a}} has more than one {{else}}.',
    );
    expect(conditionProblem('{{else}}')).toBe(
      '{{else}} is only allowed between {{#if …}} and {{/if}}.',
    );
    expect(conditionProblem('{{#if }}x{{/if}}')).toMatch(/needs the name/);
  });
});

describe('the names an email greets its recipient by', () => {
  const email = (name: string | null, values = {}) => ({
    template: 'x',
    to: { email: 'a@b.c', name },
    values,
  });

  it('uses the profile for an account', () => {
    expect(
      recipientNames(email('Janwale Asaram'), {
        firstName: 'Asaram',
        lastName: 'Janwale',
      }),
    ).toEqual({ first_name: 'Asaram', full_name: 'Asaram Janwale' });
  });

  it('uses the full name on the paper for someone without an account, never a guessed first word', () => {
    expect(recipientNames(email('Dr. Janwale Asaram'), undefined)).toEqual({
      first_name: 'Dr. Janwale Asaram',
      full_name: 'Dr. Janwale Asaram',
    });
  });

  it('falls back to what the caller gave when there is no name at all', () => {
    expect(
      recipientNames(email(null, { first_name: 'ada' }), undefined),
    ).toEqual({ first_name: 'ada', full_name: 'ada' });
    expect(recipientNames(email(null), undefined)).toEqual({});
  });
});
