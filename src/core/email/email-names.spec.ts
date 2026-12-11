import { describe, expect, it } from 'vitest';
import { recipientNames } from './email-queue.service.js';

describe('the names an email greets its recipient by', () => {
  const email = (name: string | null, values = {}) => ({
    template: 'x',
    to: { email: 'a@b.c', name },
    values,
  });

  it('uses the profile for an account', () => {
    expect(
      recipientNames(email('Janwale Asaram'), {
        firstName: 'Asaram',
        lastName: 'Janwale',
      }),
    ).toEqual({
      first_name: 'Asaram',
      last_name: 'Janwale',
      full_name: 'Asaram Janwale',
    });
  });

  it('uses the full name on the paper for someone without an account, never a guessed first word', () => {
    expect(recipientNames(email('Dr. Janwale Asaram'), undefined)).toEqual({
      first_name: 'Dr. Janwale Asaram',
      full_name: 'Dr. Janwale Asaram',
    });
  });

  it('falls back to what the caller gave when there is no name at all', () => {
    expect(
      recipientNames(email(null, { first_name: 'ada' }), undefined),
    ).toEqual({ first_name: 'ada', full_name: 'ada' });
    expect(recipientNames(email(null), undefined)).toEqual({});
  });
});
