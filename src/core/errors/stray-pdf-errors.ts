import { Logger } from '@nestjs/common';

/**
 * pdf.js errors that were never awaited by anyone. With a damaged file (e.g. "Bad (uncompressed) XRef
 * entry: 529R") pdf.js rejects some internal promise after the call that asked for the text has already
 * failed and been answered; Node 15+ turns such a rejection into a crash of the whole API. The request
 * itself is handled (the chair gets "this file can't be opened"), so these are only logged.
 */
const PDF_JS_ERRORS = new Set([
  'XRefEntryException',
  'XRefParseException',
  'InvalidPDFException',
  'MissingPDFException',
  'ParserEOFException',
  'FormatError',
  'UnknownErrorException',
  'PasswordException',
  'AbortException',
]);

/** True for an error that pdf.js raised about a PDF it could not read. */
export function isPdfJsError(reason: unknown): boolean {
  if (typeof reason !== 'object' || reason === null) {
    return false;
  }
  const named = reason as { name?: unknown; constructor?: { name?: unknown } };
  return (
    (typeof named.name === 'string' && PDF_JS_ERRORS.has(named.name)) ||
    (typeof named.constructor?.name === 'string' &&
      PDF_JS_ERRORS.has(named.constructor.name))
  );
}

/**
 * Keeps a stray pdf.js rejection from stopping the process. Anything else is thrown again, so Node
 * still stops on a real unhandled rejection exactly as before.
 */
export function installStrayPdfErrorGuard(): void {
  const logger = new Logger('PdfReader');
  process.on('unhandledRejection', (reason) => {
    if (isPdfJsError(reason)) {
      logger.warn(
        `Ignored a stray error from reading a damaged PDF: ${String(reason).slice(0, 200)}`,
      );
      return;
    }
    throw reason;
  });
}
