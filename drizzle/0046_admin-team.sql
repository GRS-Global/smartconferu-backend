-- Safe to run twice: the same migration was first applied under the number 0043 (master) and is now 0046.
CREATE TABLE IF NOT EXISTS "admin_invites" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"first_name" text NOT NULL,
	"last_name" text DEFAULT '' NOT NULL,
	"user_id" uuid,
	"invited_by" uuid,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"accepted_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "is_main_admin" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "admin_only" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "admin_invites" DROP CONSTRAINT IF EXISTS "admin_invites_user_id_users_id_fk";--> statement-breakpoint
ALTER TABLE "admin_invites" ADD CONSTRAINT "admin_invites_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admin_invites" DROP CONSTRAINT IF EXISTS "admin_invites_invited_by_users_id_fk";--> statement-breakpoint
ALTER TABLE "admin_invites" ADD CONSTRAINT "admin_invites_invited_by_users_id_fk" FOREIGN KEY ("invited_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "admin_invites_token_key" ON "admin_invites" USING btree ("token_hash");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "admin_invites_open_email_key" ON "admin_invites" USING btree (lower("email")) WHERE "admin_invites"."accepted_at" is null and "admin_invites"."cancelled_at" is null;--> statement-breakpoint
-- The admins there are today are the main admins, and use the console only.
UPDATE "users" SET "is_main_admin" = true, "admin_only" = true WHERE "is_super_admin";
