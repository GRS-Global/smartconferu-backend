# The Smartconferu AI team — how to use it

You are the **Team Lead**. The team is five Claude Code subagents. Each one has its own role,
tools and model, and works in its own context, so it stays focused and the main chat stays clean.

| Agent | Does | May edit | Model |
|---|---|---|---|
| `project-manager` | Turns a request into small tasks with Given/When/Then criteria in `docs/tasks/` | `docs/` only | Opus |
| `senior-fullstack-developer` | Builds the backend and frontend parts; UI/UX aware | Code, both repos | Opus |
| `qa-engineer` | Writes and runs tests, tries to break it, reports bugs | Tests only | Sonnet |
| `code-security-reviewer` | Reviews the diff: permissions, double-blind, file access, emails, bugs | Nothing (read-only) | Opus |
| `devops-engineer` | CI, Docker, settings, migrations, R2, deploy preparation | Infra files only | Sonnet |

The roles live in `.claude/agents/*.md` (the same files in both repos). What they all need to know
about Smartconferu is in `docs/ai-team/CONTEXT.md`: keep it current, and every agent improves.

## Giving work

**A whole feature:**
```
/ship-feature Chairs can export the accepted papers' author list as Excel, with affiliations
```
1. The project manager writes the plan; **you approve it** (or change it).
2. The developer builds it, backend first.
3. QA tests it, then the reviewer reviews it. Problems go back to the developer (up to 2 rounds).
4. You get a report. **Nothing is committed** — you read the diff and say "commit".

**One agent:**
```
Use the project-manager agent to plan: reviewers can decline an assignment with a reason
Use the qa-engineer agent to test docs/tasks/20261203-decline-assignment.md
Use the code-security-reviewer agent to review my current changes
@agent-devops-engineer prepare the Docker setup for the API
```

**Parallel work:** "Build T1 (backend) and T2 (frontend) of docs/tasks/<file>.md with two
senior-fullstack-developer agents in parallel." Only when the tasks touch different files.

## When it's worth it
- **Use the team** for features of a day or more, anything touching permissions, emails or
  payments, and anything in both repos. The QA and review steps catch what a single pass misses.
- **Just ask directly** for small fixes, questions and one-file changes: the team runs four or more
  agents (three on Opus), which costs several times a normal request and takes longer.

## Tips
- Small tasks (about 300 changed lines) work best; big vague ones go wrong.
- When an agent repeats a mistake, add one line to its file in `.claude/agents/`.
- `docs/tasks/` becomes the project's history of what was built and why: keep it in git.
- Later roles worth adding if you feel the gap: `ui-ux-reviewer` (checks screens against the
  design system only), `db-architect` (schema and indexes at scale), `tech-writer` (guides for
  authors, reviewers and chairs).
- **Agent Teams** (experimental: agents that message each other) exist, but use far more tokens.
  Get comfortable with this first.
