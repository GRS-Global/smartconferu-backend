import 'reflect-metadata';
import { validateSync } from 'class-validator';
import { describe, expect, it } from 'vitest';
import { hasMaxDecimals, MaxDecimals } from './validators.js';

describe('hasMaxDecimals', () => {
  it('accepts numbers with at most the given decimals', () => {
    for (const value of [
      0.01, 10.1, 999_999_999.99, 1000, 1e3, 0, 0.29, 250, 582_705_858.95,
    ]) {
      expect(hasMaxDecimals(value, 2)).toBe(true);
    }
    expect(hasMaxDecimals(18.125, 3)).toBe(true);
  });

  it('refuses more decimals, exponent forms, non-finite numbers and non-numbers, without throwing', () => {
    for (const value of [
      10.123,
      10.000000001,
      1e-7,
      1e-10,
      1e21,
      -1e-7,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      '10',
      '1e-7',
      null,
      undefined,
      {},
    ]) {
      expect(() => hasMaxDecimals(value, 2)).not.toThrow();
      expect(hasMaxDecimals(value, 2)).toBe(false);
    }
    expect(hasMaxDecimals(1e-7, 3)).toBe(false);
    expect(hasMaxDecimals(18.1255, 3)).toBe(false);
  });
});

describe('MaxDecimals', () => {
  class Fee {
    @MaxDecimals(2, {
      message: 'amount must be a number with at most 2 decimals',
    })
    amount: unknown;
  }

  const errorsFor = (amount: unknown) => {
    const fee = new Fee();
    fee.amount = amount;
    return validateSync(fee);
  };

  it('passes a good amount', () => {
    expect(errorsFor(12.5)).toEqual([]);
  });

  it('gives its message for 1e-7 instead of crashing', () => {
    const [error] = errorsFor(1e-7);
    expect(error?.constraints).toEqual({
      maxDecimals: 'amount must be a number with at most 2 decimals',
    });
  });
});
