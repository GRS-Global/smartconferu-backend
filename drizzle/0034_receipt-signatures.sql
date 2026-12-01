CREATE TABLE "receipt_signatures" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conference_id" uuid NOT NULL,
	"name" text NOT NULL,
	"designation" text DEFAULT '' NOT NULL,
	"storage_path" text NOT NULL,
	"content_type" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "conference_participants" DROP CONSTRAINT "conference_participants_signature_id_certificate_signatures_id_fk";
--> statement-breakpoint
-- Receipts have their own signatures now: a signature chosen from the certificate library no longer applies (the receipt uses the default one).
UPDATE "conference_participants" SET "signature_id" = NULL WHERE "signature_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "receipt_signatures" ADD CONSTRAINT "receipt_signatures_conference_id_conferences_id_fk" FOREIGN KEY ("conference_id") REFERENCES "public"."conferences"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receipt_signatures" ADD CONSTRAINT "receipt_signatures_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "receipt_signatures_conference_idx" ON "receipt_signatures" USING btree ("conference_id");--> statement-breakpoint
CREATE UNIQUE INDEX "receipt_signatures_one_default" ON "receipt_signatures" USING btree ("conference_id") WHERE "receipt_signatures"."is_default";--> statement-breakpoint
ALTER TABLE "conference_participants" ADD CONSTRAINT "conference_participants_signature_id_receipt_signatures_id_fk" FOREIGN KEY ("signature_id") REFERENCES "public"."receipt_signatures"("id") ON DELETE set null ON UPDATE no action;