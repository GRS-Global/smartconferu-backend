import { bulletsOf, sentenceCount } from './ai-tools.service.js';

describe('sentenceCount (Smart Assist for a review)', () => {
  it('counts sentences', () => {
    expect(sentenceCount('Good paper. Clear method. Accept.')).toBe(3);
  });

  it('counts every bullet point once, with or without a full stop', () => {
    expect(
      sentenceCount('- The method is clear.\n- The data is thin\n- Accept'),
    ).toBe(3);
    expect(sentenceCount('Strengths:\n• Clear method\n• Good data')).toBe(2);
  });
});

describe('bulletsOf', () => {
  it('turns hyphen and star bullets into •, leaving the text alone', () => {
    expect(
      bulletsOf('- One point.\n* Another point.\nStrengths:\n  - Nested.'),
    ).toBe('• One point.\n• Another point.\nStrengths:\n  • Nested.');
    expect(bulletsOf('A well-known result, a - b.')).toBe(
      'A well-known result, a - b.',
    );
  });
});
