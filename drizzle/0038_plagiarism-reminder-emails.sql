-- The Plagiarism Check reminders and the last chance, in the same standard format as the first email (0037): the same greeting,
-- requirements and signature; the paragraphs ({{plagiarism_findings}}, {{closing_request}}, ...) are worded by the API for each step
-- (Reminder 1, Reminder 2 on the last day, and the chair's Last chance after the deadline) and for what the report found.
-- Only untouched defaults are replaced (a template a Super Admin edited by hand keeps its text).
UPDATE "email_templates"
SET "subject" = 'Reminder: {{plagiarism_kind}} - {{conference_acronym}} | Notification for Paper Id – {{submission_id}}',
    "body" = '<p>Dear Author,</p><p>Greetings from Team {{conference_acronym}}!</p>{{plagiarism_findings}}<p>Please follow the resubmission requirements below:</p><ul><li>Revised Paper Deadline: <b>{{revision_deadline}}</b></li><li>Please include the Paper ID in the revised file name.</li><li>{{submit_line}}</li></ul><p>{{closing_request}}</p><p>{{report_note}}</p><p>{{thanks_line}}</p><p>--<br>Best Regards,<br>Team {{conference_acronym}},<br>{{conference_location}}</p>',
    "updated_at" = now()
WHERE "key" = 'screeningRevisionReminder' AND "updated_by" IS NULL;
--> statement-breakpoint
UPDATE "email_templates"
SET "subject" = 'Last Day: {{plagiarism_kind}} - {{conference_acronym}} | Notification for Paper Id – {{submission_id}}',
    "body" = '<p>Dear Author,</p><p>Greetings from Team {{conference_acronym}}!</p>{{plagiarism_findings}}<p>Please follow the resubmission requirements below:</p><ul><li>Revised Paper Deadline: <b>{{revision_deadline}}</b></li><li>Please include the Paper ID in the revised file name.</li><li>{{submit_line}}</li></ul><p>{{closing_request}}</p><p>{{report_note}}</p><p>{{thanks_line}}</p><p>--<br>Best Regards,<br>Team {{conference_acronym}},<br>{{conference_location}}</p>',
    "label" = 'Reminder 2, the last day (plagiarism check)',
    "updated_at" = now()
WHERE "key" = 'screeningRevisionLastChance' AND "updated_by" IS NULL;
--> statement-breakpoint
-- The chair's own Last chance after the deadline (Send last chance): its own template.
INSERT INTO "email_templates" ("key", "module", "role", "label", "send_type", "trigger_text", "recipients", "subject", "body")
SELECT 'screeningRevisionFinal', "module", "role", 'Last chance after the deadline (plagiarism check)', 'chair',
       'Chair presses Send last chance once the deadline has passed (as many times as needed)', "recipients",
       'Last Chance: {{plagiarism_kind}} - {{conference_acronym}} | Notification for Paper Id – {{submission_id}}',
       '<p>Dear Author,</p><p>Greetings from Team {{conference_acronym}}!</p>{{plagiarism_findings}}<p>Please follow the resubmission requirements below:</p><ul><li>Revised Paper Deadline: <b>{{revision_deadline}}</b></li><li>Please include the Paper ID in the revised file name.</li><li>{{submit_line}}</li></ul><p>{{closing_request}}</p><p>{{report_note}}</p><p>{{thanks_line}}</p><p>--<br>Best Regards,<br>Team {{conference_acronym}},<br>{{conference_location}}</p>'
FROM "email_templates" WHERE "key" = 'screeningRevisionLastChance'
ON CONFLICT ("key") DO NOTHING;
