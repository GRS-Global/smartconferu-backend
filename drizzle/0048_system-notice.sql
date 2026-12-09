CREATE TABLE "system_notice" (
	"id" smallint PRIMARY KEY DEFAULT 1 NOT NULL,
	"message" text NOT NULL,
	"tone" text DEFAULT 'warning' NOT NULL,
	"active" boolean DEFAULT false NOT NULL,
	"hide_at" timestamp with time zone,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "system_notice_single_row" CHECK ("system_notice"."id" = 1),
	CONSTRAINT "system_notice_tone_check" CHECK ("system_notice"."tone" in ('info', 'warning'))
);
--> statement-breakpoint
ALTER TABLE "system_notice" ADD CONSTRAINT "system_notice_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;