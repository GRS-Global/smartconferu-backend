-- A conference's own copy of a template is made the first time a chair presses its On/Off switch or saves it. For the three plagiarism-check
-- revision emails that copy still held the OLD default text (0004), so the real emails ignored the new standard format (0037 / 0038)
-- although the Email Templates page showed the new master. Copies that are still exactly the old default move to the master's text
-- (their On/Off and "updated by" stay); a copy a chair really edited is left alone.
UPDATE "conference_email_templates" AS c
SET "subject" = m."subject", "body" = m."body", "updated_at" = now()
FROM "email_templates" AS m
WHERE c."key" = m."key"
  AND c."is_custom" = false
  AND c."key" = 'screeningRevision'
  AND c."subject" = 'Next step for your paper – {{submission_id}}'
  AND c."body" = '<p>Dear {{first_name}},</p><p>Thank you for submitting your paper to {{conference_name}}. We appreciate the effort behind it, and we''d love to see it in the programme.</p><p>Paper ID: {{submission_id}}<br>Title: {{paper_title}}</p><p>To move it forward, there are a few things to take care of:</p><p>{{revision_reasons}}</p><p>You''re very close. Once you upload the updated version by <b>{{revision_deadline}}</b> from your submission page, we''ll take it from there: {{upload_link}}</p><p>Best regards,<br>The {{conference_name}} Team</p>';
--> statement-breakpoint
UPDATE "conference_email_templates" AS c
SET "subject" = m."subject", "body" = m."body", "updated_at" = now()
FROM "email_templates" AS m
WHERE c."key" = m."key"
  AND c."is_custom" = false
  AND c."key" = 'screeningRevisionReminder'
  AND c."subject" = 'Reminder: Next step for your paper – {{submission_id}}'
  AND c."body" = '<p>Dear {{first_name}},</p><p>Paper ID: {{submission_id}}<br>Title: {{paper_title}}</p><p>Just a friendly nudge: your paper is nearly ready to move forward, and a few small things are left:</p><p>{{revision_reasons}}</p><p>We''re keen to see your updated version. The due date is <b>{{revision_deadline}}</b>, and you can upload it here: {{upload_link}}</p><p>Best regards,<br>The {{conference_name}} Team</p>';
--> statement-breakpoint
UPDATE "conference_email_templates" AS c
SET "subject" = m."subject", "body" = m."body", "updated_at" = now()
FROM "email_templates" AS m
WHERE c."key" = m."key"
  AND c."is_custom" = false
  AND c."key" = 'screeningRevisionLastChance'
  AND c."subject" = 'Final reminder: Next step for your paper – {{submission_id}}'
  AND c."body" = '<p>Dear {{first_name}},</p><p>Paper ID: {{submission_id}}<br>Title: {{paper_title}}</p><p>This is a final reminder, and we really hope to keep your paper with us. These points are still open:</p><p>{{revision_reasons}}</p><p>If you can upload the updated version by <b>{{revision_deadline}}</b>, your paper can continue on its way: {{upload_link}}</p><p>Best regards,<br>The {{conference_name}} Team</p>';
