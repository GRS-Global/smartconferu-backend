import { CHAIR_SETTINGS_KEYS, settingsProblems } from './settings-keys.js';

describe('settingsProblems', () => {
  it('accepts every setting Conference Settings saves, in the shape it sends', () => {
    const patch = {
      submissionPolicy: { accepting: true },
      reviewPolicy: { abstractFirst: false },
      reviewLimits: { reviewersPerPaper: 3 },
      reviewTimeline: { days: 21 },
      screeningReminders: { initialCheck: { on: true } },
      reviewForm: { sections: [] },
      reviewInstructions: { text: '<p>Hi</p>' },
      submissionForm: { extras: [] },
      presentationTypes: ['Oral'],
      tracks: [],
    };
    expect(Object.keys(patch).sort()).toEqual(
      Object.keys(CHAIR_SETTINGS_KEYS).sort(),
    );
    expect(settingsProblems(patch)).toEqual([]);
  });

  it('lets a key be removed with null', () => {
    expect(settingsProblems({ reviewForm: null, tracks: null })).toEqual([]);
  });

  it('refuses unknown keys, the platform’s own keys and inherited names', () => {
    const problems = settingsProblems({
      foo: 1,
      setupTour: {},
      analyticsRounds: [],
      screening: {},
      emailAttachPaper: {},
      constructor: {},
      __proto__x: {},
    });
    expect(problems.map((p) => p.field).sort()).toEqual([
      'settings.__proto__x',
      'settings.analyticsRounds',
      'settings.constructor',
      'settings.emailAttachPaper',
      'settings.foo',
      'settings.screening',
      'settings.setupTour',
    ]);
  });

  it('refuses a value of the wrong shape', () => {
    expect(
      settingsProblems({ tracks: {}, reviewForm: [], presentationTypes: 'x' })
        .length,
    ).toBe(3);
  });
});
