import { describe, expect, it } from 'vitest';
import {
  clusterNames,
  handlesOf,
  handlesOfEntry,
  sameInstitution,
} from './institution-match.js';

const same = (a: string, b: string) =>
  sameInstitution(handlesOf(a), handlesOf(b));

describe('institution spellings', () => {
  it('groups the ways members write one university', () => {
    const names = [
      'GTU',
      'G.T.U',
      'GTU Ahmedabad',
      'gtu gujarat',
      'Gujarat Technological University, Gujarat',
      'Gujarat University',
      'Nirma University',
    ];
    const groups = clusterNames(names);
    expect(new Set(groups.slice(0, 5)).size).toBe(1);
    expect(groups[5]).not.toBe(groups[0]);
    expect(groups[6]).not.toBe(groups[0]);
    expect(groups[6]).not.toBe(groups[5]);
  });

  it('matches an acronym in brackets and initials plus a place', () => {
    expect(same('Gujarat Technological University (GTU)', 'GTU')).toBe(true);
    expect(same('IIT Bombay', 'Indian Institute of Technology Bombay')).toBe(
      true,
    );
    expect(same('IIT Bombay', 'IIT Delhi')).toBe(false);
  });

  it('does not join names that only share a common word', () => {
    expect(same('Gujarat University', 'Gujarat Technological University')).toBe(
      false,
    );
    expect(same('University of Mumbai', 'University of Pune')).toBe(false);
    expect(same('National College', 'National Institute')).toBe(false);
  });

  it('finds the listed entry through its short forms', () => {
    const listed = handlesOfEntry('Gujarat Technological University', ['gtu']);
    expect(sameInstitution(handlesOf('gtu ahmedabad'), listed)).toBe(true);
    expect(sameInstitution(handlesOf('Gujarat University'), listed)).toBe(
      false,
    );
  });
});
