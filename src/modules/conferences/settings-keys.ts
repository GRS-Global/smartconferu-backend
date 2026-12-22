/**
 * What `PATCH conferences/:id/settings` may write. A chair saves one top-level key at a time from Conference Settings; anything
 * else in `conferences.settings` belongs to the platform (it has its own route, or is only ever written by the server) and a
 * chair must not be able to overwrite it through this one.
 */
type Shape = 'object' | 'array';

/** The keys Conference Settings saves here, and the shape each one has (null removes a key). */
export const CHAIR_SETTINGS_KEYS: Readonly<Record<string, Shape>> = {
  submissionPolicy: 'object',
  reviewPolicy: 'object',
  reviewLimits: 'object',
  reviewTimeline: 'object',
  screeningReminders: 'object',
  reviewForm: 'object',
  reviewInstructions: 'object',
  submissionForm: 'object',
  presentationTypes: 'array',
  tracks: 'array',
};

/** Kept by the platform, with their own routes: screening-settings, email-templates, analytics rounds, the setup guide. */
const PLATFORM_KEYS = new Set([
  'screening',
  'emailAttachPaper',
  'analyticsRounds',
  'setupTour',
]);

export interface SettingsProblem {
  field: string;
  errors: string[];
}

/** What is wrong with a settings patch, one entry per key; empty when it is fine. */
export function settingsProblems(
  patch: Record<string, unknown>,
): SettingsProblem[] {
  const problems: SettingsProblem[] = [];
  for (const [key, value] of Object.entries(patch)) {
    const shape = Object.hasOwn(CHAIR_SETTINGS_KEYS, key)
      ? CHAIR_SETTINGS_KEYS[key]
      : undefined;
    if (!shape) {
      problems.push({
        field: `settings.${key}`,
        errors: [
          PLATFORM_KEYS.has(key)
            ? 'is kept by the platform and cannot be set here'
            : 'is not a conference setting',
        ],
      });
      continue;
    }
    if (value === null) continue; // removes the key
    const ok =
      shape === 'array'
        ? Array.isArray(value)
        : typeof value === 'object' && !Array.isArray(value);
    if (!ok) {
      problems.push({
        field: `settings.${key}`,
        errors: [`must be ${shape === 'array' ? 'a list' : 'an object'}`],
      });
    }
  }
  return problems;
}
