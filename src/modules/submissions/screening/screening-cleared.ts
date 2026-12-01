import type { ScreeningSettings } from './screening-rules.js';

type Json = Record<string, unknown>;
const obj = (v: unknown): Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Json) : {};

/**
 * Has this version of the paper cleared the screening the conference runs? The initial check must be
 * "passed" (when the conference runs it) and the plagiarism check "clear" (when it runs that), or the
 * chair marked the paper "Plagiarism clear" by hand. The same reading as the screening tables
 * (frontend features/chair/stage.ts, screeningStageOf).
 */
export function screeningCleared(
  paper: { screening: unknown; outcome: string },
  version: number,
  settings: Pick<ScreeningSettings, 'initialCheck' | 'plagiarism'>,
): boolean {
  const record = obj(obj(paper.screening)[String(version)]);
  const check = obj(record.check);
  const decision = settings.initialCheck
    ? typeof check.decision === 'string'
      ? check.decision
      : check.passed === true
        ? 'passed'
        : 'pending'
    : 'passed';
  if (decision === 'revision' || decision === 'reject' || decision === 'hold') {
    return false;
  }
  if (paper.outcome === 'plagiarism_clear') {
    return true;
  }
  if (decision !== 'passed') {
    return false;
  }
  return !settings.plagiarism || obj(record.outcome).kind === 'clear';
}
