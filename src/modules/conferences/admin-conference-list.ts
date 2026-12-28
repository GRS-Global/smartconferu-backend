import { inDayRange } from '../../core/http/date-range.js';
import type {
  AdminConferenceCounts,
  AdminConferencePageQuery,
  ConferenceStatus,
} from './dto/conference.dto.js';

/** What the list rules need to know about a conference (the Super Admin's Conferences page). */
export interface ListedConference {
  status: ConferenceStatus;
  suspended: boolean;
  onTrial: boolean;
  licenseExpiry: string;
  startDate: string | null;
  endDate: string | null;
  submissionDeadline: string | null;
  title: string;
  acronym: string;
  city: string | null;
  country: string | null;
  createdAt: string;
  requester: { id: string; name: string; affiliation: string | null };
}

type Group = NonNullable<AdminConferencePageQuery['group']>;

export const todayIso = (): string => new Date().toISOString().slice(0, 10);

export const daysLeft = (iso: string, today: string): number =>
  Math.round(
    (new Date(iso).getTime() - new Date(today).getTime()) / 86_400_000,
  );

/** What the list shows: a live conference is on its trial, past its license, or finished (its dates are over). */
export function shownStatus(c: ListedConference, today: string): string {
  if (c.suspended) {
    return 'suspended';
  }
  if (c.status !== 'active') {
    return c.status;
  }
  if (c.licenseExpiry < today) {
    return 'expired';
  }
  if (c.endDate && c.endDate.slice(0, 10) < today) {
    return 'finished';
  }
  return c.onTrial ? 'trial' : 'active';
}

export function inGroup(c: ListedConference, g: Group, today: string): boolean {
  const s = shownStatus(c, today);
  switch (g) {
    case 'all':
      return s !== 'deleted';
    case 'live':
      return s === 'active' || s === 'trial';
    case 'trial':
      return s === 'trial';
    case 'waiting':
      return s === 'pending_approval';
    case 'finished':
      return s === 'finished' || s === 'expired' || s === 'archived';
    case 'closed':
      return s === 'suspended' || s === 'rejected' || s === 'deleted';
  }
}

/** Where a live conference stands, from its dates. */
export function stageOf(
  c: ListedConference,
  today: string,
): 'setup' | 'open' | 'review' | 'now' | 'over' {
  if (c.endDate && c.endDate.slice(0, 10) < today) {
    return 'over';
  }
  if (c.startDate && c.startDate.slice(0, 10) <= today) {
    return 'now';
  }
  if (!c.submissionDeadline) {
    return 'setup';
  }
  return c.submissionDeadline.slice(0, 10) >= today ? 'open' : 'review';
}

const place = (c: ListedConference) =>
  [c.city, c.country].filter(Boolean).join(', ');

/** The tiles on top: every conference, whatever the filters. */
export function countConferences(
  all: ListedConference[],
  today: string,
): AdminConferenceCounts {
  const counts: AdminConferenceCounts = {
    all: 0,
    live: 0,
    trial: 0,
    waiting: 0,
    finished: 0,
    closed: 0,
    endingSoon: 0,
  };
  for (const c of all) {
    for (const g of [
      'all',
      'live',
      'trial',
      'waiting',
      'finished',
      'closed',
    ] as const) {
      if (inGroup(c, g, today)) {
        counts[g] += 1;
      }
    }
    if (inGroup(c, 'live', today)) {
      const left = daysLeft(c.licenseExpiry, today);
      if (left >= 0 && left <= 30) {
        counts.endingSoon += 1;
      }
    }
  }
  return counts;
}

/** The group, stage, license, country and search filters of the Conferences page. */
export function filterConferences<T extends ListedConference>(
  all: T[],
  q: AdminConferencePageQuery,
  today: string,
): T[] {
  const group = q.group ?? 'all';
  const stage = q.stage ?? 'any';
  const license = q.license ?? 'any';
  const needle = (q.search ?? '').trim().toLowerCase();
  return all.filter((c) => {
    if (!inGroup(c, group, today)) {
      return false;
    }
    if (
      stage !== 'any' &&
      !(c.status === 'active' && !c.suspended && stageOf(c, today) === stage)
    ) {
      return false;
    }
    if (license !== 'any') {
      const live = c.status === 'active' || c.status === 'archived';
      const left = daysLeft(c.licenseExpiry, today);
      const ok =
        license === 'trial'
          ? c.onTrial
          : license === 'ended'
            ? left < 0
            : left >= 0 && left <= (license === 'week' ? 7 : 30);
      if (!live || !ok) {
        return false;
      }
    }
    if (q.requesterId && c.requester.id !== q.requesterId) {
      return false;
    }
    if (q.country && c.country !== q.country) {
      return false;
    }
    if (!inDayRange(c.createdAt, q.createdFrom, q.createdTo)) {
      return false;
    }
    if (!inDayRange(c.startDate, q.startFrom, q.startTo)) {
      return false;
    }
    return (
      !needle ||
      `${c.title} ${c.acronym} ${c.requester.name} ${c.requester.affiliation ?? ''} ${place(c)}`
        .toLowerCase()
        .includes(needle)
    );
  });
}

/** Counts first for these keys, so the list has to know them for every match before it can sort. */
export const FIGURE_SORTS = ['papers', 'reviews', 'registered'] as const;

export const defaultDir = (sort: string): 'asc' | 'desc' =>
  sort === 'created' || FIGURE_SORTS.includes(sort as 'papers')
    ? 'desc'
    : 'asc';

/** A sort value; strings and numbers both compare with < and >. */
export type SortValue = string | number;

export function sortConferences<T extends ListedConference>(
  rows: T[],
  value: (c: T) => SortValue,
  dir: 'asc' | 'desc',
): T[] {
  const sign = dir === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    const x = value(a);
    const y = value(b);
    if (x !== y) {
      return (x < y ? -1 : 1) * sign;
    }
    return b.createdAt.localeCompare(a.createdAt);
  });
}
