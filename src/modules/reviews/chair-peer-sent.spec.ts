import { describe, expect, it } from 'vitest';
import { peerPasses, peerSentOf, type PeerEntry } from './chair-peer-review.js';

const line = (key: string, sent: string | null) => ({
  key,
  review: sent ? { submittedAt: new Date(`${sent}T09:00:00.000Z`) } : null,
});
const entry = (id: string, lines: ReturnType<typeof line>[]) =>
  ({
    row: { id },
    label: id,
    track: '',
    decided: false,
    stage: 'review',
    reviewers: lines.length,
    reviewsIn: 0,
    overdue: 0,
    extensions: 0,
    nextDue: '',
    avg: null,
    split: false,
    lines,
    search: id,
    ic: null,
    pl: null,
    keys: [],
  }) as unknown as PeerEntry;

describe('Peer Review: papers by the day a review was sent', () => {
  const a = entry('a', [line('u:1', '2026-12-01'), line('u:2', '2026-12-10')]);
  const b = entry('b', [line('u:1', '2026-12-10')]);
  const c = entry('c', [line('u:3', null)]);
  const now = Date.now();

  it('lists a paper when any of its reviews was sent in the range', () => {
    const f = { filter: 'all', sentFrom: '2026-12-10', sentTo: '2026-12-10' };
    expect([a, b, c].filter((e) => peerPasses(e, f, 2, now))).toEqual([a, b]);
    expect(
      [a, b, c].filter((e) =>
        peerPasses(e, { filter: 'all', sentTo: '2026-12-05' }, 2, now),
      ),
    ).toEqual([a]);
  });

  it('counts reviews, reviewers and papers of the range', () => {
    expect(peerSentOf([a, b, c], '2026-12-01', '2026-12-31')).toEqual({
      reviews: 3,
      reviewers: 2,
      papers: 2,
    });
    expect(peerSentOf([a, b, c], '2027-01-01')).toEqual({
      reviews: 0,
      reviewers: 0,
      papers: 0,
    });
  });
});
