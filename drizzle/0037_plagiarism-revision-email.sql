-- The standard Plagiarism Check "revision required" email (master template screeningRevision): one format for every
-- conference. The findings paragraphs come as {{plagiarism_findings}}: similarity only, AI only, or both together,
-- worded from the report's percentages and the conference's limits. Only the untouched default is replaced
-- (a template a Super Admin edited by hand keeps its text).
UPDATE "email_templates"
SET "subject" = '{{plagiarism_kind}} - {{conference_acronym}} | Notification for Paper Id – {{submission_id}}',
    "body" = '<p>Dear Author,</p><p>Greetings from Team {{conference_acronym}}!</p>{{plagiarism_findings}}<p>Please follow the resubmission requirements below:</p><ul><li>Revised Paper Deadline: <b>{{revision_deadline}}</b></li><li>Please include the Paper ID in the revised file name.</li><li>{{submit_line}}</li></ul><p>{{closing_request}}</p><p>{{report_note}}</p><p>{{thanks_line}}</p><p>--<br>Best Regards,<br>Team {{conference_acronym}},<br>{{conference_location}}</p>',
    "updated_at" = now()
WHERE "key" = 'screeningRevision' AND "updated_by" IS NULL;
