-- Safe to run twice: this was first applied as 0044 on feature/institution-synonyms and is now 0047 after master's 0044-0046.
CREATE TABLE IF NOT EXISTS "institution_lookups" (
	"name_key" text PRIMARY KEY NOT NULL,
	"query" text[] NOT NULL,
	"result" jsonb NOT NULL,
	"model" text NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "institutions" ADD COLUMN IF NOT EXISTS "city" text;--> statement-breakpoint
ALTER TABLE "institutions" ADD COLUMN IF NOT EXISTS "website" text;--> statement-breakpoint
ALTER TABLE "institution_lookups" DROP CONSTRAINT IF EXISTS "institution_lookups_created_by_users_id_fk";--> statement-breakpoint
ALTER TABLE "institution_lookups" ADD CONSTRAINT "institution_lookups_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;