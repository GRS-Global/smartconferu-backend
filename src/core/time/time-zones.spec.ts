import { describe, expect, it } from 'vitest';
import {
  ALL_PLACE_ZONES,
  countryCode,
  isTimeZone,
  localClock,
  offsetClock,
  zoneOfPlace,
} from './time-zones.js';

describe('time zones', () => {
  it('knows every zone it names', () => {
    for (const zone of ALL_PLACE_ZONES) {
      expect(isTimeZone(zone), zone).toBe(true);
    }
    expect(isTimeZone('Asia/Kolkata')).toBe(true);
    expect(isTimeZone('Mars/Olympus')).toBe(false);
    expect(isTimeZone('')).toBe(false);
    expect(isTimeZone(42)).toBe(false);
  });

  it('reads country names as the app stores them and as authors type them', () => {
    expect(countryCode('India')).toBe('IN');
    expect(countryCode('USA')).toBe('US');
    expect(countryCode('United States of America')).toBe('US');
    expect(countryCode('Türkiye')).toBe('TR');
    expect(countryCode('Congo (DR)')).toBe('CD');
    expect(countryCode('  u.k. ')).toBe('GB');
    expect(countryCode('IN')).toBe('IN');
    expect(countryCode('Atlantis')).toBeNull();
    expect(countryCode(null)).toBeNull();
  });

  it('guesses a zone from the country, refined by the city where the country spans several', () => {
    expect(zoneOfPlace('India', 'Pune')).toBe('Asia/Kolkata');
    expect(zoneOfPlace('United States', 'Stanford')).toBe(
      'America/Los_Angeles',
    );
    expect(zoneOfPlace('USA', 'Berkeley, CA')).toBe('America/Los_Angeles');
    expect(zoneOfPlace('USA', 'Austin, Texas')).toBe('America/Chicago');
    expect(zoneOfPlace('USA', 'Boulder')).toBe('America/Denver');
    expect(zoneOfPlace('USA', 'New York')).toBe('America/New_York');
    expect(zoneOfPlace('USA', 'Columbia University, New York')).toBe(
      'America/New_York',
    );
    expect(zoneOfPlace('USA', null)).toBe('America/New_York');
    expect(zoneOfPlace('Australia', 'Perth')).toBe('Australia/Perth');
    expect(zoneOfPlace('Canada', 'Vancouver, British Columbia')).toBe(
      'America/Vancouver',
    );
    expect(zoneOfPlace('Russia', 'Novosibirsk')).toBe('Asia/Novosibirsk');
    expect(zoneOfPlace('Atlantis', 'Pune')).toBeNull();
  });

  it('tells the local day and time, daylight saving included', () => {
    const now = new Date('2026-12-03T02:40:00Z');
    expect(localClock(now, 'Asia/Kolkata')).toEqual({
      day: '2026-12-03',
      minutes: 8 * 60 + 10,
    });
    expect(localClock(now, 'America/New_York')).toEqual({
      day: '2026-12-02',
      minutes: 21 * 60 + 40,
    });
    // July: New York is on daylight time (UTC-4).
    expect(
      localClock(new Date('2026-07-01T12:00:00Z'), 'America/New_York'),
    ).toEqual({ day: '2026-07-01', minutes: 8 * 60 });
    expect(offsetClock(now, 330)).toEqual({
      day: '2026-12-03',
      minutes: 8 * 60 + 10,
    });
  });
});
