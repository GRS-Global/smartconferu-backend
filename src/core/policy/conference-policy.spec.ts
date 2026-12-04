import {
  paperIdFormatOf,
  portalClosedReason,
  reviewLimitsOf,
  reviewPolicyOf,
  submissionPolicyOf,
} from './conference-policy.js';

describe('conference policy', () => {
  it('has sensible defaults for a conference that never saved its settings', () => {
    expect(submissionPolicyOf({})).toMatchObject({
      accepting: true,
      opensAt: null,
      allowUpdates: true,
      allowMultiple: true,
      editAfterAccept: false,
      maxSubmissions: null,
      maxPerAuthor: null,
      typesOn: true,
    });
    expect(reviewPolicyOf(undefined)).toMatchObject({
      abstractFirst: true,
      unassignedAccess: false,
      shareResults: true,
      hiddenFields: [],
      sameReviewersForRevision: false,
    });
    expect(reviewLimitsOf({})).toEqual({
      reviewersPerPaper: null,
      maxPapersPerReviewer: null,
    });
  });

  it('reads what the chair saved', () => {
    const settings = {
      submissionPolicy: {
        accepting: false,
        opensAt: '2027-03-01',
        allowUpdates: false,
        editAfterAccept: true,
        maxSubmissions: '300',
        maxPerAuthor: 3,
        typesOn: false,
      },
      reviewPolicy: {
        unassignedAccess: true,
        shareResults: false,
        hiddenFields: ['f-confidence', 7],
      },
      reviewLimits: { maxPapersPerReviewer: 5 },
    };
    expect(submissionPolicyOf(settings)).toMatchObject({
      accepting: false,
      opensAt: '2027-03-01',
      allowUpdates: false,
      editAfterAccept: true,
      maxSubmissions: 300,
      maxPerAuthor: 3,
      typesOn: false,
    });
    expect(reviewPolicyOf(settings)).toMatchObject({
      unassignedAccess: true,
      shareResults: false,
      hiddenFields: ['f-confidence'],
    });
    expect(reviewLimitsOf(settings).maxPapersPerReviewer).toBe(5);
  });

  it('says why the portal is closed', () => {
    const now = new Date('2027-02-01T10:00:00Z');
    expect(
      portalClosedReason({ accepting: true, opensAt: null }, now),
    ).toBeNull();
    expect(
      portalClosedReason({ accepting: false, opensAt: null }, now),
    ).toContain('paused');
    expect(
      portalClosedReason({ accepting: true, opensAt: '2027-03-01' }, now),
    ).toContain('1 Mar 2027');
    expect(
      portalClosedReason({ accepting: true, opensAt: '2027-01-15' }, now),
    ).toBeNull();
  });

  it('writes paper ids as numeric unless the chair picked prefixed', () => {
    expect(paperIdFormatOf({})).toBe('numeric');
    expect(paperIdFormatOf(null)).toBe('numeric');
    expect(paperIdFormatOf({ submissionPolicy: { idFormat: 'numeric' } })).toBe(
      'numeric',
    );
    expect(
      paperIdFormatOf({ submissionPolicy: { idFormat: 'prefixed' } }),
    ).toBe('prefixed');
    expect(paperIdFormatOf({ submissionPolicy: { idFormat: 'junk' } })).toBe(
      'numeric',
    );
  });
});
