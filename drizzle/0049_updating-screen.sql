ALTER TABLE "system_notice" DROP CONSTRAINT "system_notice_tone_check";--> statement-breakpoint
ALTER TABLE "system_notice" ADD COLUMN "updating_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "system_notice" ADD COLUMN "updating_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "system_notice" ADD CONSTRAINT "system_notice_tone_check" CHECK ("system_notice"."tone" in ('info', 'warning', 'urgent'));