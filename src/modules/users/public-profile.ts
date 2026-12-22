/**
 * The public profile page (/author/<slug>): what a signed-out visitor may read about a member who switched "Public profile" on.
 * Only what is listed here leaves the server: the account email, phone, postal address, other email addresses, notification and
 * display settings, and the Super Admin's review notes are never part of it.
 */

import { onlyWebAddresses } from './profile-links.js';

/** firstName-lastName in lower case, letters and digits only: the same rule as `profileSlug` in the frontend. */
export const PUBLIC_SLUG = /^[a-z0-9-]{1,200}$/;

/** The profile_details keys a public profile may show. */
const PUBLIC_DETAIL_KEYS = [
  'webPage',
  'affiliations',
  'affiliationInstitutionId',
  'affiliationDepartment',
  'affiliationLocation',
  'affiliationStartMonth',
  'affiliationStartYear',
  'bio',
  'researchInterests',
  'city',
  'state',
  'researchGateUrl',
  'dblpUrl',
  'googleScholarUrl',
  'scopusId',
  'openAlexUrl',
  'linkedinUrl',
  'youtubeUrl',
  'facebookUrl',
  'twitterUrl',
  'githubUrl',
  'scholarNone',
  'professionalNone',
  'pastAffiliations',
  'memberSince',
  'primaryArea',
  'secondaryAreas',
  'avatarStyle',
  'verifiedProfiles',
  'confirmedProfiles',
  'showReviewerAchievements',
] as const;

/** Timeline entries (experience, education, memberships) without the private membership number and the Super Admin's reason. */
function publicTimeline(value: unknown): unknown[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((e): e is Record<string, unknown> => !!e && typeof e === 'object')
    .map((e) => {
      const { memberNumber, verificationReason, ...rest } = e;
      void memberNumber;
      void verificationReason;
      return rest;
    });
}

export function publicDetailsOf(
  data: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of PUBLIC_DETAIL_KEYS) {
    if (data[key] !== undefined) out[key] = data[key];
  }
  out.timeline = publicTimeline(data.timeline);
  return onlyWebAddresses(out);
}
