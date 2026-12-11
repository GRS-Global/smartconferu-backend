---
name: ship-feature
description: Run a Smartconferu feature through the AI team — project-manager plans, the Team Lead approves, senior-fullstack-developer builds, qa-engineer tests, code-security-reviewer reviews, fixes loop back — then report. Use when the Team Lead types /ship-feature <request> or asks the team to build something end to end.
---

# Ship a feature with the AI team

The user is the **Team Lead**. The text after `/ship-feature` is the request. You coordinate: you hand
work to the subagents below and pass their results on. Don't do their work yourself. Read
`docs/ai-team/CONTEXT.md` once so your briefs are accurate.

## 1. Plan — `project-manager`
Give it the full request. It writes `docs/tasks/<date>-<slug>.md`.
Show the Team Lead the task list and the open questions, then **stop and wait for their OK**. They
may change the plan; have the project-manager update the file if so. Never build an unapproved plan.

## 2. Build — `senior-fullstack-developer`
Give it the task file path and the task(s) to build, backend before the frontend that calls it.
Independent tasks in **different repos or files** may run as parallel developers. Never let two
agents edit the same file.

## 3. Test — `qa-engineer`
Give it the task file path. It writes and runs tests and returns PASS / FAIL with bugs.

## 4. Review — `code-security-reviewer`
It reviews the whole diff in both repos and returns APPROVE / REQUEST CHANGES.

## 5. Fix loop
On FAIL or REQUEST CHANGES, send the exact bugs and comments to `senior-fullstack-developer`, then run
QA and the review again. At most **2 rounds**; if it still fails, stop and report what is left.

## 6. Report to the Team Lead
- What was built, in two to four lines
- Files changed, per repo
- QA result with test counts, and the review verdict
- Anything needing their decision (and the migration, if there is one)

Set the task file's `Status:` to `built — waiting for review`. **Never commit, push, merge or
deploy**: the Team Lead does that after reading the diff.
