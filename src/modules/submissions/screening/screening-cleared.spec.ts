import { screeningCleared } from './screening-cleared.js';

const both = { initialCheck: true, plagiarism: true };

describe('screeningCleared', () => {
  const cleared = {
    '2': { check: { decision: 'passed' }, outcome: { kind: 'clear' } },
  };

  it('needs both checks when the conference runs both', () => {
    expect(
      screeningCleared({ screening: cleared, outcome: 'no_decision' }, 2, both),
    ).toBe(true);
    expect(
      screeningCleared(
        {
          screening: { '2': { check: { decision: 'passed' } } },
          outcome: 'no_decision',
        },
        2,
        both,
      ),
    ).toBe(false);
    expect(
      screeningCleared({ screening: {}, outcome: 'no_decision' }, 2, both),
    ).toBe(false);
  });

  it('only looks at the version asked about', () => {
    expect(
      screeningCleared({ screening: cleared, outcome: 'no_decision' }, 3, both),
    ).toBe(false);
  });

  it('skips a check the conference does not run', () => {
    expect(
      screeningCleared(
        {
          screening: { '2': { check: { decision: 'passed' } } },
          outcome: 'no_decision',
        },
        2,
        { initialCheck: true, plagiarism: false },
      ),
    ).toBe(true);
    expect(
      screeningCleared(
        {
          screening: { '2': { outcome: { kind: 'clear' } } },
          outcome: 'no_decision',
        },
        2,
        { initialCheck: false, plagiarism: true },
      ),
    ).toBe(true);
    expect(
      screeningCleared({ screening: {}, outcome: 'no_decision' }, 2, {
        initialCheck: false,
        plagiarism: false,
      }),
    ).toBe(true);
  });

  it('counts a paper marked "Plagiarism clear" by hand, unless the check sent it back', () => {
    expect(
      screeningCleared({ screening: {}, outcome: 'plagiarism_clear' }, 2, both),
    ).toBe(true);
    expect(
      screeningCleared(
        {
          screening: { '2': { check: { decision: 'revision' } } },
          outcome: 'plagiarism_clear',
        },
        2,
        both,
      ),
    ).toBe(false);
  });

  it('is not cleared while held or rejected at a check', () => {
    for (const decision of ['hold', 'revision', 'reject']) {
      expect(
        screeningCleared(
          {
            screening: {
              '2': { check: { decision }, outcome: { kind: 'clear' } },
            },
            outcome: 'no_decision',
          },
          2,
          both,
        ),
      ).toBe(false);
    }
  });
});
