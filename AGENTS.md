# AGENTS.md - Automa Agent Operating Guide

## Product Context
Automa is a local-first desktop app for a single job seeker.

- UI: Electron + React (`automa/src/renderer`)
- Services: Node/TypeScript (`automa/src/main/services`)
- Persistence: Prisma + SQLite (`automa/prisma/schema.prisma`)
- References: `references/*` are inspiration projects, not Automa runtime code.

Use ideas from `career-ops` and other references, but implement behavior in `automa/`.

## Origin and Personalization
Automa is inspired by real-world job-search automation systems, but it is intentionally user-specific.

- Out of the box behavior is a baseline.
- The system should be easy to personalize by editing profile/settings data, not source code constants.
- If user priorities change (roles, locations, salary strategy, risk tolerance), update persisted profile/settings data.

## Data Contract (CRITICAL)
There are two layers. Keep them separate.

### User Layer (Never overwrite with system updates)
User data belongs in runtime storage and DB records.

- Runtime files (outside repo in packaged app):
  - `app.getPath("userData")/settings.json`
  - `app.getPath("userData")/resumes/*`
  - exported reports/documents/logs
- Local development user data (must stay local):
  - `automa/.env`
  - `automa/prisma/dev.db*`
- User-owned DB entities:
  - `Profile`, `Job`, `Application`, `Run`, `RunApplication`
  - `Question`, `Answer`, `AnswerCache`, `Story`, `RunEvent`, `LlmUsage`

### System Layer (Updatable implementation)
Safe to change via code updates and migrations.

- `automa/src/**`
- `automa/prisma/migrations/**`
- `automa/config/default.json`
- `automa/config/defaultanswers.json`
- `automa/docs/**`, `architecture.md`, `steps.md`

### Contract Rule
When users ask for customization (target roles, narrative, scoring preferences, location policy), write changes to persisted profile/settings data and related records. Do not hardcode user-specific values in system defaults or source files.

## Desktop-First Copy Rules (from career-ops patterns)
These are mandatory for Automa architecture and roadmap.

### Copy (High Value)
1. Doctor preflight checks (dependencies, Playwright, config health).
2. Data contract + migration/versioning discipline.
3. Pipeline integrity jobs (dedup, status normalization, link liveness).
4. Structured evaluation schema (score blocks, rationale, recommended action).
5. ATS-tailored CV generation (HTML template + Playwright PDF).
6. Portal scanner config model (YAML/JSON + curated defaults).
7. Batch processing model (caps, retries, per-job state transitions).
8. Legal package (disclaimer, acceptable use, indemnification, safety defaults).
9. Human-in-the-loop guardrails (review default, hard limits, sensitive confirmation).
10. Reproducible examples/templates for profile, portals, and reports.

### Copy With Adaptation
1. Modes become desktop workflows/tabs, not slash commands.
2. Tracker scripts become background jobs/services in app runtime.
3. Update/data-contract patterns map to Prisma schema + version tables.
4. Scanner/evaluation prompts map into existing engine interfaces.

## Session Start Checklist (for agents working this repo)
Before major implementation work in `automa/`:

1. `cd automa && npm install` (if dependencies are missing).
2. Ensure Prisma client exists: `cd automa && npm run prisma:generate`.
3. Validate types: `cd automa && npm run typecheck`.
4. If working on browser automation/PDF, ensure Chromium/Chrome path is valid for Playwright.

When a dedicated doctor command/service exists, run that first and treat it as the primary preflight gate.

## Onboarding Expectations (Product Behavior)
Before running evaluation or auto-apply flows, the app should ensure:

1. Profile exists (or is auto-created with safe defaults).
2. At least one base resume is available.
3. LLM settings are configured for selected provider.
4. Portal scanner config exists (defaults + user-editable override).

If any item is missing, route user through setup in Profile/Settings instead of silently continuing.

## Ethical and Safety Rules (Non-Negotiable)
1. Do not auto-submit applications by default.
2. Keep Review mode as the default submission path.
3. Enforce per-run and per-day caps.
4. Confirm sensitive question categories (salary, visa/work authorization, legal/compliance disclosures).
5. Block account-creation and payment flows unless explicitly supported by policy.
6. Encourage quality over volume; low-fit jobs should be flagged before apply.

## Offer Verification Rules
When deciding whether a posting is still active, rely on page-level verification via browser automation (Playwright navigation + DOM/snapshot checks), not only metadata/search snippets.

## Pipeline Integrity Rules
1. Preserve canonical state transitions:
   - `pending -> in_progress -> waiting_review -> submitted|skipped|failed`
2. Keep reason codes for skipped/failed transitions.
3. Do not create duplicate job rows for the same URL.
4. Preserve typed question/answer provenance:
   - Answer source must be one of `default`, `cache`, `rag_llm`, `fallback`.
5. Add/maintain integrity jobs for dedup, status normalization, and liveness checks.

## Project Structure and Change Boundaries
- Primary product code lives in `automa/`.
- Root docs (`architecture.md`, `steps.md`, `AGENTS.md`) define product and execution standards.
- `references/*` are read-only comparisons unless the task explicitly requests edits there.
- Keep cross-project edits isolated and clearly documented.

## Build, Test, and Dev Commands
Use targeted commands for touched areas.

### Automa app
- `cd automa && npm run dev`
- `cd automa && npm run build`
- `cd automa && npm run typecheck`
- `cd automa && npm run prisma:generate`
- `cd automa && npm run prisma:migrate`

### Reference projects (only when touched)
- `cd references/career-ops && npm run doctor`
- `cd references/AutoApply-AI-Agentic-Browser-Automation-for-Job-Search/backend && pytest tests -v`
- `cd references/AutoApply-AI-Agentic-Browser-Automation-for-Job-Search/frontend && npm run lint && npm run build`

## Coding and Review Expectations
- Keep diffs task-scoped; avoid broad formatting-only churn.
- For docs, use clear headings and explicit file paths.
- For code, follow existing conventions in the touched module.
- If no automated test exists for a change, provide manual verification steps.

## Security and Privacy
- Never commit secrets, credentials, or candidate PII.
- Keep `.env` local.
- Sanitize logs, resumes, and generated artifacts before sharing or committing.

## gstack (Codex)

When spawning Codex sessions for coding work, tell the session to use gstack skills.

## Coding Tasks (gstack)

Use these prompts to route common tasks through gstack:
- Security audit: `Load gstack. Run /cso`
- Code review: `Load gstack. Run /review`
- QA test a URL: `Load gstack. Run /qa https://...`
- Build a feature end-to-end: `Load gstack. Run /autoplan, implement the plan, then run /ship`
- Plan before building: `Load gstack. Run /office-hours then /autoplan. Save the plan, don't implement.`

## Skill routing

For all web browsing tasks, use gstack `/browse` and never use `mcp__claude-in-chrome__*` tools.
