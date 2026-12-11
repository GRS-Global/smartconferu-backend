# Smartconferu — what every AI team agent must know

Read this first, every time. It is short on purpose; details live in the files it points to.

## The two repos
| | Backend (API) | Frontend (web app) |
|---|---|---|
| Path | `D:\Projects\smartconferu-backend` | `D:\Projects\smartconferu-frontend` |
| Stack | NestJS 12 (ESM: imports end in `.js`), strict TypeScript, Drizzle + PostgreSQL 16 + pgvector, Vitest + Supertest on PGlite | Next.js 16 (App Router; read `node_modules/next/dist/docs/` before using a Next API — it differs from what you know), React 19, TypeScript, Tailwind, lucide-react |
| Rules | `.claude/skills/smartconferu-api/SKILL.md` (patterns, layout, tests) and `README.md` (one section per module) | `CLAUDE.md` + `design-system/DESIGN_RULES.md`, `design-system/COMPONENTS.md`, `PORT-PLAN.md` |
| Checks | `npm run typecheck && npm run lint && npm run format:check && npm test && npm run test:e2e && npm run db:check && npm run build` | `npx tsc --noEmit`, `npx eslint <changed files>`, `npm run build` |
| Default branch | `master` | `master` |

Most features touch both: the API first (with Swagger types), then the screen that calls it
(`src/services/api/*.ts` in the frontend).

## Who uses the system (roles)
- **Author** — submits papers, uploads new versions, sees decisions and their own reviews' text when released.
  **Co-author** — listed on a paper; may have no account yet (email only).
  **Corresponding author** — gets the paper's emails.
- **Reviewer** — sees only papers assigned to them; never author identity under double-blind.
- **Chair / Track Chair** — run a conference: screening, assignments, decisions, emails, settings.
  A chair may **submit on an author's behalf** (`details.onBehalf`): the chair is then NOT an author
  and must never get the authors' emails or bells.
- **Super Admin** — platform console (`/admin/...`), only in a two-step-verified session.
- Permissions are plain functions in `src/core/rbac/access-rules.ts`; services load
  `access.requireConference` / `requireSubmission` first (404 when the user may not see it).

## Rules that are easy to get wrong
- **Files (Cloudflare R2):** the bucket is private and **every file goes through the API** — never
  presigned URLs, never a public bucket. Signature images (certificates, receipts) open only by
  HMAC signed links that expire within an hour (`core/storage/signed-links.ts`). The reviewer
  instructions PDF needs sign-in. Only logos, profile photos and certificate pictures are public, by
  random name. Email attachments are read from storage by the worker.
- **Dates:** a conference's deadlines are calendar days in the **conference's time zone**
  (`details.timezone`, e.g. "India | GMT +05:30") — not AoE. Emails timed to an author's morning go
  at 8:00 in *their* zone (device zone → profile country → affiliation → conference), see
  `core/time/time-zones.ts`.
- **Emails:** one change = one transaction: rows, bells, queued emails and the audit entry together.
  Two test switches on the server: `EMAIL_ONLY_TO_ROLES` (only these recipient types get emails) and
  `EMAIL_AUTHOR_ONLY_TEMPLATES` (an author gets only emails whose template key starts with one of
  these, e.g. `screening`). The rest are logged as "Not sent: test mode". Never change them; only the
  Team Lead does. Templates: every sentence is editable, merge fields are only the ones the email really
  fills, and cases are separate plain versions (no `{{#if}}` shown to chairs).
- **AI:** everything goes through `modules/ai/ai-core.service.ts` (usage + cost in `ai_usage`).
  Embeddings are `voyage-4`; never mix vectors of two embedding models. Tests use `test/support/fake-ai.ts`.
- **Database:** edit `src/core/database/schema/*.ts`, then `npm run db:generate -- --name=<what>`;
  never hand-write a migration. The latest is `0051_receipt-counter`; when merging branches that both
  add one, renumber yours after master's. Migrations run on container start (Dockerfile) and must be
  safe to run twice.
- **Lists are paged on the server:** chair, reviewer, author and Super Admin lists take
  `?limit&cursor` (and filters, sort, date ranges) and return `{ data, nextCursor }`; chair paper lists
  come from `GET conferences/:id/chair-papers` (50 per page, max 100). Never load a whole list into the
  browser to filter it there.
- **Uploads:** up to `MAX_UPLOAD_MB` (100 MB).
- **Receipt numbers** print as `0001` (`receiptNumber()` in `modules/submissions/payment.ts`) and come
  from `conferences.next_receipt_no` (never reused; a delete leaves a gap); paper numbers come from
  `conferences.next_paper_no`.
- **Public pages** need no sign-in and are marked `@Public()`: e.g. `GET public/profiles/:slug` (the
  author profile, frontend route `(public)/author/[slug]`; 404 when private). Never leak private fields.
- **System update notice:** Super Admin can post a banner (Information / Warning / Urgent) and switch on
  the "System is updating" screen (15/30/60 min, turns off by itself). Changes reach every open page
  through the live `system-notice` event. The app must never refresh the page by itself.
- **Frontend design:** match the prototype and the design system exactly; reuse
  `src/components/ui/*`; never invent fields, labels or layouts. If there is no design for it, stop and ask.
- **No new dependencies** without the Team Lead's approval. Never edit `.env*` files.

## How the team works
- The **Team Lead** (the human) decides product and architecture, approves plans, and is the only
  one who commits, pushes, merges or deploys.
- Task specs live in `D:\Projects\smartconferu-backend\docs\tasks\` (one file per feature, both repos).
- Keep changes small (about 300 changed lines per task). Two agents never edit the same file at once.
- Report honestly: say what you ran and what it printed. Never claim something works without running it.
- Write for the user: error messages and emails are read by authors and chairs, not developers.
