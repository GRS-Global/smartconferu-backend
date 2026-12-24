-- The email to someone whose review a chair added and who had no account: one was made for them.
INSERT INTO "email_templates" ("key", "module", "role", "label", "send_type", "trigger_text", "recipients", "subject", "body") VALUES
('reviewAddedNewAccount', 'reviewing', 'reviewer', 'Review added by the chair (new account)', 'auto', 'Chair adds a review for someone who has no account yet', 'Reviewer',
 'Your review of "{{paper_title}}" was added for {{conference_acronym}}',
 '<p>Dear {{first_name}},</p><p>The chair of {{conference_name}} added your review of the paper below on your behalf, so you don’t need to send it.</p><p>Paper ID: {{submission_id}}<br>Title: {{paper_title}}</p><p>An account was made for you with this email address ({{account_email}}). To use it, open the login page, choose <b>Forgot password?</b> and enter this address to set your password: {{login_link}}</p><p>You can then check the review, and correct it until the paper has a decision: {{submission_link}}</p><p>If you have any questions, please write to us at {{contact_email}}.</p><p>Best regards,<br>The {{conference_name}} Team</p>')
ON CONFLICT ("key") DO NOTHING;
