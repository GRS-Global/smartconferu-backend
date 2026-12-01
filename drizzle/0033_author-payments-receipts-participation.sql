ALTER TYPE "public"."payment_method" ADD VALUE 'offline';--> statement-breakpoint
CREATE TABLE "participation_forms" (
	"participant_id" uuid PRIMARY KEY NOT NULL,
	"mode" "attendance_mode" NOT NULL,
	"conference_date" date NOT NULL,
	"full_name" text NOT NULL,
	"email" text NOT NULL,
	"organization" text NOT NULL,
	"designation" text NOT NULL,
	"country" text NOT NULL,
	"contact_number" text NOT NULL,
	"photo_path" text NOT NULL,
	"photo_name" text NOT NULL,
	"photo_size" bigint NOT NULL,
	"receipt_name" text NOT NULL,
	"travelling_from" text,
	"submitted_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "registration_settings" (
	"conference_id" uuid PRIMARY KEY NOT NULL,
	"organiser_name" text,
	"organiser_logo_id" uuid,
	"receipt_template" text DEFAULT 'classic' NOT NULL,
	"participation_form_open" boolean DEFAULT false NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "registration_settings_template_check" CHECK ("registration_settings"."receipt_template" in ('classic', 'modern', 'minimal'))
);
--> statement-breakpoint
ALTER TABLE "conference_participants" DROP CONSTRAINT "conference_participants_paper_check";--> statement-breakpoint
ALTER TABLE "conference_participants" ALTER COLUMN "category" SET DATA TYPE text;--> statement-breakpoint
-- Co-author participants are now "author" records (every author of a paper pays on their own).
UPDATE "conference_participants" SET "category" = 'author' WHERE "category" = 'co_author';--> statement-breakpoint
DROP TYPE "public"."participant_category";--> statement-breakpoint
CREATE TYPE "public"."participant_category" AS ENUM('standard', 'student', 'author');--> statement-breakpoint
ALTER TABLE "conference_participants" ALTER COLUMN "category" SET DATA TYPE "public"."participant_category" USING "category"::"public"."participant_category";--> statement-breakpoint
ALTER TABLE "conference_participants" ADD COLUMN "author_id" uuid;--> statement-breakpoint
ALTER TABLE "conference_participants" ADD COLUMN "registered" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "conference_participants" ADD COLUMN "currency" text;--> statement-breakpoint
ALTER TABLE "conference_participants" ADD COLUMN "receipt_no" integer;--> statement-breakpoint
ALTER TABLE "conference_participants" ADD COLUMN "signature_id" uuid;--> statement-breakpoint
ALTER TABLE "conference_participants" ADD COLUMN "receipt_sent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "conference_participants" ADD COLUMN "receipt_token" text;--> statement-breakpoint
ALTER TABLE "participation_forms" ADD CONSTRAINT "participation_forms_participant_id_conference_participants_id_fk" FOREIGN KEY ("participant_id") REFERENCES "public"."conference_participants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "participation_forms" ADD CONSTRAINT "participation_forms_submitted_by_users_id_fk" FOREIGN KEY ("submitted_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "registration_settings" ADD CONSTRAINT "registration_settings_conference_id_conferences_id_fk" FOREIGN KEY ("conference_id") REFERENCES "public"."conferences"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "registration_settings" ADD CONSTRAINT "registration_settings_organiser_logo_id_certificate_assets_id_fk" FOREIGN KEY ("organiser_logo_id") REFERENCES "public"."certificate_assets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "registration_settings" ADD CONSTRAINT "registration_settings_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conference_participants" ADD CONSTRAINT "conference_participants_author_id_submission_authors_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."submission_authors"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conference_participants" ADD CONSTRAINT "conference_participants_signature_id_certificate_signatures_id_fk" FOREIGN KEY ("signature_id") REFERENCES "public"."certificate_signatures"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "conference_participants_author_key" ON "conference_participants" USING btree ("author_id");--> statement-breakpoint
CREATE UNIQUE INDEX "conference_participants_receipt_token_key" ON "conference_participants" USING btree ("receipt_token");--> statement-breakpoint
CREATE UNIQUE INDEX "conference_participants_receipt_no_key" ON "conference_participants" USING btree ("conference_id","receipt_no");--> statement-breakpoint
-- Link the author records to their author line on the paper, by email.
UPDATE "conference_participants" p SET "author_id" = a."id"
FROM "submission_authors" a
WHERE p."submission_id" = a."submission_id" AND a."email" IS NOT NULL AND lower(a."email") = lower(p."email");--> statement-breakpoint
-- A paper's recorded payment moves to one of its authors: the presenter, else the corresponding author, else the first author with an email.
INSERT INTO "conference_participants" ("conference_id", "category", "submission_id", "author_id", "registered", "name", "email", "affiliation", "country", "attendance", "payment", "amount", "method", "paid_on", "transaction_ref", "payer_name", "receipt_path", "receipt_name", "receipt_size", "receipt_uploaded_at", "note", "created_by", "updated_by")
SELECT s."conference_id", 'author', r."submission_id", a."id", true, a."name", a."email", a."affiliation", a."country", r."attendance", r."payment", r."amount", r."method", r."paid_on", r."transaction_ref", r."payer_name", r."receipt_path", r."receipt_name", r."receipt_size", r."receipt_uploaded_at", NULL, r."updated_by", r."updated_by"
FROM "submission_registrations" r
JOIN "submissions" s ON s."id" = r."submission_id"
JOIN LATERAL (
  SELECT sa.* FROM "submission_authors" sa
  WHERE sa."submission_id" = r."submission_id" AND sa."email" IS NOT NULL
  ORDER BY (r."presenter_email" IS NOT NULL AND lower(sa."email") = lower(r."presenter_email")) DESC, sa."is_corresponding" DESC, sa."position"
  LIMIT 1
) a ON true
WHERE r."payment" <> 'not_paid'
  AND NOT EXISTS (
    SELECT 1 FROM "conference_participants" p
    WHERE p."submission_id" = r."submission_id" AND lower(p."email") = lower(a."email")
  );--> statement-breakpoint
-- Every paid fee gets its receipt number: 1, 2, 3… per conference, in the order the fees were paid.
UPDATE "conference_participants" p SET "receipt_no" = n."no"
FROM (
  SELECT "id", row_number() OVER (PARTITION BY "conference_id" ORDER BY "paid_on" NULLS LAST, "created_at", "id") AS "no"
  FROM "conference_participants" WHERE "payment" = 'paid'
) n
WHERE p."id" = n."id";--> statement-breakpoint
-- Paid and waived records count as registered.
UPDATE "conference_participants" SET "registered" = true WHERE "payment" <> 'not_paid';--> statement-breakpoint
ALTER TABLE "submission_registrations" DROP COLUMN "payment";--> statement-breakpoint
ALTER TABLE "submission_registrations" DROP COLUMN "amount";--> statement-breakpoint
ALTER TABLE "submission_registrations" DROP COLUMN "method";--> statement-breakpoint
ALTER TABLE "submission_registrations" DROP COLUMN "paid_on";--> statement-breakpoint
ALTER TABLE "submission_registrations" DROP COLUMN "transaction_ref";--> statement-breakpoint
ALTER TABLE "submission_registrations" DROP COLUMN "payer_name";--> statement-breakpoint
ALTER TABLE "submission_registrations" DROP COLUMN "receipt_path";--> statement-breakpoint
ALTER TABLE "submission_registrations" DROP COLUMN "receipt_name";--> statement-breakpoint
ALTER TABLE "submission_registrations" DROP COLUMN "receipt_size";--> statement-breakpoint
ALTER TABLE "submission_registrations" DROP COLUMN "receipt_uploaded_at";--> statement-breakpoint
ALTER TABLE "conference_participants" ADD CONSTRAINT "conference_participants_currency_check" CHECK ("conference_participants"."currency" is null or "conference_participants"."currency" ~ '^[A-Z]{3}$');--> statement-breakpoint
ALTER TABLE "conference_participants" ADD CONSTRAINT "conference_participants_paper_check" CHECK (("conference_participants"."category" = 'author') = ("conference_participants"."submission_id" is not null));