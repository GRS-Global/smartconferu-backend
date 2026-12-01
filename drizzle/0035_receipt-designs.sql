CREATE TABLE "receipt_designs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conference_id" uuid NOT NULL,
	"name" text NOT NULL,
	"template_key" text NOT NULL,
	"design" jsonb NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "registration_settings" DROP CONSTRAINT "registration_settings_template_check";--> statement-breakpoint
ALTER TABLE "registration_settings" ADD COLUMN "active_design_id" uuid;--> statement-breakpoint
ALTER TABLE "receipt_designs" ADD CONSTRAINT "receipt_designs_conference_id_conferences_id_fk" FOREIGN KEY ("conference_id") REFERENCES "public"."conferences"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receipt_designs" ADD CONSTRAINT "receipt_designs_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receipt_designs" ADD CONSTRAINT "receipt_designs_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "receipt_designs_conference_idx" ON "receipt_designs" USING btree ("conference_id");--> statement-breakpoint
ALTER TABLE "registration_settings" ADD CONSTRAINT "registration_settings_active_design_id_receipt_designs_id_fk" FOREIGN KEY ("active_design_id") REFERENCES "public"."receipt_designs"("id") ON DELETE set null ON UPDATE no action;