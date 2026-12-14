-- Four emails were written in the code, so no chair could change a word of them. They are now ordinary templates with the
-- same words (Email Templates lists them; a conference can reword the heading, subject and message like any other).
INSERT INTO "email_templates" ("key", "module", "role", "label", "send_type", "trigger_text", "recipients", "subject", "body") VALUES
('reviewExtensionRequested', 'reviewing', 'chair', 'Reviewer asks for more time', 'auto', 'A reviewer asks to move their review deadline', 'Conference Chair',
 'More time asked for {{submission_id}}',
 '<p>Dear {{first_name}},</p><p>{{reviewer_name}} asks to move the review deadline of <b>{{paper_title}}</b> ({{submission_id}}) to <b>{{new_deadline}}</b>. The deadline now is {{current_deadline}}.</p>{{reason}}<p>Approve or decline it on the paper''s review page: {{submission_link}}</p>'),
('reviewExtensionDeclined', 'reviewing', 'reviewer', 'More time not approved', 'chair', 'Chair declines a reviewer''s request for more time', 'Reviewer',
 'More time for {{submission_id}} was not approved',
 '<p>Dear {{first_name}},</p><p>The chair could not move the deadline of your review of <b>{{paper_title}}</b> ({{submission_id}}); it stays as it was.</p>{{chair_note}}<p>{{review_link}}</p>'),
('revisedByChair', 'submission', 'author', 'Revised paper added by the chair', 'auto', 'Chair uploads the revised paper for the authors', 'Author; Co-authors',
 '{{submission_id}}: the chair added your revised paper',
 '<p>Dear {{first_name}},</p><p>After the revision request, the conference chair uploaded <b>version {{version}}</b> of your paper "{{paper_title}}" ({{submission_id}}) on your behalf.</p><p>It now goes through the initial check and plagiarism check again, and then back to the reviewers. Please open the paper and make sure it is the file you meant to send:</p><p>{{submission_link}}</p>'),
('paymentReceipt', 'after', 'registration', 'Payment receipt', 'chair', 'Chair sends receipts from Registration', 'Author; Participant',
 'Your payment receipt: {{conference_acronym}} receipt {{receipt_number}}',
 '<p>Dear {{full_name}},</p><p>Thank you for your payment to {{conference_name}}. Your receipt ({{receipt_number}}) is ready: open it to view, download or print it.</p><p>{{receipt_link}}</p><p>Best regards,<br>The {{conference_acronym}} Team</p>')
ON CONFLICT ("key") DO NOTHING;
