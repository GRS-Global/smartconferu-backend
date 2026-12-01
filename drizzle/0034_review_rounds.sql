CREATE TABLE "review_round_reviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"round_id" uuid NOT NULL,
	"reviewer_id" uuid NOT NULL,
	"assignment_status" text NOT NULL,
	"assigned_at" timestamp with time zone,
	"due_at" timestamp with time zone,
	"review" jsonb
);
--> statement-breakpoint
CREATE TABLE "review_rounds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"submission_id" uuid NOT NULL,
	"round" integer NOT NULL,
	"paper_version" integer,
	"started_at" timestamp with time zone,
	"ended_at" timestamp with time zone DEFAULT now() NOT NULL,
	"outcome" "decision_outcome",
	"decision_type_id" uuid,
	"decision_note" text,
	CONSTRAINT "review_rounds_submission_round_key" UNIQUE("submission_id","round")
);
--> statement-breakpoint
ALTER TABLE "submissions" ADD COLUMN "review_round" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "submissions" ADD COLUMN "review_round_version" integer;--> statement-breakpoint
ALTER TABLE "submissions" ADD COLUMN "round_pending" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "review_round_reviews" ADD CONSTRAINT "review_round_reviews_round_id_review_rounds_id_fk" FOREIGN KEY ("round_id") REFERENCES "public"."review_rounds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_round_reviews" ADD CONSTRAINT "review_round_reviews_reviewer_id_users_id_fk" FOREIGN KEY ("reviewer_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_rounds" ADD CONSTRAINT "review_rounds_submission_id_submissions_id_fk" FOREIGN KEY ("submission_id") REFERENCES "public"."submissions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_rounds" ADD CONSTRAINT "review_rounds_decision_type_id_decision_types_id_fk" FOREIGN KEY ("decision_type_id") REFERENCES "public"."decision_types"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "review_round_reviews_round_idx" ON "review_round_reviews" USING btree ("round_id");
--> statement-breakpoint
-- Papers that already have reviewers: the version they are being reviewed on (the newest paper file of the paper).
UPDATE "submissions" s SET "review_round_version" = (
  SELECT max(f."version") FROM "submission_files" f WHERE f."submission_id" = s."id" AND f."kind" <> 'supplementary'
) WHERE EXISTS (SELECT 1 FROM "review_assignments" a WHERE a."submission_id" = s."id");--> statement-breakpoint
-- The email the reviewers get when a revised version comes back to them (a new round).
INSERT INTO "email_templates" ("key", "module", "role", "label", "send_type", "trigger_text", "recipients", "subject", "body") VALUES
('reviewRevisedPaper', 'reviewing', 'reviewer', 'Revised paper to review', 'auto', 'A revised version cleared the screening and goes back to the reviewers who reviewed the earlier one', 'Reviewer', '{{conference_acronym}}: revised paper to review – {{submission_id}}', '<p>Dear {{first_name}},</p><p>The author of "{{paper_title}}" ({{submission_id}}) has uploaded version {{paper_version}} after the chair asked for a revision. You reviewed the earlier version, so it is back in your queue for a new review.</p><p>Your review of the earlier version stays visible while you write the new one. Please send your review by <b>{{review_deadline}}</b>.</p><p>Open the paper: {{review_link}}</p><p>Best regards,<br>The {{conference_name}} Team</p>')
ON CONFLICT ("key") DO NOTHING;
