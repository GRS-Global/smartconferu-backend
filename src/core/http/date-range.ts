/** A day as the date filters of the Super Admin lists send it: YYYY-MM-DD. */
export const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const DAY_MESSAGE = 'Use a date like 2026-12-31.';

/** The first instant of a day (UTC). */
export const startOfDay = (day: string): Date =>
  new Date(`${day}T00:00:00.000Z`);

/** The first instant AFTER a day (UTC): `created_at < endOfDay(to)` keeps the whole last day. */
export const dayAfter = (day: string): Date =>
  new Date(startOfDay(day).getTime() + 86_400_000);

/** Whether an ISO date or time falls on a day inside from..to (either end may be left out); compared by its UTC date. */
export const inDayRange = (
  iso: string | null | undefined,
  from?: string,
  to?: string,
): boolean => {
  if (!from && !to) return true;
  if (!iso) return false;
  const day = iso.slice(0, 10);
  return (!from || day >= from) && (!to || day <= to);
};
