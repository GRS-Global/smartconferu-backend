import { registerDecorator, type ValidationOptions } from 'class-validator';

/** A Terms of Service version as the web app names it, e.g. `2026-10-01` or `v3`. */
export const TERMS_VERSION_PATTERN = /^[\w.-]{1,40}$/;

/** Private profile details are a free-form object: capped so it can't be used as file storage. */
export const PROFILE_DETAILS_MAX_BYTES = 20_000;

/** The value is a plain object whose JSON is at most `maxBytes` long. */
export function IsJsonObjectOfSize(
  maxBytes: number,
  options?: ValidationOptions,
): PropertyDecorator {
  return (target, propertyName) => {
    registerDecorator({
      name: 'isJsonObjectOfSize',
      target: target.constructor,
      propertyName: propertyName as string,
      options: {
        message: `$property must be an object of at most ${maxBytes} bytes`,
        ...options,
      },
      validator: {
        validate(value: unknown): boolean {
          if (
            typeof value !== 'object' ||
            value === null ||
            Array.isArray(value)
          ) {
            return false;
          }
          return Buffer.byteLength(JSON.stringify(value), 'utf8') <= maxBytes;
        },
      },
    });
  };
}

/**
 * True when `value` is a finite number with at most `places` decimals. Works on the number itself,
 * never on its text, so exponent forms such as `1e-7` or `1e+21` are answered (false) instead of
 * crashing the way class-validator's `maxDecimalPlaces` does.
 */
export function hasMaxDecimals(value: unknown, places: number): boolean {
  if (typeof value !== 'number' || !Number.isFinite(value)) return false;
  const factor = 10 ** places;
  const scaled = value * factor;
  // Too large to tell its decimals apart (e.g. 1e+21): not a sum anyone types.
  if (Math.abs(scaled) > Number.MAX_SAFE_INTEGER) return false;
  // Round trip: the value with its extra decimals dropped must be the same number. A difference of
  // the order of one floating-point step is noise (0.1 + 0.2, or 0.29 as 28.999999999999996 cents);
  // anything more (1e-7, 10.000000001) is a real extra decimal.
  const back = Math.round(scaled) / factor;
  return (
    Math.abs(back - value) <= Number.EPSILON * Math.max(1, Math.abs(value))
  );
}

/** The value is a finite number with at most `places` decimals (see `hasMaxDecimals`). */
export function MaxDecimals(
  places: number,
  options?: ValidationOptions,
): PropertyDecorator {
  return (target, propertyName) => {
    registerDecorator({
      name: 'maxDecimals',
      target: target.constructor,
      propertyName: propertyName as string,
      constraints: [places],
      options: {
        message: `$property must be a number with at most ${places} decimals`,
        ...options,
      },
      validator: {
        validate(value: unknown): boolean {
          return hasMaxDecimals(value, places);
        },
      },
    });
  };
}
