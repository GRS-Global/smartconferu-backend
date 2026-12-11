-- The Initial Check gets the same four emails as the Plagiarism Check: the first email, Reminder 1, Reminder 2 (the last day) and the chair's
-- Last chance after the deadline. Until now Reminder 2 and the Last chance shared one template (screeningCorrectionLastChance); that one is now
-- Reminder 2, and the Last chance has its own (screeningCorrectionFinal), copied from the Reminder 2 row's recipients.
INSERT INTO "email_templates" ("key", "module", "role", "label", "send_type", "trigger_text", "recipients", "subject", "body")
SELECT 'screeningCorrectionFinal', "module", "role", 'Last chance after the deadline (initial check)', 'chair',
       'Chair presses Send last chance once the deadline has passed (as many times as needed)', "recipients",
       'Last chance: Next step for your paper – {{submission_id}}',
       '<p>Dear {{first_name}},</p><p>Paper ID: {{submission_id}}<br>Title: {{paper_title}}</p><p>The deadline for the updated version has passed, but we really hope to keep your paper with us, so we are giving you one more chance. These points are still open:</p>{{problem_list}}{{chair_note}}<p>If you can upload the updated version by <b>{{correction_deadline}}</b>, your paper can continue on its way: {{upload_link}}</p><p>If you have any questions, please write to us at {{contact_email}}.</p><p>Best regards,<br>The {{conference_name}} Team</p>'
FROM "email_templates" WHERE "key" = 'screeningCorrectionLastChance'
ON CONFLICT ("key") DO NOTHING;
--> statement-breakpoint
UPDATE "email_templates"
SET "label" = 'Reminder 2, the last day (initial check)',
    "trigger_text" = 'Goes out by itself on the last day to send the corrected version (the Chair can also send it by hand)',
    "updated_at" = now()
WHERE "key" = 'screeningCorrectionLastChance' AND "updated_by" IS NULL;
