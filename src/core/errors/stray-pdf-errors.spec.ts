import { describe, expect, it } from 'vitest';
import { isPdfJsError } from './stray-pdf-errors.js';

class XRefEntryException extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'XRefEntryException';
  }
}

describe('isPdfJsError', () => {
  it('recognises the errors pdf.js raises about a damaged file', () => {
    expect(
      isPdfJsError(
        new XRefEntryException('Bad (uncompressed) XRef entry: 529R'),
      ),
    ).toBe(true);
    expect(isPdfJsError({ name: 'InvalidPDFException' })).toBe(true);
    expect(isPdfJsError({ name: 'FormatError' })).toBe(true);
  });

  it('leaves every other rejection alone, so a real bug still stops the process', () => {
    expect(isPdfJsError(new Error('boom'))).toBe(false);
    expect(isPdfJsError(new TypeError('x is undefined'))).toBe(false);
    expect(isPdfJsError('XRefEntryException')).toBe(false);
    expect(isPdfJsError(null)).toBe(false);
    expect(isPdfJsError(undefined)).toBe(false);
  });
});
