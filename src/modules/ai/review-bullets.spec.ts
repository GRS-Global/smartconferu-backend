import { bulletsOf, sentenceCount, weVoice } from './ai-tools.service.js';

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

describe('weVoice', () => {
  it('turns "I" into "we" with the verb agreeing, and my / me into our / us', () => {
    expect(
      weVoice(
        "• I recognise the intent.\n• I'm not convinced; I am concerned.\n• My concern is clear, and it worries me.",
      ),
    ).toBe(
      "• We recognise the intent.\n• We're not convinced; we are concerned.\n• Our concern is clear, and it worries us.",
    );
  });

  it('keeps "Type I error" and similar, and a sentence that starts with we gets its capital', () => {
    expect(weVoice('A Type I error is possible. I think so.')).toBe(
      'A Type I error is possible. We think so.',
    );
    expect(weVoice('Phase I data is thin. I have doubts.')).toBe(
      'Phase I data is thin. We have doubts.',
    );
  });
});
