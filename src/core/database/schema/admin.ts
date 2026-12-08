import {
  index,
  pgTable,
  primaryKey,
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
