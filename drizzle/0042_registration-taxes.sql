ALTER TABLE "conference_participants" ADD COLUMN "registered_on" date;--> statement-breakpoint
ALTER TABLE "conference_participants" ADD COLUMN "taxes" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "registration_settings" ADD COLUMN "tax_registration_no" text;--> statement-breakpoint
-- Registered people recorded before this change: the payment date, else the day the record was made.
UPDATE "conference_participants" SET "registered_on" = COALESCE("paid_on", ("created_at" AT TIME ZONE 'UTC')::date) WHERE "registered" AND "registered_on" IS NULL;
