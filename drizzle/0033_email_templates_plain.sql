-- Emails carry no platform branding any more (see docs/EMAIL_BRANDING_REMOVED.md): the platform's default
-- templates lose the "The Smartconferu Team" sign-off, the name in subjects and texts, and the support address.
-- A conference's own saved text (is_custom) is left as it is; its untouched copies of the defaults follow the defaults.
CREATE FUNCTION pg_temp.plain_email_text(t text) RETURNS text AS $$
  SELECT replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(
    t,
    '<p>The Smartconferu Team</p>', ''),
    ' and contact support@smartconferu.com', ''),
    'Confirm your email address for Smartconferu', 'Confirm your email address'),
    'Welcome to Smartconferu, {{first_name}}', 'Welcome, {{first_name}}'),
    'Welcome to Smartconferu!', 'Welcome!'),
    'Welcome to Smartconferu', 'Welcome'),
    'Your Smartconferu login code', 'Your login code'),
    'Reset your Smartconferu password', 'Reset your password'),
    'Your Smartconferu password was changed', 'Your password was changed'),
    'log in to Smartconferu.', 'log in.'),
    'New to Smartconferu? Activate', 'New here? Activate'),
    ' on Smartconferu', ''),
    'The Smartconferu Team', ''),
    'support@smartconferu.com', '')
$$ LANGUAGE sql IMMUTABLE;--> statement-breakpoint
UPDATE "email_templates"
SET "label" = pg_temp.plain_email_text("label"),
    "trigger_text" = pg_temp.plain_email_text("trigger_text"),
    "subject" = pg_temp.plain_email_text("subject"),
    "body" = pg_temp.plain_email_text("body")
WHERE "label" LIKE '%Smartconferu%' OR "trigger_text" LIKE '%Smartconferu%' OR "subject" LIKE '%Smartconferu%' OR "body" LIKE '%Smartconferu%' OR "body" LIKE '%smartconferu.com%';--> statement-breakpoint
UPDATE "conference_email_templates"
SET "label" = pg_temp.plain_email_text("label"),
    "subject" = pg_temp.plain_email_text("subject"),
    "body" = pg_temp.plain_email_text("body")
WHERE "is_custom" = false
  AND ("label" LIKE '%Smartconferu%' OR "subject" LIKE '%Smartconferu%' OR "body" LIKE '%Smartconferu%' OR "body" LIKE '%smartconferu.com%');
