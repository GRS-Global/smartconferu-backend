import { bulletsOf, numbersOf, sameNumbers } from './ai-tools.service.js';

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

describe('sameNumbers (Smart Assist never changes a number of a review)', () => {
  it('reads decimals, percentages and thousands, not the numbers of a list', () => {
    expect([
      ...numbersOf('1. p < 0.05 on 1,000 samples\n2. Accuracy is 92 %.'),
    ]).toEqual(['0.05', '1,000', '92%']);
  });

  it('accepts the same numbers in another order or layout', () => {
    expect(
      sameNumbers('Table 2 shows 92%.', '• 92% is shown in Table 2.'),
    ).toBe(true);
  });

  it('refuses a number that was changed, added or left out', () => {
    expect(sameNumbers('Accuracy is 92%.', 'Accuracy is 95%.')).toBe(false);
    expect(sameNumbers('Accuracy is good.', 'Accuracy is 95%.')).toBe(false);
    expect(sameNumbers('See Table 2 and 3.', 'See Table 2.')).toBe(false);
  });
});
