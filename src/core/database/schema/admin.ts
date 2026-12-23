import {
  boolean,
  index,
  pgTable,
  primaryKey,
  smallint,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { check } from 'drizzle-orm/pg-core';
import { createdAt, timestamptz } from './columns.js';
import { users } from './identity.js';

/**
 * The admin console's approval queues (`requests`, `deletions`, `licenses`, `cfps`) keep two kinds
 * of working notes about an item, keyed by the queue and the item's id:
 * - a claim ("Assign to me"), so two admins don't work the same item; one per item;
 * - notes: internal ones only admins see, and messages sent to the person who asked
 *   ("Ask for info"), kept here as the item's thread.
 */
export const adminClaims = pgTable(
  'admin_claims',
  {
    queue: text().notNull(),
    itemId: text('item_id').notNull(),
    adminId: uuid('admin_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    claimedAt: timestamptz('claimed_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.queue, t.itemId] }),
    index('admin_claims_admin_idx').on(t.adminId),
  ],
);

export const adminNotes = pgTable(
  'admin_notes',
  {
    id: uuid().primaryKey().defaultRandom(),
    queue: text().notNull(),
    itemId: text('item_id').notNull(),
    /** `note`: only admins see it. `message`: sent to the person who asked. */
    kind: text().notNull().default('note'),
    authorId: uuid('author_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    text: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index('admin_notes_item_idx').on(t.queue, t.itemId, t.createdAt),
    check('admin_notes_kind_check', sql`${t.kind} in ('note', 'message')`),
  ],
);

/**
 * An invitation to the admin console, sent by a main admin. Admin access is given only when the
 * person opens the emailed link: a new person chooses a password there (their account is created
 * then, its email confirmed); an existing user (`userId`) just accepts and signs in as before.
 * Only the link's hash is kept. Resending replaces the hash and the expiry.
 */
export const adminInvites = pgTable(
  'admin_invites',
  {
    id: uuid().primaryKey().defaultRandom(),
    email: text().notNull(),
    firstName: text('first_name').notNull(),
    lastName: text('last_name').notNull().default(''),
    /** The existing account being made admin; null: a new account is created on acceptance. */
    userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
    invitedBy: uuid('invited_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    tokenHash: text('token_hash').notNull(),
    expiresAt: timestamptz('expires_at').notNull(),
    acceptedAt: timestamptz('accepted_at'),
    cancelledAt: timestamptz('cancelled_at'),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('admin_invites_token_key').on(t.tokenHash),
    // One open invitation per address.
    uniqueIndex('admin_invites_open_email_key')
      .on(sql`lower(${t.email})`)
      .where(sql`${t.acceptedAt} is null and ${t.cancelledAt} is null`),
  ],
);

/**
 * The Super Admin's "System update notice": one message shown at the top of every screen
 * (signed in or not) while `active`, until an admin turns it off or `hideAt` passes. One row only
 * (id 1): changing the message replaces it. `updatedAt` tells the app it is a new message, so a
 * banner someone hid comes back when the text changes.
 */
export const systemNotice = pgTable(
  'system_notice',
  {
    id: smallint().primaryKey().default(1),
    message: text().notNull(),
    /** `info` (purple), `warning` (amber) or `urgent` (red). */
    tone: text().notNull().default('warning'),
    active: boolean().notNull().default(false),
    /** Hidden by itself from this time on; null: until an admin turns it off. */
    hideAt: timestamptz('hide_at'),
    /** The "System is updating" screen, switched on by an admin: shown from `updating_since` until `updating_until` (it turns off by itself then). Both null: off. */
    updatingSince: timestamptz('updating_since'),
    updatingUntil: timestamptz('updating_until'),
    updatedBy: uuid('updated_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    check('system_notice_single_row', sql`${t.id} = 1`),
    check(
      'system_notice_tone_check',
      sql`${t.tone} in ('info', 'warning', 'urgent')`,
    ),
  ],
);

/**
 * Platform-wide switches the Super Admin sets (one row, id 1; no row = every switch at its default, off).
 * `multiAccountEnabled`: "Switch account", one browser staying signed in to 2 accounts. Off: a browser keeps one account, as before.
 * `emailServerEnabled`: Conference Settings > Email Server (a conference's own SMTP server). Off: the page is hidden and every conference's email
 * goes out through the platform's sender; the chairs' saved settings stay.
 */
export const platformSettings = pgTable(
  'platform_settings',
  {
    id: smallint().primaryKey().default(1),
    multiAccountEnabled: boolean('multi_account_enabled')
      .notNull()
      .default(false),
    emailServerEnabled: boolean('email_server_enabled')
      .notNull()
      .default(false),
    updatedBy: uuid('updated_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [check('platform_settings_single_row', sql`${t.id} = 1`)],
);
