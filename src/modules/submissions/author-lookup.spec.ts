import { lookupAffiliations, splitLocation } from './author-lookup.js';

describe('author lookup', () => {
  it('splits a location into city and country', () => {
    expect(splitLocation('Pune, India', 'USA')).toEqual({
      city: 'Pune',
      country: 'India',
    });
    expect(splitLocation('Singapore', 'Singapore')).toEqual({
      city: 'Singapore',
      country: 'Singapore',
    });
    expect(splitLocation('', 'India')).toEqual({ city: '', country: 'India' });
    expect(splitLocation('New Delhi, Delhi, India', '')).toEqual({
      city: 'New Delhi',
      country: 'India',
    });
  });

  it('offers every current affiliation, the primary one first, and leaves out past ones', () => {
    const list = lookupAffiliations(
      { affiliation: 'IIT Bombay', country: 'India' },
      {
        city: 'Mumbai',
        affiliations: [
          { institution: 'MIT', department: 'EECS', location: 'Boston, USA' },
          {
            institution: 'IIT Bombay',
            department: 'CSE',
            location: 'Mumbai, India',
            primary: true,
          },
          { institution: 'Old College', endYear: '2015' },
          { institution: 'mit', department: 'Duplicate' },
        ],
      },
    );
    expect(list).toEqual([
      {
        institution: 'IIT Bombay',
        department: 'CSE',
        city: 'Mumbai',
        country: 'India',
        primary: true,
      },
      {
        institution: 'MIT',
        department: 'EECS',
        city: 'Boston',
        country: 'USA',
        primary: false,
      },
    ]);
  });

  it('builds one affiliation from the flat profile fields when there is no list', () => {
    expect(
      lookupAffiliations(
        { affiliation: 'IIT Bombay', country: 'India' },
        { affiliationDepartment: 'CSE', city: 'Mumbai' },
      ),
    ).toEqual([
      {
        institution: 'IIT Bombay',
        department: 'CSE',
        city: 'Mumbai',
        country: 'India',
        primary: true,
      },
    ]);
    expect(
      lookupAffiliations({ affiliation: null, country: null }, {}),
    ).toEqual([]);
  });

  it("puts the account's own affiliation first, whatever the list says", () => {
    const list = lookupAffiliations(
      { affiliation: 'New Name University', country: 'India' },
      {
        affiliations: [{ institution: 'Old Name University', primary: true }],
        city: 'Pune',
      },
    );
    expect(list[0]).toMatchObject({
      institution: 'New Name University',
      city: 'Pune',
      primary: true,
    });
  });
});
