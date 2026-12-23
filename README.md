# Smartconferu API

The Smartconferu backend: **NestJS + TypeScript over PostgreSQL**.

The API owns everything: accounts and sign-in, every business rule and permission, files and
emails. The database only stores data and keeps it consistent (constraints, foreign keys,
indexes); there is no business logic in it. The web app talks to this API only.

```
Browser / web app
      │  JSON over HTTP · access token in "Authorization: Bearer" · refresh token in a cookie
      ▼
┌──────────────────────────── NestJS API ────────────────────────────┐
│ setup-app.ts  security headers, CORS, /api/v1 prefix, input validation│
│ guards        rate limit → signed in? → conference role?             │
│ modules/      controller → service → repository   (one per feature)  │
│ core/         shared building blocks (auth, database, email, errors…)│
└─────────────────────────────────────────────────────────────────────┘
      │  SQL through Drizzle ORM
      ▼
PostgreSQL  (locally: PGlite on :54329 · production: AWS RDS)
```

## Tech stack

| Concern         | Choice                                                                     |
| --------------- | -------------------------------------------------------------------------- |
| Framework       | NestJS 12 (Express), TypeScript strict, ES modules                         |
| Database        | PostgreSQL + pgvector, Drizzle ORM, drizzle-kit migrations                 |
| Validation      | class-validator DTOs (requests), Zod (environment)                         |
| Auth            | Own implementation: argon2id passwords, Ed25519 JWTs (jose), TOTP, OIDC    |
| Logs            | pino (JSON in production, one line per request with a `requestId`)         |
| API docs        | Swagger / OpenAPI at `/docs`                                               |
| Tests           | Vitest; API tests run against a real Postgres (PGlite) with all migrations |
| Lint and format | oxlint, Prettier                                                           |
| Hosting (plan)  | AWS: ECS Fargate, RDS, S3, built from the `Dockerfile`                     |

## Project structure

```
smartconferu-backend/
├─ src/
│  ├─ main.ts              starts the server
│  ├─ app.module.ts        root module: imports every module, global guards, error filter
│  ├─ setup-app.ts         helmet, cookies, CORS, /api/v1 prefix, validation, Swagger
│  ├─ migrate.ts           applies pending migrations (deploy step)
│  ├─ config/env.ts        every setting from .env, validated at startup
│  ├─ core/                shared building blocks; never depends on modules/
│  │  ├─ auth/             access tokens, passwords, crypto helpers, the sign-in guard
│  │  ├─ rbac/             permissions: AccessService, @ConfRoles, @SuperAdminOnly
│  │  ├─ database/         connection, transactions; schema/ = every table
│  │  ├─ email/            templates, the email queue and its worker, Resend / console
│  │  ├─ errors/           AppException + the filter that shapes every error response
│  │  ├─ audit/            AuditService → audit_log table
│  │  ├─ http/             client IP / user agent, rate limiter
│  │  ├─ health/           /health (process up), /health/ready (database reachable)
│  │  ├─ notifications/    in-app notifications (the bell), written with each change
│  │  ├─ realtime/         LiveEventsService: pushes new notifications to open SSE streams
│  │  ├─ storage/          FileStorage: uploaded files (local folder or S3-compatible bucket)
│  │  ├─ plan/             PlanService: which paid features a conference has (all free now)
│  │  └─ validation/       shared input validators
│  ├─ modules/             features, one folder each
│  │  ├─ auth/             register, sign-in, sessions, two-step, providers, email change
│  │  ├─ users/            /me: my profile, Terms acceptance, my conferences
│  │  ├─ conferences/      conferences, Call for Papers, team and invitations
│  │  ├─ submissions/      papers: submit, lists, paper page, edit, withdraw, screening
│  │  ├─ reviews/          assignments, review form, chair reviews, sending decisions, reminders
│  │  ├─ registrations/    participants without a paper, Excel/CSV import of payments
│  │  ├─ communications/   email templates, Email Logs, the chair's own emails
│  │  ├─ notifications/    the bell (/me/notifications) and live events (/me/events, SSE)
│  │  ├─ master-data/      societies, institutions, research areas (read by all, kept by the super admin)
│  │  ├─ ai/               Claude helpers, paper RAG (pgvector) and chat, fill from website
│  │  ├─ jobs/             background jobs: review reminders, cleanup, AI backlog
│  │  └─ admin/            super-admin console: stats, users, activity, review health
│  └─ types/express.d.ts   adds request.user
├─ drizzle/                SQL migrations generated from the schema (0000, 0001, …)
├─ test/                   API (e2e) tests + helpers (test app, fake Google/Microsoft/ORCID)
├─ scripts/                db:serve (local Postgres), secrets:generate
├─ .env.example            every setting, documented (copy to .env)
└─ Dockerfile              production image
```

### Inside a module

Every feature has the same four kinds of file (example: `modules/users/`):

| File              | Job                                                           | Never                       |
| ----------------- | ------------------------------------------------------------- | --------------------------- |
| `*.controller.ts` | URLs (`@Get`, `@Post`…), reads body/params/user, Swagger docs | business rules, SQL         |
| `*.service.ts`    | Business rules, permission checks, transactions, emails       | HTTP details (req, cookies) |
| `*.repository.ts` | Database queries (Drizzle)                                    | decisions                   |
| `dto/*.ts`        | Request shapes with validation; response shapes               | logic                       |
| `*.module.ts`     | Registers the pieces with NestJS                              |                             |

Classes receive what they need through their constructor (dependency injection); nothing is
created with `new`.

### The life of a request

`PATCH /api/v1/me`:

1. **setup-app.ts:** security headers, CORS check, cookies parsed.
2. **Global guards** (`app.module.ts`), in order:
   1. `AppThrottlerGuard`: too many requests → 429.
   2. `JwtAuthGuard`: checks the `Authorization: Bearer` token and sets `request.user`
      (`{ id, sessionId, mfa }`). Skipped for routes marked `@Public()`.
   3. `ConferenceRoleGuard`: only for routes with `@ConfRoles(...)`.
3. **ValidationPipe:** the body becomes a DTO; invalid or unknown fields → 400 with a list per field.
4. **Controller → service → repository**, then the JSON response.
5. Anything thrown is turned into the standard error shape by `AllExceptionsFilter`.

## Conventions

- **Every route is private** unless marked `@Public()`. `@CurrentUser()` gives the signed-in user.
- **Permissions** are decided in one place, `core/rbac` (see [Permissions](#permissions)). Use
  `@ConfRoles('chair', …)` on routes with `:conferenceId`, or load a snapshot with `AccessService`
  and check a rule from `access-rules.ts` in the service. Super-admin powers (`@SuperAdminOnly()`)
  need a session that passed two-step verification.
- **Errors:** throw `AppException` with a stable `code` (listed in `core/errors/app.exception.ts`).
  Every error response is `{ statusCode, code, message, details?, requestId }`. Unexpected errors
  become a generic 500 (logged with the `requestId`, details never sent to the client); an
  unreachable database is a 503 `NOT_READY`.
- **Several writes that belong together** run in `database.transaction(async (tx) => …)`; pass
  `tx` to repository methods.
- **Sensitive actions** (sign-ins, password and email changes, two-step on/off…) are recorded with
  `AuditService.record(...)`.
- **Settings** are read with `ConfigService` and declared in `config/env.ts`. A new setting goes
  in both `env.ts` and `.env.example`.

## Permissions

Every rule of who may do what lives in `core/rbac/access-rules.ts`, one plain function per rule
(`canEditCfp`, `canViewSubmission`, `canWithdraw`, `canWriteReview`…). They replace the old
Supabase RLS policies and the checks inside its SQL functions; each says which one it replaces, and
`access-rules.spec.ts` tests every case.

1. In a service, load a snapshot of the user's standing:
   - `access.requireConference(user, conferenceId, tx)` → `ConferenceAccess` (roles, team, author,
     creator, super admin), or
   - `access.requireSubmission(user, submissionId, tx)` → `SubmissionAccess` (the conference
     snapshot plus submitter, linked author, claimed, the user's review assignment, outcome).

   Both answer **404** when the user may not see the thing at all, so ids don't leak.

2. Check the rule and throw `AppException.forbidden('…')` with a message saying who may.

- A **chair** is a chair or track chair. A **super admin** in a two-step-verified session counts as a
  chair everywhere.
- Rows that are simply the user's own (profile, notifications, own AI usage) are filtered in the
  query (`where user_id = me`), not by a rule.
- Submitting needs a **published** CFP, for everyone (the old 0021 migration dropped that check
  by mistake). A chair may submit on an author's behalf after the deadline, never to a draft or
  closed CFP.

## Accounts and sign-in (modules/auth)

| File                         | Responsibility                                                                                |
| ---------------------------- | --------------------------------------------------------------------------------------------- |
| `auth.controller.ts`         | register, confirm email, sign in (password / code), second step, refresh, sign out, passwords |
| `account.controller.ts`      | signed-in account: change email, devices, two-step on/off, recovery codes, merge accounts     |
| `oauth/`                     | Google, Microsoft, ORCID (OpenID Connect + PKCE)                                              |
| `auth.service.ts`            | core sign-in; every method ends in `completeSignIn()`                                         |
| `sessions.service.ts`        | refresh tokens: rotation, reuse detection, revoking                                           |
| `mfa.service.ts`             | authenticator-app codes, recovery codes, lockout                                              |
| `one-time-tokens.service.ts` | emailed links and 6-digit codes (hashed, single use, expiring)                                |
| `auth-cookies.ts`            | the httpOnly cookies and the allowed-origin check                                             |

How it works:

- **Passwords:** argon2id, minimum 8 characters. Old bcrypt hashes (from Supabase) are upgraded
  at the next sign-in. Repeated wrong passwords lock the account for a while.
- **Tokens:** sign-in returns a 15-minute **access token** (Ed25519 JWT with `sub` = user,
  `sid` = session, `mfa` when the second step was passed; public keys at
  `/.well-known/jwks.json`) and sets a 30-day **refresh token** as an httpOnly cookie scoped to
  `/api/v1/auth`. `POST /auth/refresh` swaps it for a new pair; replaying an old refresh token
  revokes the whole session (theft detection).
- **Session** = one signed-in device (`sessions` table). Users can list and sign out devices.
- **Emailed secrets** (confirm email, reset password, sign-in code, change email) are stored only
  as hashes and work once.
- **Two-step verification:** authenticator app (TOTP) + 10 recovery codes. When on, sign-in
  answers `{ mfaRequired: true }` and sets a 5-minute `sc_mfa` cookie; `POST /auth/mfa/verify`
  with the code finishes it. A code can't be reused; 5 wrong codes lock it for 15 minutes.
- **Super admins (admin console):** admin features need a two-step-verified session. Without an
  authenticator app, a super admin's **password** sign-in answers
  `{ mfaRequired: true, factor: "email" }` and emails a 6-digit code (10 minutes, newest only;
  `POST /auth/mfa/email-code` sends a new one); `POST /auth/mfa/verify` with it opens a verified
  session. With an authenticator app, `factor` is `totp` as for everyone. Signing in by code,
  link or Google/Microsoft/ORCID gives an ordinary session: fine for the app, 403
  `AUTH_MFA_REQUIRED` on `/admin/…`. In development, `DEV_SHOW_EMAIL_CODES=true` also puts the
  code in the response (`devCode`, on sign-in and on `mfa/email-code`) so the console fills it in;
  the API refuses to start with it in production.
- **Keep me signed in:** `POST /auth/sign-in` takes `remember` (default `true`). With `false`
  the refresh cookie has no expiry (it ends when the browser closes) and the session ends after
  12 hours without use; this carries through the code step and every refresh
  (`sessions.persistent`).
- **Trust this device (admin console):** `POST /auth/mfa/verify` with `trustDevice: true` after
  the _emailed_ admin code sets an httpOnly `sc_trusted` cookie for 14 days (only its hash is kept,
  in `trusted_devices`, tied to that admin). A password sign-in from that browser then skips the
  emailed code and is a verified session (audit: `secondFactor: "trusted_device"`). It never
  replaces the password, vouches only for the admin who trusted it, and does not apply to
  authenticator-app users. `POST /auth/trusted-device/forget` ends it; signing out everywhere and
  changing or resetting the password end every trust of the account.
- **Google, Microsoft, ORCID:** the app links to `/auth/oauth/<provider>/start?terms=<version>`;
  the API redirects back to `<APP_URL>/auth/callback?status=signed_in|mfa_required|linked` (or
  `error=…`) with the refresh cookie set. A provider account joins an existing account only when
  the provider verified the email. ORCID accounts start without an email; the user adds one
  (`/auth/email/change`) or connects to the account that owns it (`/auth/account/merge`).
- **Terms of Service:** register requires `termsVersion`; the API stores the version and time on
  the account (`users.terms_accepted_at`). `POST /me/terms` records a later acceptance.
- **Time zone:** `PUT /me/time-zone {timeZone: "Asia/Kolkata"}` (204; 422 for an unknown IANA
  name) saves the zone of the device the user is on; the app sends it when a session starts.
  Emails timed to someone's morning use it first (see screening reminders).

## Conferences, CFP and team (modules/conferences)

| Who             | Can                                                                                           |
| --------------- | --------------------------------------------------------------------------------------------- |
| Anyone          | `GET /public/cfps` (Smart CFP directory), `GET /public/conferences/{slug}` (submission link)  |
| Signed in       | `POST /conferences` (request one; becomes its chair), `GET /conferences` (mine + my requests) |
| Chairs          | edit details and settings, archive / restore, ask for deletion, invite and remove the team    |
| Chairs, CFP mgr | edit, publish and close the CFP                                                               |
| Invited person  | `GET /invitations`, accept or decline                                                         |
| Super admin     | approve or decline requests, decide deletion requests, undelete (`/admin/…`)                  |

- **Lifecycle:** `pending_approval` → (super admin) `active` or `rejected`; `active` ⇄ `archived`;
  `archived` → deletion request → (super admin) `deleted` → (super admin) back to `archived`.
- **CFP:** `draft` → `published` (only once the conference is active; submissions open) →
  `closed`. Outside the team a CFP is only ever seen as published or closed.
- **Who sees a conference:** its creator, its team (not removed), verified super admins, and
  authors once it is live or archived. Anyone else gets 404, not 403, so ids don't leak.
- **Team:** inviting links the account with that email now, or when it signs up. Accepting turns
  papers queued for the invitation into review requests; declining hands back papers already
  given. Removing a reviewer withdraws their open assignments and keeps submitted reviews. The
  last chair can't be removed.
- These rules are the old Supabase RLS policies and SQL functions, now in `core/rbac/access-rules.ts`
  and the module's services.

## Submissions and screening (modules/submissions)

| Who               | Can                                                                                           |
| ----------------- | --------------------------------------------------------------------------------------------- |
| Signed in         | `POST /conferences/{id}/submissions` (CFP published, before the deadline), `GET /submissions` |
| Authors           | the paper page, edit title/abstract/keywords until a decision, withdraw                       |
| Submitter         | replace the author list (`PUT /submissions/{id}/authors`) until a decision                    |
| Chairs            | every paper, submit on an author's behalf (after the deadline too), screening, decisions      |
| Assigned reviewer | the paper page (no authors under double-blind review)                                         |

- **Paper ids:** numbered per conference (`ICX-1`, `ICX-2` …) from `conferences.next_paper_no`.
- **Authors:** each email once, at least one corresponding (chosen by the person submitting;
  nothing is ticked for them), and every corresponding author has an email. Other emails may
  come later ("Will add later", `email: null`): an author submitting gives their own and at least
  one co-author's (just their own on a one-author paper); a chair submitting on behalf needs only
  the corresponding authors'. An author without an email gets no emails; when the email is added
  (`PUT …/authors`, matched to the row by name) they are linked and told like a new co-author.
  An author whose email has an account
  is linked at once, anyone else when they sign up; a linked author has "claimed" the paper. A
  chair who submitted for an author can edit the paper only until an author claims it.
- **Own conference:** the people running a conference (its creator, chairs and track chairs) can't
  submit a paper of their own to it: `403 OWN_CONFERENCE`. They add papers for authors with
  Submit on behalf (`onBehalf: true`). A super admin isn't on the team, so this doesn't apply to them.
- **Titles:** one paper per title in a conference (withdrawn papers aside; case, spaces and
  punctuation ignored), on submit and on a title change: `409 DUPLICATE_TITLE`, `details` naming
  `title`. `GET …/submissions/duplicate-check` is the same check for the form's live warning.
- **Whose paper:** a paper is mine as an author when I'm listed among its authors or submitted it
  myself. A chair who submitted it on behalf is not an author (`core/rbac/authorship.ts`): it is
  not in their `GET /submissions`, their author role, dashboard or author activity log, and
  `mySubmission` / `myPaper` are false for them. `myPaper` is what My Submissions lists.
- **Views:** `GET /submissions/{id}` answers with `view` = `chair`, `author` or `reviewer`. Authors
  see only what they were told: a recorded but unsent decision reads as `no_decision`. `can`
  says what the signed-in user may do now (edit, withdraw, decide…).
- **Files:** `POST /submissions/{id}/files` (multipart `file`, optional `supplementary=true`)
  stores the next paper version (v1, v2 …; PDF or Word, checked by content, up to
  `MAX_UPLOAD_MB`). The first one moves the paper from `upload_pending` to `no_decision`; later
  ones tell the chairs there is a new version to check. `GET /submissions/{id}/files/{fileId}`
  downloads it. Files go through `FileStorage` (`core/storage`): a local folder
  (`FILE_STORAGE_DRIVER=local`, the default) or a private bucket of any S3-compatible store
  (`s3`: Cloudflare R2 now, DigitalOcean Spaces or MinIO work the same). Downloads always go
  through the API, so the bucket is never public (keep the R2 bucket's public access and r2.dev link
  off). Who may read what:
  - **Sign-in and permission on every request:** paper files, plagiarism reports, payment receipts,
    participation photos, the reviewers' instructions PDF (`GET /files?path=`).
  - **No sign-in, by an unguessable name:** profile photos and conference logos (`GET /files/public?path=`)
    and certificate pictures (`/certificates/asset-image/{id}`), shown on public pages.
  - **Signed links that expire within the hour** (`core/storage/signed-links.ts`): the signatures on
    certificates and receipts. The API hands out `imageUrl` / `signatureImages` with the data a page
    draws them with (signature lists, `GET /conferences/{id}/certificates`, `GET /me/certificates`,
    receipt data); the picture routes answer 404 to a bare id, an altered link or an expired one.
    The key is derived from `TOKEN_HASH_SECRET`.

  The API checks the bucket at start and refuses to
  start when it can't use it. Paths are built in one place (`core/storage/storage-paths.ts`):

  ```
  users/<user>/photo-<id>.<ext>                 profile photo; the old one is deleted on change
  conferences/<conference>/                     one folder = one conference's backup
    branding/logo-<id>.<ext>
    documents/review-instructions-<id>.pdf
    papers/<submission>/
      versions/v<n>-[camera-ready-]<tag>-<name>  every version is kept
      plagiarism/report-<id>.pdf                 POST /files?purpose=screening_report&submissionId=
      supporting/<tag>-<name>                    supplementary files
  ```

  Files are deleted only when a chair deletes the paper for good, when a user deletes their account
  (their `users/<user>/` folder; papers stay with the conference) or when a logo or photo is
  replaced. Certificates and flyers are drawn from their design and the issued record when
  downloaded, so only their design images will be stored (`conferences/<conference>/certificates/`,
  `…/flyers/`, with that module).

- **Screening:** `GET/PUT /conferences/{id}/screening-settings` (steps, criteria, AI mode).
  `PUT /submissions/{id}/screening/{version}` saves the chair's record of that version (checked:
  the version must exist, allowed decisions, page counts, percentages, dates, file paths, and the
  plagiarism step only after a passed initial check); a decision the chair sets is marked
  `chairSet`. `POST …/notify` emails the authors the correction, revision or rejection.
  `POST /submissions/{id}/decision` records a decision or a stage (e.g. "Plagiarism clear").
- **Automatic screening reminders** (jobs runner, `screening/screening-reminders.service.ts`):
  the "reminder" and "last chance" emails, the set number of days before the deadline the
  chair gave. Each author gets them at **8:00 in their own time zone** (the first hourly run
  after it), counting days on their own calendar. The zone, best first
  (`ScreeningNoticeService.recipientZones`, `core/time/time-zones.ts`): the zone of the
  device they last used the app on (`users.time_zone`, sent by the app with
  `PUT /me/time-zone` when a session starts: where they really are), their profile country
  (refined by their affiliation's city when it is the same country), their affiliation's
  city and country on the paper (a city, state or province picks the zone in countries that
  span several), else the conference's time zone. No author gets a reminder for a paper twice
  within 20 hours (counting emails only logged in test mode); the bell rings once per reminder.
- **Submitted on the authors' behalf:** the chair who submitted is not one of the authors. The
  paper's author emails and bells go to the corresponding authors (and accounts listed as
  authors), never to that chair.
- **Not yet:** sending decisions to authors (the decisions module).

### AI mode (automatic initial check)

The initial check doesn't read papers on the server. The app checks each PDF in the browser when it is picked
(`src/chair-plagiarism/autoCheck.js`: the rules read pages, editable text, English and layout;
Claude settles what the rules aren't sure of) and sends the result with the upload: the
multipart field `autoCheck` (JSON), or `PUT /submissions/{id}/files/{fileId}/auto-check` when the
check finishes later.

1. **Kept:** the result is checked (`screening/auto-check.ts`: known fields only, valid values;
   a `decision` sent by the client is ignored) and stored on the version
   (`submission_files.auto_check`). Under double-blind review "author names missing" is dropped.
2. **Decided, with AI mode on** (`autoInitialCheck` in the screening settings; a paid feature
   later, free for every conference now: `PlanService`), by `AutoInitialCheckService` in the same
   transaction: a certain result that meets every requirement → Passed; one that fails → Revision
   with the reasons and the correction deadline, emailed to the authors (or left for the chair,
   per `autoInitialFail`). The stored result's `decision` says what was done.
3. **Left for the chair:** AI mode off (the chair checks every paper by hand), an unsure result,
   a failed check (a Word file, an unreadable PDF), or no result at all.

A decision already made is never touched, only the newest version is decided, and turning AI mode
on decides the papers already waiting. The result comes from the browser, so the chair stays in
charge: every automatic decision is tagged `autoSet` and can be changed.

## Emails (core/email)

Two ways to send:

- `EmailService.send` sends at once: account emails the user waits for (codes, links).
- `EmailQueueService.enqueue(tx, event, emails)` takes one email or many and queues them in the
  transaction of the change they report, so an email exists exactly when the change does. Each
  email is either a template (`{ template: 'submissionReceived', values, to, conference }`) or a
  written message (`{ key, label, subject, body, to }`).

How it works:

- **Templates:** the conference's own copy (Conference Settings › Email Templates; turned off =
  not sent) wins over the platform default (`email_templates`, seeded from the app's email catalog
  in migration 0004). Account emails always use the platform default.
- **Queue:** `email_log` is both the queue and the Email Logs chairs read: `queued` → `sending` →
  `sent`, or back to `queued` for a retry (after 1, 5, 30, 120 minutes) until `EMAIL_MAX_ATTEMPTS`,
  then `failed` with the reason.
- **Worker:** `EmailWorker` sends the queue from the API process every `EMAIL_QUEUE_INTERVAL_MS`,
  in batches (Resend's batch API, 100 per request). Several API instances can run it together
  (`for update skip locked`). Tests turn it off and call `t.sendQueuedEmails()`.
- **Recipients:** `EmailRecipientsService` gives the chairs, the super admins, app links, and the
  one-time "Welcome to Smartconferu" for people added who have no account yet.

## Peer review and decisions (modules/reviews)

- **Assigning** (`POST /submissions/{id}/assignments`, chairs): committee members by member id.
  Active reviewers get the paper now ("Papers assigned to you" + bell); invited ones get a waiting
  row that becomes an assignment when they accept the committee invitation. Authors of the paper
  can't be given it. Someone who declined or was taken off gets it again.
- **Reviewers** answer each paper (`POST /assignments/{id}/respond`) and save their form
  (`PUT /assignments/{id}/review`, `submit: false` = draft). The first send marks the assignment
  done and emails thanks, "New review" and, once all are in, "Ready for decision". A sent review can
  be corrected until the paper has a decision; a draft save never takes it back.
- **Chairs** see every assignment (`GET /submissions/{id}/reviews`), correct a sent review
  (`PUT /reviews/{id}`, the reviewer is told), write their own (`PUT …/chair-review`), share a
  review with the authors (`PATCH /reviews/{id}/shared`) and take a paper back
  (`DELETE /assignments/{id}`: a sent review stays on record but no longer counts).
- **Decisions:** recorded with `POST /submissions/{id}/decision` (authors see nothing yet), sent
  with `POST …/decision/notify`: the authors' email and bell (shared reviews, anonymised), the final
  decision to the reviewers, "Decision changed" when it differs from what was sent before.
  `PUT /conferences/{id}/decision-types` replaces the list; a type a paper uses can't be removed.
- **Reminders:** the jobs runner sends "N days left" and "Last day" per the conference's review
  timeline (`settings.reviewTimeline`), once per reviewer per day (`reminders/`).

### Registration and payments (modules/submissions, modules/registrations)

**Conference settings** (`PATCH /conferences/{id}`, chairs): `registrationUrl` (where authors of
accepted papers register and pay), `participantRegistrationUrl` (for participants without a paper;
shown for reference only), `registrationDeadline` and `currency` (ISO 4217, e.g. `INR`; sent in any
case). An amount recorded without its own currency is in the conference's, so the currency can't
change once such an amount exists (422). **Acceptances can't be sent without `registrationUrl`**
(422); the acceptance email fills in `{{registration_link}}` and `{{registration_deadline}}`.

**Paper attendance**: a chair records it by hand, per accepted paper (decision `accept` or
`registered`): `PUT /submissions/{id}/registration` with `attendance` (`physical` | `virtual` |
`null` = not known yet), `presenterEmail` (one of the paper's authors, or `null`) and a private
`note`. Kept in `submission_registrations`, one row per paper; the presenter is kept by email, so
editing the author list never loses it. The paper (and the chair's list) carries `registration`:
chairs see it while the paper is accepted; authors once told it is accepted, without the note. A
paper no longer accepted keeps its row, hidden. No email is sent. **Payments are not on the paper:**
every author pays on their own (below).

**Registrations and payments** (`modules/registrations`, chairs only, `canManageParticipants`):
`conference_participants`, one record per person with their own payment. `category` is:

- `author`: an author (main or co-author) of an accepted paper, linked by `submissionId`; a paper
  with five authors has five records, all under the same paper id. `authorId` is the author line
  (matched by email; null when not on the list, `onAuthorList: false` flags it).
- `standard` / `student`: a participant without a paper.

Each record has name, email, affiliation, country, attendance, `registered` (yes/no, as the chair
records it), `registeredOn` (the day they registered: today when Registered is first turned on, the
chair can change it, null while not registered; not in the future), the payment (`payment` `not_paid` | `paid` | `waived`, `amount` (the fee before tax), `taxes`
(Paid only: up to 10, each `{ name, rate }` in percent, any name such as GST or VAT, each once, rate
above 0 and up to 100; added on top of the fee; the response gives each with its `amount` and the
`total` received), `currency` (null: the
conference's), `method` (the form offers `online` | `offline`; `bank_transfer` | `card` | `cash` |
`other` come from older records and imports), `paidOn`, `transactionRef`, `payerName`), the
`signatureId` printed on its receipt (the conference's signature library; null: its default) and a
private note.

- `GET|POST /conferences/{id}/participants`, `PUT|DELETE …/participants/{participantId}`.
- **Payment rules** (`submissions/payment.ts`, shared with the import): Paid needs an amount (> 0,
  2 decimals) and a currency (its own or the conference's); the details are allowed only when Paid;
  the payment date can't be in the future (one day of slack) or before 2000.
- One email per conference (case-insensitive), or one per paper for authors (409 otherwise).
- **Receipt number:** the first time a fee is recorded as Paid (by hand or by an import) it gets the
  conference's next number (1, 2, 3…, `receiptNo`) from its counter `conferences.next_receipt_no`; the
  row lock on the conference keeps two at once from clashing. It never changes, even if the fee stops
  being Paid and is paid again. The counter only goes up, so a number is never given out twice: a
  deleted record (by hand, or with its paper or conference) leaves a gap. Migration 0051 started each
  counter after the highest number in use or recorded in the conference's Activity Logs.
- An amount or tax rate in exponent form (`1e-7`) is checked as a number: 400 "at most 2 decimals"
  (3 for a tax rate), never a 500.
- The paper page shows its authors' records (`participants`, with `receiptNo`, `receiptSentAt` and
  the `participation` form in short): chairs see all while the paper is accepted; an author only
  their own, once told it is accepted.
- **Attached files** (proof of payment; PDF, JPG, PNG or WebP, 10 MB): `POST|DELETE|GET
…/participants/{participantId}/receipt` (the fee must be Paid; a fee that stops being Paid loses
  it); the author downloads theirs with `GET /submissions/{id}/participants/{participantId}/receipt`.

**Registration settings** (`GET|PUT /conferences/{id}/registration-settings`, chairs;
`registration_settings`, defaults until the first save): `organiserName` and `organiserLogoId` (a
picture of the conference's certificate picture library; both null: no organiser block),
`participationFormOpen`, `taxRegistrationNo` (GSTIN, VAT no.…; printed only on receipts that include tax;
left out of a save: kept) and `activeDesignId` (read only: the receipt design in use).

**Receipt designs** (`receipt_designs`, chairs): made in the web app's design studio (the one certificates
use); `design` is the studio's JSON document (paper and orientation, A5 landscape by default; elements whose
text uses receipt fields such as `{{receiptNo}}` and `{{amountInWords}}`; picture slots `slot:signature`,
`slot:organiserLogo`, `slot:conferenceLogo` filled per receipt), `templateKey` the built-in template it started
from (10 in the web app: classic, modern, minimal, corporate, elegant, bold-band, ticket-stub,
registration-summary, academic, soft; no products or quantities).

- `GET|POST /conferences/{id}/receipt-designs`, `PATCH|DELETE …/receipt-designs/{designId}`,
  `POST …/receipt-designs/{designId}/use`. The first design of a conference is the one in use; the web app
  makes the conference's Default (Classic) design on the first visit. The design in use can't be deleted (422).
  A document is at most 2 MB and must have an `elements` list (checked after the chair check: someone who isn't a chair gets 404, or 403 if they are in the
  conference, whatever they send; a design id of another conference is 404).
- Every receipt (preview, PDF, emailed link) is drawn with the design in use: the receipt data carries it as
  `design` (null while none was made: the web app draws Classic).
- Activity Logs: a design added, renamed, deleted or put in use (the studio's autosaves are not logged).

**Receipts** are drawn by the web app with the design in use from
`GET …/participants/{participantId}/receipt-data` (chairs) or
`GET /submissions/{id}/participants/{participantId}/receipt-data` (chairs, and that author): number
(`receiptNo`, and `receiptNumber` as printed: at least 4 digits, `0001`), date (the payment date),
`amount` (what was received: the fee plus its taxes), `fee`, `taxes` (each with its amount; empty: no
tax, and the receipt shows no tax section), `taxTotal`, `taxRegistrationNo` (only with taxes), currency, `amountInWords` (of the amount received) ("Two Hundred And Sixty"; "Fifty Cents" under one unit; lakh and crore
for INR), method label, reference, the name printed (the participation form's receipt name, else the
payer, else the person), paper id and title, the conference (title, acronym, dates, venue, logo
path), the organiser, the signature, the registration category and attendance, and the design in use. Only a
Paid fee with a number has one (404 otherwise).

- **Send** (`POST /conferences/{id}/receipts/send` `{ participantIds }`, at most 500): one email per
  receipt ("Your payment receipt: APME 2026 receipt 0012") with a link to `<APP_URL>/receipt/<token>`;
  the random `receiptToken` is made on the first send and kept. The web app reads it with the public
  `GET /receipts/{token}`. Fees that aren't Paid are listed in `notSent` with the reason.

**Participation form** (`participation_forms`, one per author record): once the chair opened it, an
author whose own fee is Paid or Waived fills it in on their paper page.

- `GET /submissions/{id}/participation`: `open`, `canFill` and the `reason` when they can't, the
  paper id and title, the conference year and dates, a `prefill` from the author line and the `form`
  as sent.
- `PUT /submissions/{id}/participation` (multipart): `mode` (`physical` | `virtual` = Digital),
  `conferenceDate` (within the conference's dates), `fullName`, `email`, `organization`,
  `designation`, `country`, `contactNumber`, `receiptName`, `travellingFrom` (Physical only) and
  `photo` (JPG, PNG or WebP, 25 MB; needed the first time). It can be changed later. It sets the
  record's attendance; `receiptName` is printed on the receipt.
- `GET /submissions/{id}/participation/photo` (the author); chairs read every form with
  `GET …/participants/{participantId}/participation` and `…/participation/photo`.

**Excel / CSV import** (`POST /conferences/{id}/registrations/import`, chairs): the browser reads
the sheet and sends `{ kind, rows, apply }`. `rows` holds cell text keyed by column (at most 2,000;
request bodies may be up to 3 MB).

- Columns: `category`, `paperId` (authors: `ICX-12`, `12` or `#12`), `name`, `email`,
  `affiliation`, `country`, `attendance`, `registered` (Yes / No), `registeredOn`, `payment`, `amount` (the fee before tax), `currency`,
  `taxes` (`GST 18%; VAT 5%`; empty or "No tax": none; a sheet without the column keeps the taxes
  recorded), `method`, `paidOn`, `transactionRef`, `payerName`, `note`. Matched by email, and by paper for
  authors. `kind: "papers"` is the same with Author as the category when the sheet has none; an
  author's name comes from the author list when the sheet has none.
- Everyday words are accepted ("Not paid", "UPI", "Offline", "Digital", "Co-author"…), dates as
  YYYY-MM-DD or DD/MM/YYYY, amounts with a currency sign or thousands separators. An amount that
  could be read two ways ("1,50", "1.250,00") is an error, never guessed. A column left out keeps
  its value; `registered` left out is Yes for a paid or waived fee.
- `apply: false` is the preview: every row comes back as `new`, `update` (with each change
  `from` → `to`), `unchanged` or `error` (with reasons), plus warnings. `apply: true` saves all rows in
  one transaction, or none while any row has an error (`applied: false`). A fee that becomes Paid
  gets its receipt number.

**Activity Logs**: attendance, record changes (with amount and method), attached files, imports,
receipts sent, registration settings and participation forms (module "Registration" or
"Participants"; changes from an import say so).

**Migration 0042** added `registered_on` (filled in for people already registered: their payment date, else the day the record was made), `taxes` (none for existing payments) and the settings' `tax_registration_no`.

**Migration 0033** moved each paper-level payment to one of its authors (the presenter, else the
corresponding author, else the first with an email), turned co-author participants into author
records, numbered every paid fee in payment order and dropped the payment columns from
`submission_registrations`.

## Notifications and live events (core/notifications, core/realtime, modules/notifications)

- `NotificationsService.notify(tx, userIds, …)` saves bell notifications in the change's
  transaction. Once it commits (`DatabaseService.afterCommit`), `LiveEventsService` pushes them.
- `GET /me/notifications` (paged) and `POST /me/notifications/read` read the bell.
- **Live events (Server-Sent Events):** the app gets a one-minute ticket
  (`POST /me/events/ticket`, with its access token) and opens
  `new EventSource(API + '/me/events?ticket=' + ticket)`. Events: `ready` ({ unread }), then
  `notification` ({ notification, unread }) with an id. After a drop, or `expired` (streams end
  after an hour, or when a sixth tab opens for the same user), get a new ticket and reopen with
  `&lastEventId=<last id>`: missed notifications come first. A heartbeat comment every 25 s keeps
  proxies from closing the stream.
- **Several API instances:** with `REALTIME_FANOUT` (default on) the ids also go out on Postgres
  `NOTIFY sc_live_events`, and every instance pushes to its own streams, so no sticky sessions or
  Redis are needed. PGlite doesn't relay NOTIFY over its socket, so tests turn it off and the
  fan-out is unit tested.
- Paging uses `keyset()` (core/http/pagination.ts): times are compared to the millisecond, so
  rows saved in one transaction are never skipped at a page edge.

### System update notice and "System is updating" (modules/system-notice)

- **During a deploy (automatic):** when the server stops (every deploy, also a manual redeploy
  or restart), every open stream gets `expired` with `reason: "shutdown"` before it closes. The
  web app then asks `GET /health`; only if the server still doesn't answer a few seconds later
  does it show its "System is updating" screen (a quick restart shows nothing), and it keeps
  asking every few seconds until the new server answers. Nothing to configure: it needs only the
  graceful shutdown that `enableShutdownHooks()` already gives (the container's `exec node`
  gets the SIGTERM).
- **During a deploy (switched on by an admin):** `PUT /admin/system-notice/updating-screen`
  `{ minutes: 15 | 30 | 60 }` shows the "System is updating" screen on every screen until
  `DELETE /admin/system-notice/updating-screen` (then every screen offers "We're back" and a
  refresh), or until the time runs out. It covers the whole build, of the backend or the website.
  Switching it on again while it is on keeps `since` (the same update) and sets a new `until`.
  Stored on the same row (`updating_since`, `updating_until`, migration 0049); audited as
  `system_notice.updating_on` / `.updating_off`.
- **Before an update (manual):** a Super Admin writes a message in the console. `PUT
/admin/system-notice` `{ message (≤300), tone: info | warning | urgent, hideAt? }` shows it, `DELETE`
  turns it off, `GET` gives the last message (shown or not). It is one row in `system_notice`
  (migration 0048). Each change is audited (`system_notice.shown` / `.hidden`) and, once
  committed, `LiveEventsService.broadcast()` sends `system-notice` ({ notice, updating }) to every open
  stream, on every instance (`NOTIFY` with `all`).
- `GET /system-notice` (public, so sign-in pages show it too) gives `{ notice, updating }`:
  `notice` is null when it is off or its `hideAt` has passed, `updating` (`{ since, until }`) is
  null unless the updating screen is on. The live `system-notice` event carries the same. A new `updatedAt` is a new
  message: the app shows it again to people who hid the last one.

## Super Admin console (modules/admin, modules/master-data)

Every `/admin/…` route needs a super admin in a two-step-verified session (`@SuperAdminOnly()`).

| Area                  | Endpoints                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Dashboard             | `GET /admin/dashboard?days=` (default 30: users, papers, reviews with on-time share, emails, fees by currency with taxes, AI use; each trend against the period before), `GET /admin/stats`, `GET /admin/stats/activity?year=` (monthly chart), `GET /admin/activity` (`?action=`, `?actorId=`, `?entityId=`, `?from=`, `?to=`, `?q=`, `?before=`)                                                                                                                                                                                                                                                                                |
| Conferences, requests | `GET /admin/conferences` (+ `papers`, `licenseExpiry`, `onTrial`, `suspended`, and `figures`: accepted, withdrawn, reviews done / total / overdue, registrations, fees by currency with taxes, chairs), `POST /admin/conferences/:id/decision`, `…/ask-info`, `…/license` ⚑, `…/suspend` ⚑, `…/reactivate` ⚑, `…/undelete`, `…/papers`                                                                                                                                                                                                                                                                                            |
| Deletion requests     | `GET /admin/deletion-requests`, `POST /admin/deletion-requests/:id/decision`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Queue work            | `GET /admin/queues/:queue` (claims + notes), `PUT/DELETE …/:itemId/claim`, `POST …/:itemId/notes`; queues `requests`, `deletions`, `licenses`, `cfps`                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Users                 | `GET /admin/users` (`?role=` chair, reviewer, author or super_admin; `?state=` active, unverified or suspended; `?joinedDays=`; each row has `work`: chairs, papers, accepted, reviews, overdue), `GET /admin/users/summary` (the counts above the list), `GET /admin/users/:id` (conferences, recent activity), `POST …/suspend`, `POST …/reactivate`, `GET …/sessions`, `DELETE …/sessions/:sessionId`, `POST …/reset-mfa` ⚑, `POST …/merge` ⚑, `POST …/view-as` ⚑                                                                                                                                                              |
| Admins                | `GET /admin/admins` (admins and open invitations; `canManage` for a main admin), main admin only: `POST /admin/admins` (an existing user by email, or a new person with a name; emails a 7-day link), `POST /admin/admins/invites/:id/resend`, `DELETE /admin/admins/invites/:id`, `DELETE /admin/admins/:userId` (not yourself, not a main admin; ends their sessions). Public: `GET /admin-invite?token=`, `POST /admin-invite/accept` (a new person chooses a password, which confirms the email). Users made admin keep the user app; new admins are console-only (`/me` `adminOnly`). Admins are left out of `/admin/users`. |
| Master data           | `/admin/master-data/societies`, `…/institutions` (+ `/:id/merge`), `…/research-areas`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Email templates       | `/admin/email-templates` (see below)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

- **⚑ Step-up ("Confirm it's you"):** these need a fresh second-factor code in this session within
  the last 10 minutes (`@StepUp()`); otherwise 403 `AUTH_STEP_UP_REQUIRED`. `POST /auth/step-up/code`
  emails a code (or answers `factor: "totp"`), `POST /auth/step-up` with it marks the session
  (`sessions.step_up_at`).
- **Claims and notes** (`admin_claims`, `admin_notes`): "Assign to me" / "Take over" / "Release",
  internal notes only admins see, and "Ask for info" messages (sent to the chair by notification
  and email, kept as `kind: "message"`).
- **Suspend a conference** sets `conferences.suspended_at`: `SuspensionGuard` (global) refuses every
  non-GET request about it (found from `:conferenceId`, `:submissionId`, `:assignmentId` or
  `:reviewId`) except from a verified super admin; chairs are notified. Reactivate clears it.
- **Licenses:** a conference's license ends on `details.licenseExpiry`, else 30 days after it was
  created (`onTrial`). `POST …/license` moves it directly and tells the chairs.
- **View as:** a read-only 30-minute access token as the user (claim `sv` = the admin), audited with
  the reason. `SupportViewGuard` (global) refuses anything but reads with it, and every `/admin`
  and `/auth` route. The user app keeps it in the tab's sessionStorage and never refreshes it.
- **Merge accounts** moves the other account's papers, reviews, roles, requests, notifications and
  sign-in providers to the kept one (refused when both review the same paper), then closes the
  other (disabled, no email; its address is kept in `profile_details.data.mergedEmails`).
- **Reset 2-step** removes the authenticator app and recovery codes and every trusted device.
- **Suspend** sets the account to `disabled` and ends every session (an access token already
  issued lasts its 15 minutes at most); signing in is refused until **reactivate**. Not your own
  account, not another super admin's. Both are recorded with the optional reason.
- **Master data** (`societies`, `institutions`, `research_areas`; migration 0007 copied the lists
  the app shipped with): everyone reads the active entries at `GET /master-data/…` (public); the
  super admin adds, edits, deactivates / retires (nothing is deleted) and merges institutions (the
  duplicate's names become short forms of the kept one). Renaming a research area renames it on
  every conference using it (conferences store the names as text). Every change is audited.
  The AI's own copy of the taxonomy (`modules/ai/website/research-areas.ts`) is not yet read from
  the table.
- **New names members typed** (`/admin/profile-requests`, Profile Verification): approve into the
  list, link to an entry already listed, or reject with a reason. Institutions have a city and a
  website too (migration 0047). One place arrives under many spellings ("GTU", "GTU Ahmedabad",
  "Gujarat Technological University, Gujarat"), so for waiting institutions the list adds:
  - `cluster`: spellings that look like the same place share it (`institution-match.ts`: plain
    rules on acronyms, initials plus a place, and first words; no AI);
  - `onList`: an active entry that looks like the same place (by name, other names or the rules);
  - `lookup`: the saved AI answer, if one was run.
- **Look it up with AI:** `POST /admin/profile-requests/{id}/lookup` (`alsoIds` = the other
  spellings ticked, `refresh`) has Claude (Opus, with the server-side web search tool, at most 5 searches) find the official
  name, city, country, website and other names; it answers through a strict `record_institution`
  tool, and the pages it read come back as sources. The answer is kept in `institution_lookups`
  (by the typed name), so opening the request again costs nothing. Approve and reject take
  `alsoIds` to handle several spellings at once; on approve every spelling, plus the `aliases`
  the admin keeps, becomes another name of the entry, so a member searching any of them finds it
  ("Same as one on the list" adds them to the listed entry and fills only its empty city, country
  and website). Each member is told about the spelling they typed.
- **Suggest with AI** on an institution of the list: `POST /admin/master-data/institutions/suggest`
  (`name`, `refresh`) runs the same lookup for any name and returns the other names, place and
  website it found (saved the same way); the admin adds what they want.

## Email templates and Email Logs (modules/communications)

- `GET/PUT/DELETE /conferences/{id}/email-templates[/{key}]`: the conference's copy of each email
  (on/off, subject, body; DELETE puts it back to the default) and its custom emails
  (`custom:<id>` keys). Account emails stay the platform's.
- `GET /conferences/{id}/email-log`: Email Logs, newest first, paged (`?limit&cursor`), filtered by
  status, paper or template.
- `POST /conferences/{id}/emails`: the chair's own email to author groups and/or reviewers; each
  person once, with their name and paper filled in (at most 2000 people).
- Super admins: `/admin/email-templates` (change a default: copies nobody changed follow it;
  `…/test` sends one with example values) and `/admin/email-log`.
- **Versions:** an email whose wording depends on the case has versions (`TEMPLATE_VERSIONS` in
  `core/email/template-fields.ts`), each an ordinary template of its own (key `<email>__<id>`; the
  email's own key is the first). The sender passes `version` and EmailQueueService takes the words
  from that version (the conference's copy, else the default) while the On/Off switch, label and
  Email Logs key stay the email's. Templates list them as `versions` on the email; the editor shows
  tabs. The four Plagiarism Check revision emails (first, reminder, last day, last chance) have
  "Similarity too high" (own key), "AI content too high" (`__ai`), "Both too high" (`__both`) and
  "Other reason" (`__other`), picked by `plagiarismVersion` from the report against the
  conference's limits. Their merge fields are data: `similarity_percent`, `similarity_limit`,
  `ai_percent`, `ai_limit`, `contact_email` (the conference's, else "your submission page:
  <link>"). Default texts: `core/email/default-templates.ts` (migration 0040; the spec checks they
  send the same emails as the sentences the code used to write, still filled for edited copies).
- **Initial Check correction emails** (`screening/correction-notice.ts`): the checks are those of the
  Initial Check table (PDF editable, English, Scope when the conference checks it, Paper layout, Page
  count), on the table's values (the chair's, else the version file's automatic check, else the
  defaults). The first email has versions "Several problems" (own key, `{{problem_list}}`), "PDF not
  editable" (`__editable`), "Not in English" (`__english`), "Out of scope" (`__scope`), "Wrong layout"
  (`__layout`), "Page count" (`__pages`) and "Other reason" (`__other`): one failed check → its version,
  more → "Several problems", none → "Other reason"; the chair can pick another and the pick is saved
  (`correction.emailVersion`). The reminder and last chance are one email each with the checklist.
  Data fields: `problem_list` (HTML list of what failed), `chair_note` (the chair's reasons and note
  as a paragraph, empty when none), `page_count`, `page_min`, `page_max`, `paper_layout`,
  `required_layout`. Migration 0041. A version name another email doesn't have answers 400.
- **Names:** every email's `{{first_name}}` / `{{full_name}}` are set when it is queued: for an
  account, its profile's first and full name; for someone without one (a co-author who hasn't
  registered), the full name as written on the paper for both — no guessed first word.

## AI (modules/ai)

Claude through the official SDK (`ANTHROPIC_API_KEY`), Voyage AI embeddings for paper chat
(`VOYAGE_API_KEY`). Without keys the routes answer 503 `NOT_READY`; a provider failure is 502
`AI_FAILED`, a declined request 422. Every call writes an `ai_usage` row with its cost (web
searches add $0.01 each).

- `POST /ai/paper-metadata` (Smart Fill), `/ai/screening` (the initial check's AI part, from the
  app's digest of the PDF), `/ai/topics`, `/ai/review-enhance` (three wordings of the reviewer's
  own review), `/ai/conference-from-website` (reads public http(s) sites only; private addresses
  are refused, also through DNS and redirects).
- **Paper RAG:** each new PDF version is prepared in the background (`AI_AUTO_INGEST`): pdf.js
  text → section chunks → embeddings in `paper_chunks` (pgvector) → a Haiku digest in
  `paper_digests`. The jobs runner prepares any paper missed. `POST /submissions/{id}/ai/chat`
  (chairs and assigned reviewers) answers from the digest and the 5 closest chunks.
- **Embedding model:** `voyage-4` (1024 dimensions; `EMBED_MODEL` in `ai-core.service.ts`).
  Vectors of two models can't be compared, so each chunk stores its `embedding_model` and a
  search uses only chunks of the current one. Chunks from an earlier model (voyage-3.5) are
  embedded again from their stored text, keeping the digest (no PDF read, no Claude call): by
  the jobs runner (50 papers a run, `paperAi.refreshed`), by "prepare" on that paper, or
  before answering a question on it. A busy Voyage (429) or a 5xx is retried after 1, 2, 4,
  8 and 15 s; still busy, the route answers 429 `RATE_LIMITED`.
- Tests point `ANTHROPIC_BASE_URL` / `VOYAGE_BASE_URL` at a fake server (`test/support/fake-ai.ts`).

## Background jobs (modules/jobs)

`JobsRunner` runs every `JOBS_INTERVAL_MS` (and 30 s after start): review reminders, deleting
sign-in links and sessions expired over a week ago (each in a transaction under an advisory
lock, so only one instance runs it), and the AI backlog. Tests turn it off and call
`t.runJobs(now)`.

## Database

- **Source of truth:** `src/core/database/schema/*.ts`, grouped by area: `identity.ts` (users,
  sessions, tokens, two-step, profiles), `conferences.ts`, `submissions.ts`, `reviews.ts`,
  `communications.ts`, `ai.ts`, `audit.ts`.
- **Migrations** in `drizzle/` are generated from the schema, never written by hand first:
  1. Edit the tables in `src/core/database/schema/`.
  2. `npm run db:generate -- --name=<what-changed>` and review the SQL it writes.
  3. `npm run test:e2e` (tests build their database from the migrations).
  4. On deploy, `node dist/migrate.js` applies pending migrations before the new version starts.

### Migration files

| File                        | What it does                                                    |
| --------------------------- | --------------------------------------------------------------- |
| `0000_extensions.sql`       | Turns on `pgvector` (embeddings for the paper AI)               |
| `0001_baseline.sql`         | All 27 tables: the 22 from Supabase plus the new identity/audit |
| `0002_mfa.sql`              | Two-step verification (`user_mfa`, `mfa_recovery_codes`)        |
| `0003_terms_acceptance.sql` | Terms-acceptance columns                                        |
| `0004_email_queue.sql`      | Columns for sending emails through the queue                    |
| `meta/`                     | Drizzle's bookkeeping; never edit by hand                       |

### Compared with Supabase

- **All 22 Supabase tables** (from `supabase/migrations/` in the frontend repo) exist here with
  the same names and columns, so data can be copied across one-to-one.
- **7 tables are new**, because the API does its own sign-in instead of Supabase Auth: `users`,
  `sessions`, `auth_tokens`, `user_identities`, `user_mfa`, `mfa_recovery_codes`, `audit_log`.
- Supabase's SQL functions, triggers and RLS policies are not tables: they became API code
  (permissions in `core/rbac/access-rules.ts`, emails and notifications in the services).
- **Not moved yet:** the data itself and the uploaded files in Supabase Storage. Both move in the
  data-migration step, after hosting is chosen.

**On a real PostgreSQL server** (16+, with the pgvector extension available): set `DATABASE_URL`
to it, then `npm run build` and `npm run db:migrate`. That creates the same tables there.

## Running locally

Step by step, on a fresh Windows machine (macOS/Linux: the same, with `cp` instead of `copy`).
**No PostgreSQL or Docker to install:** `npm run db:serve` runs an embedded PostgreSQL (PGlite)
with pgvector, every migration applied and a demo account.

### 1. Install the tools (once)

| Tool    | Version                               | Where                   |
| ------- | ------------------------------------- | ----------------------- |
| Node.js | **22.18 or newer** (22.x or 24.x LTS) | https://nodejs.org      |
| Git     | any                                   | https://git-scm.com     |
| pgAdmin | optional, to look at the tables       | https://www.pgadmin.org |

Check in a new terminal: `node -v` (must print v22.18.0 or higher) and `git --version`.

### 2. Get the code

```powershell
cd D:\Projects
git clone https://github.com/GRS-Global/smartconferu-backend.git
cd smartconferu-backend
npm install
```

The repository is private: the GitHub account on the machine needs access to GRS-Global.

### 3. Create `.env`

```powershell
copy .env.example .env
npm run secrets:generate
```

`secrets:generate` prints four lines (`JWT_PRIVATE_KEY`, `JWT_KEY_ID`, `TOKEN_HASH_SECRET`,
`MFA_ENCRYPTION_KEY`): paste each over its empty line in `.env`. Then set the local database:

```
DATABASE_URL=postgres://postgres@127.0.0.1:54329/postgres
```

Everything else can stay as it is: emails are printed in the terminal instead of sent
(`EMAIL_TRANSPORT=log`), sign-in with Google/Microsoft/ORCID and the AI features stay off until
their keys are set (see [Optional settings](#optional-settings)), uploads go to `./storage`.

### 4. Start the database (terminal 1, keep it open)

```powershell
npm run db:serve
```

The first run creates the database in `.pglite-dev/`, applies every migration and adds the demo
account. It prints:

```
Local database ready: DATABASE_URL=postgres://postgres@127.0.0.1:54329/postgres
Demo account: dev@example.test / smartconferu-dev
```

`npm run db:serve -- --fresh` wipes it and starts over.

### 5. Start the API (terminal 2)

```powershell
cd D:\Projects\smartconferu-backend
npm run start:dev
```

The API answers on http://localhost:3000/api/v1, and the API docs (Swagger) are at
**http://localhost:3000/docs**. It restarts by itself when you change code.

### 6. Check it works

1. Open http://localhost:3000/docs.
2. `POST /auth/sign-in` → **Try it out** → send
   `{ "email": "dev@example.test", "password": "smartconferu-dev" }`.
3. Copy `accessToken` from the response, click **Authorize** at the top, paste it.
4. `GET /me` should return Dev User.

More to try is in [Trying the API from /docs](#trying-the-api-from-docs).

### 7. Run the checks (optional)

```powershell
npm run typecheck
npm run lint
npm test            # unit tests
npm run test:e2e    # API tests (their own in-memory database; step 4 not needed)
npm run build
```

### Good to know

- **Demo account:** `dev@example.test` / `smartconferu-dev` (a super admin).
- **Emails** (links, codes) are printed in the `start:dev` terminal while `EMAIL_TRANSPORT=log`. With
  `DEV_SHOW_EMAIL_CODES=true` the admin console fills in its sign-in code by itself.
- **Local data** lives in `.pglite-dev/`. `npm run db:serve -- --fresh` starts over.
- **Changed `.env`?** Restart `npm run start:dev`.
- **pgAdmin / psql** (while `db:serve` runs): host `127.0.0.1`, port `54329`, user `postgres`, no
  password, database `postgres`, tables under Schemas → public. They are empty apart from the
  demo account and the default email templates. (Port 5432 is a different, unrelated Postgres if
  one is installed.)

### Optional settings

| Feature                            | In `.env`                                                                                        | Note                                                                                                                                               |
| ---------------------------------- | ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Real emails                        | `EMAIL_TRANSPORT=resend`, `RESEND_API_KEY`, `EMAIL_FROM`                                         | `EMAIL_FROM` must use a domain verified in Resend                                                                                                  |
| AI features                        | `ANTHROPIC_API_KEY`, `VOYAGE_API_KEY`                                                            | Without them the AI endpoints answer with an error                                                                                                 |
| Google / Microsoft / ORCID sign-in | `<PROVIDER>_CLIENT_ID`, `<PROVIDER>_CLIENT_SECRET`                                               | Register `http://localhost:3000/api/v1/auth/oauth/<provider>/callback` with each                                                                   |
| The web app calling the API        | `APP_URL`, `CORS_ORIGINS`                                                                        | Already set for Vite on `http://localhost:5173`                                                                                                    |
| Files in Cloudflare R2 (or any S3) | `FILE_STORAGE_DRIVER=s3`, `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | R2: endpoint `https://<account id>.r2.cloudflarestorage.com` (no bucket), `S3_REGION=auto`, an R2 API token with Object Read & Write on the bucket |

### Trying the API from /docs

Sign in, then click **Authorize** and paste the `accessToken` (it lasts 15 minutes;
`POST /auth/refresh` gives a new one, using the cookie). From a link in the console copy the value
after `token=`.

- **Register:** `POST /auth/register` (needs `termsVersion`) → `POST /auth/verify-email` with the
  link's token.
- **Sign in:** `POST /auth/sign-in`, or `POST /auth/sign-in/code` → `POST /auth/sign-in/code/verify`.
- **Passwords:** `POST /auth/password/forgot` → `POST /auth/password/reset`;
  `POST /auth/password/change`.
- **Sessions:** `POST /auth/refresh`, `POST /auth/sign-out`, `GET /auth/sessions`,
  `DELETE /auth/sessions/{id}`.
- **Two accounts on one browser:** the active account lives in the `sc_refresh` cookie, the other one is parked in `sc_refresh_other`. `GET /auth/accounts`, `POST /auth/switch`, `POST /auth/sign-out/all-accounts`. A different person signing in parks the active account; a third account is refused (422). `POST /auth/sign-out` ends only the active one. It works only while the Super Admin switch is on (`GET/PUT /admin/platform-settings`, table `platform_settings`, default off); turning it off ends every parked session (`sessions.parked_at`) at once and a browser goes back to one account.
- **Two-step:** `POST /auth/mfa/totp/setup` → add the `secret` to an authenticator app →
  `POST /auth/mfa/totp/enable`. Next sign-in answers `mfaRequired` → `POST /auth/mfa/verify`.
- **Email change:** `POST /auth/email/change` → `POST /auth/email/change/confirm`.
- **Google / Microsoft / ORCID:** needs the provider's client id and secret in `.env`. Open
  `http://localhost:3000/api/v1/auth/oauth/google/start?terms=2026-10-01` in the address bar (not
  "Try it out"); afterwards `POST /auth/refresh` in /docs gives the access token.

### Troubleshooting

| Symptom                                | Cause and fix                                                         |
| -------------------------------------- | --------------------------------------------------------------------- |
| 503 `NOT_READY` on every request       | The database isn't running: start `npm run db:serve`                  |
| `EADDRINUSE` on 54329 or 3000          | Already running in another terminal: use it, or close it first        |
| 500 `INTERNAL_ERROR`                   | Find the `requestId` in the `start:dev` terminal for the real error   |
| App won't start, "Invalid environment" | A setting in `.env` is missing or wrong; compare with `.env.example`  |
| 403 on refresh / sign-out              | The calling site isn't in `CORS_ORIGINS` (or the API's own `API_URL`) |

## Adding a feature module

1. Tables: add or change them in `src/core/database/schema/`, then `npm run db:generate`.
2. Create `src/modules/<name>/` with a controller, service, repository, `dto/` and module.
3. Add the module to `imports` in `app.module.ts`.
4. Protect routes: private by default; `@ConfRoles(...)` or `AccessService` for permissions.
5. Throw `AppException` for expected problems; record sensitive actions with `AuditService`.
6. Add `test/<name>.e2e-spec.ts` calling the endpoints the way the web app will.

## Checks

```bash
npm run typecheck
npm run lint
npm run format:check
npm test             # unit tests
npm run test:e2e     # API tests against a local Postgres with every migration applied
npm run db:check     # migrations are consistent
npm run build
```

CI (`.github/workflows/ci.yml`) runs all of these on every pull request and every push to `main`,
and fails if the schema changed without a migration.
