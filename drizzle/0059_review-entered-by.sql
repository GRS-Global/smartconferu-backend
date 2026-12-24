-- Which chair added a review on the reviewer's behalf ("Add review on behalf"), and the email that tells the reviewer.
ALTER TABLE "reviews" ADD COLUMN "entered_by" uuid;--> statement-breakpoint
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_entered_by_users_id_fk" FOREIGN KEY ("entered_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
INSERT INTO "email_templates" ("key", "module", "role", "label", "send_type", "trigger_text", "recipients", "subject", "body") VALUES
('reviewAddedByChair', 'reviewing', 'reviewer', 'Review added by the chair', 'auto', 'Chair adds a review on behalf of a reviewer', 'Reviewer',
 'The chair added your review of "{{paper_title}}"',
 '<p>Dear {{first_name}},</p><p>The conference chair added the review of the paper below on your behalf, so you don’t need to send it. Please open it to check that it is right; you can still correct it until the paper has a decision.</p><p>Paper ID: {{submission_id}}<br>Title: {{paper_title}}</p><p>{{submission_link}}</p><p>If you have any questions, please write to us at {{contact_email}}.</p><p>Best regards,<br>The {{conference_name}} Team</p>')
ON CONFLICT ("key") DO NOTHING;
