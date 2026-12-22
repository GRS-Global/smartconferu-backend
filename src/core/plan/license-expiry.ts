const TRIAL_DAYS = 30;

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The conference's license end: what a Super Admin set; otherwise one month after the
 * conference ends; with no end date yet, 30 days from its creation.
 */
export function licenseExpiryOf(conference: {
  details: unknown;
  createdAt: Date;
  endDate?: string | Date | null;
}): {
  expiry: string;
  onTrial: boolean;
} {
  const set = (conference.details as Record<string, unknown>).licenseExpiry;
  if (typeof set === 'string' && ISO_DAY.test(set)) {
    return { expiry: set, onTrial: false };
  }
  const end =
    conference.endDate instanceof Date
      ? day(conference.endDate)
      : (conference.endDate ?? '').slice(0, 10);
  return {
    expiry: ISO_DAY.test(end)
      ? addMonth(end)
      : addDays(day(conference.createdAt), TRIAL_DAYS),
    onTrial: true,
  };
}

export const day = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (isoDay: string, days: number) => {
  const d = new Date(`${isoDay}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return day(d);
};
/** One calendar month later; a day the next month lacks becomes its last day (31 Jan -> 28/29 Feb). */
export const addMonth = (isoDay: string) => {
  const [y, m, dd] = isoDay.split('-').map(Number) as [number, number, number];
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return day(new Date(Date.UTC(y, m, Math.min(dd, last))));
};
