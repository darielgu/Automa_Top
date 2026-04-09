# steps.md - Automa Architecture-Aligned Build Plan

This file is the execution roadmap aligned to `architecture.md` and `automa/docs/ARCH_AUTOMA_JOB_AGENT.md`.

## Current Status

- Confirmed completed: Phase 0 through **Phase 14**.
- Latest completed action: **Phase 14** (first-run diagnostics UX + onboarding/safety persistence and checks).
- Required next action: Phase 15 implementation (scheduled integrity jobs and diagnostics surfacing in Settings).

## Completed Execution Order

1. Phase 8 (tailored documents and ATS PDFs).
2. Phase 9 (multi-job orchestration and run lifecycle).
3. Phase 10 (multi-portal automation and Workday policy flow).
4. Phase 11 (pipeline/analytics/observability and final safety polish).
5. Phase 12 (stabilization automation: doctor + smoke scripts).
6. Phase 13 (pipeline integrity jobs: dedup + normalization + link liveness).
7. Phase 14 (first-run diagnostics UX + safety onboarding).

## Desktop Copy Priorities (Mandatory)

These requirements are desktop-first and must be implemented in `automa/` services and UI, not as slash-command UX.

### Copy (High Value)

1. Doctor preflight checks (dependencies, Playwright, config health) as a first-run/setup flow.
2. Strong data contract + migration/versioning for pipeline records.
3. Pipeline integrity jobs: dedup, status normalization, link liveness checks.
4. Opinionated evaluation schema (structured scoring blocks, rationale, recommended action).
5. ATS-tailored CV generation via HTML template + Playwright PDF rendering.
6. Portal scanner config model (company/portal/query YAML or JSON) with curated defaults.
7. Batch processing model with caps, retries, and per-job state transitions.
8. Legal package: disclaimer, acceptable use, indemnification, and safety defaults.
9. Human-in-the-loop guardrails (review mode default, hard limits, sensitive-question confirmation).
10. Reproducible examples/templates for profile, portals, and report output.

### Copy With Adaptation

1. "Modes" become desktop workflows/tabs, not slash commands.
2. Tracker scripts become background services/jobs in the app runtime.
3. Update/data-contract patterns map to Prisma schema + version tables.
4. Scanner/evaluation prompts map to existing engine interfaces.

## Reference Example Map (Required During Implementation)

Use `references/*` as code-shape examples for how features should behave, while implementing only in `automa/`.

1. `references/career-ops`
- 6-block evaluation structure.
- ATS-friendly HTML resume template and HTML->PDF rendering approach.
- Portal scanner config patterns (`templates/portals.example.yml`).

2. `references/job-apply-plugin`
- Cross-portal automation structure and field-mapping patterns.
- Safety/policy defaults for submissions and sensitive flows.

3. `references/job_application_agent_SL`
- LinkedIn Easy Apply navigation patterns and practical flow heuristics.
- Local UI/UX flow ideas for profile, browser setup, and application history.

4. `references/AutoApply-AI-Agentic-Browser-Automation-for-Job-Search`
- ATS scoring factor design and analytics aggregation patterns.
- Observability/event and reliability ideas for automation pipelines.

5. `references/the_last_application`
- Strict typed form-answer contracts and normalization strategy.
- Decision ladder concepts for defaults/cache/RAG/fallback.

6. `references/auto-apply-bot-luismiguel`
- Multi-LLM adapter design (primary + fallback).
- Answer-cache policy and anonymization patterns.
- Additional scoring heuristics and token usage tracking concepts.

## Reference Priority by Future Phase

1. **Phase 6A**
- Primary references: `the_last_application`, `auto-apply-bot-luismiguel`, `job-apply-plugin`, `AutoApply-AI-Agentic-Browser-Automation-for-Job-Search`.

2. **Phase 7**
- Primary references: `career-ops`, `AutoApply-AI-Agentic-Browser-Automation-for-Job-Search`.

3. **Phase 8**
- Primary references: `career-ops`, `AutoApply-AI-Agentic-Browser-Automation-for-Job-Search`.

4. **Phase 9**
- Primary references: `job-apply-plugin`, `job_application_agent_SL`.

5. **Phase 10**
- Primary references: `job-apply-plugin`, `career-ops`, `job_application_agent_SL`.

6. **Phase 11**
- Primary references: `AutoApply-AI-Agentic-Browser-Automation-for-Job-Search`, `job-apply-plugin`, `auto-apply-bot-luismiguel`.

7. **Phase 12**
- Primary references: `AutoApply-AI-Agentic-Browser-Automation-for-Job-Search`, `job-apply-plugin`, `auto-apply-bot-luismiguel`.

8. **Phase 13**
- Primary references: `AutoApply-AI-Agentic-Browser-Automation-for-Job-Search`, `job-apply-plugin`, `career-ops`.

9. **Phase 14**
- Primary references: `AutoApply-AI-Agentic-Browser-Automation-for-Job-Search`, `job-apply-plugin`, `architecture.md`.

---

## Phase 6A - Post-Phase-6 Alignment Retrofit (Required)

**Goal:** Bring already-built foundations into exact architecture parity before proceeding.

1. **Docs and naming parity**

- Ensure this file and `automa/docs/steps.md` stay byte-identical.
- Normalize product naming in code/docs to match architecture tabs and services:
  - `Home`, `Profile`, `Browser Session`, `Discover Jobs`, `Evaluate`, `Auto-Apply`, `Pipeline & Analytics`, `Settings`.

2. **DB schema backfill (architecture parity)**

- Ensure these persisted entities exist and are wired:
  - `profiles`, `jobs`, `applications`, `runs`, `answer_cache`.
  - `questions`, `answers`.
  - `run_applications` (or equivalent run-job state table).
  - Optional `stories` for STAR snippets.
- Add columns needed for typed Q/A provenance and evaluation/scoring metadata.

3. **Run state machine persistence**

- Persist job lifecycle per run as:
  - `pending -> in_progress -> waiting_review (optional) -> submitted | skipped | failed`.
- Store reason codes for `skipped` and `failed`.

4. **FormAnswerEngine correction (must fix now)**

- Enforce the architecture decision ladder order:
  1. Default by label.
  2. Answer cache.
  3. RAG + LLM.
  4. Deterministic fallback.
- Enforce typed schema handling for:
  - `boolean`
  - `numeric_value` / `numeric_range`
  - `currency`
  - `single_select` / `multi_select`
  - `free_text_short` / `free_text_long`
- Log answer source as one of: `default`, `cache`, `rag_llm`, `fallback`.

5. **Canonical candidate dossier + anonymizer**

- Add a dossier builder derived from Profile Service for all LLM calls.
- Ensure PII anonymization in prompts and restoration in outputs via `Anonymizer`.

6. **Policy service extraction**

- Centralize constraints into `PolicyService` (not scattered in automation code):
  - No account creation.
  - No payment information handling.
  - Review mode confirmation by default.
  - Per-run and per-day caps.
  - Min-score gate.
  - Workday auto-login exception logic only under explicit conditions.

7. **Observability baseline**

- Add structured events for automation, LLM, and pipeline flows.
- Track basic LLM usage stats (calls/tokens/provider).
- Surface policy skip/fail reasons to UI.

8. **Browser/session model parity**

- Ensure one reusable Playwright `Browser` instance.
- Support embedded browser and CDP attach mode.
- Add platform-specific concurrency caps.

**Definition of Done (Phase 6A):**

- Existing implementation is architecture-compatible without feature regressions.
- Phase 7+ can build on stable module contracts.

---

## Phase 7 - Discover Jobs, Evaluation Engine, and Fit Scoring

**Goal:** Implement architecture-grade discovery and job evaluation.

1. **Discover Jobs**

- Build search and filtering for LinkedIn + ATS platforms.
- Add portal scanner config (`YAML`/`JSON`) for target companies and portals.
- Normalize discovered jobs into `jobs` table with score placeholder and metadata.

2. **EvaluationEngine (6-block)**

- Replace any stub with structured evaluation output:
  - Role summary.
  - CV match and gaps.
  - Level strategy (stretch vs safe).
  - Comp/geographic context when available.
  - Personalization hooks.
  - Interview prep (STAR + reflection).
- Persist structured evaluation data (not only markdown text blobs).

3. **Fit scoring module**

- Implement numeric `0-10` score + reason metadata using:
  - Skills/keyword overlap.
  - Experience/education alignment.
  - Location and remote/hybrid alignment.
  - Seniority and heuristic adjustments.

4. **UI wiring**

- `Discover Jobs` table shows score + score reasons.
- `Evaluate` tab can evaluate from URL or selected job.

**Definition of Done (Phase 7):**

- Users can discover jobs, run full 6-block evaluations, and see persisted fit scores/reasons.

---

## Phase 8 - DocumentTailorEngine and ATS PDF Generation

**Goal:** Produce reliable tailored resumes (and optional cover letters) from architecture contracts.

1. **Template system**

- Keep ATS-friendly HTML/CSS templates under `templates/`.
- Support resume and optional cover-letter templates.

2. **DocumentTailorEngine**

- Input: `job`, `profile`, `baseResume`, candidate dossier, evaluation context.
- Generate tailored content with no fabricated skills/experience.
- Add explicit self-check validation pass.
- Render HTML to PDF through Playwright.

3. **Persistence and traceability**

- Store generated doc metadata and links to job/application/run context.
- Record which base resume and template were used.

4. **UI wiring**

- `Evaluate` tab: `Generate tailored resume` and optional cover letter action.
- `Auto-Apply`: choose base vs tailored document.

**Definition of Done (Phase 8):**

- Tailored ATS PDFs are generated reproducibly and connected to pipeline entities.

---

## Phase 9 - Multi-Job Auto-Apply Orchestration

**Goal:** Run end-to-end multi-job applications with robust run lifecycle and review controls.

1. **Run service and lifecycle**

- Implement orchestration around `runs` + `run_applications`.
- Capture per-job transitions and structured events.

2. **Run configuration**

- Enforce run parameters:
  - `mode`: `review`, `autonomous`, `batch`.
  - `dryRun`.
  - `maxApplications`.
  - `minScore`.
  - `useSavedWorkdayCredentials`.

3. **Review mode UX**

- Before submit, show summary modal with:
  - Contact info.
  - Resume used.
  - Key Q/A.
  - Actions: edit answer, skip job, submit.

4. **Autonomous and batch behavior**

- Respect policy guardrails and caps.
- Skip and log ambiguous/sensitive flows according to policy.

**Definition of Done (Phase 9):**

- User can run multi-job applications with deterministic state tracking and review/autonomous/batch behavior.

---

## Phase 10 - Multi-Portal Automation and Workday Auto-Login

**Goal:** Expand coverage beyond LinkedIn while keeping policy-safe behavior.

1. **Platform adapters**

- Implement adapters for:
  - LinkedIn Easy Apply.
  - Greenhouse.
  - Ashby.
  - Lever.
  - Workday.

2. **Workday auto-login policy contract**

- Auto-login is allowed only when all are true:
  - URL matches `*.myworkdayjobs.com/*`.
  - Profile has `allowAutoLoginWorkday=true`.
  - Credentials exist.
  - Run config enables `useSavedWorkdayCredentials`.
- Otherwise pause and require manual login.

3. **Error taxonomy and retry behavior**

- Classify failures as `permanent` vs `retriable`.
- Apply bounded retries with backoff to retriable failures only.

4. **Browser Session tab parity**

- Show per-portal sign-in/session status.
- Support embedded browser start and CDP attach.

**Definition of Done (Phase 10):**

- Core portals are supported with safe login behavior and reliable retry handling.

---

## Phase 11 - Pipeline, Analytics, Observability, and Final Safety Polish

**Goal:** Deliver complete candidate-facing tracking, insight, and trust features.

1. **Pipeline parity**

- Ensure each application row includes:
  - Job/company/platform.
  - Status.
  - Score.
  - Mode.
  - `applied_at`.
  - Doc version references.
- Add filters by platform, status, score, mode, time range.

2. **Analytics views**

- Implement:
  - Applications over time.
  - Applications by platform.
  - Score distribution of applied jobs.
  - Optional LLM usage summary (opt-in).

3. **Observability UX**

- Expose run logs and per-step events in UI.
- Show policy decisions (why skipped/failed) clearly.

4. **Settings parity**

- LLM provider/model/temperature/timeouts and fallback chain.
- Max apps per day and default min score.
- Default mode (Review vs Autonomous).
- Workday credential controls and reset.
- Data export and cache/log clearing.

5. **Safety and onboarding copy**

- Explain local-first behavior, automation scope, and mode differences.
- Make risky actions explicit and reversible.

**Definition of Done (Phase 11):**

- Automa matches architecture behavior end-to-end for a single job seeker and is safe to run repeatedly.

---

## Phase 12 - Stabilization Hardening and Regression Automation

**Goal:** Make validation repeatable so future phases ship with lower regression risk.

1. **Doctor preflight script**

- Add a local `doctor` command that validates:
  - Runtime dependencies (Electron, Playwright, Prisma client).
  - Config contract shape for settings defaults.
  - Template and build artifact presence.

2. **Reusable smoke automation**

- Add a scripted `smoke` command that:
  - Builds the app.
  - Launches Electron headlessly through Playwright.
  - Executes typed API flows using mock job data across settings, pipeline, analytics, automation, and export paths.
  - Exits non-zero on any failed step.

3. **Operational runbook parity**

- Keep smoke checks aligned with architecture-critical capabilities:
  - Pipeline creation/listing and analytics summary.
  - Run-event observability visibility.
  - Browser session initialization and portal status probing.
  - Batch orchestration dry-run behavior.

**Definition of Done (Phase 12):**

- `npm run doctor` and `npm run smoke` are available and pass in a healthy environment.
- Validation output is explicit enough for CI/local debugging.

---

## Phase 13 - Pipeline Integrity Jobs

**Goal:** Keep pipeline data durable and auditable by adding deterministic maintenance jobs.

1. **Deduplication**

- Detect duplicate jobs via normalized portal URL keys.
- Rewire related references (applications, run applications, questions, documents) to canonical jobs.
- Delete duplicate job rows after successful rewiring.

2. **Status normalization**

- Normalize application and run-application states into canonical lifecycle values.
- Repair missing `applied_at` timestamps for submitted applications.

3. **Link liveness checks**

- Probe job links with bounded timeout and classify as reachable/unreachable/unknown.
- Persist latest liveness result under job raw metadata.

4. **UI and operations parity**

- Add Pipeline tab controls to run integrity jobs manually.
- Surface dedup/normalization/liveness summary report in UI.
- Extend smoke test coverage to execute integrity jobs.

**Definition of Done (Phase 13):**

- Integrity jobs are callable from UI and IPC/API.
- Pipeline report clearly shows corrections and link-health stats.
- Smoke run includes integrity flow and passes.

---

## Phase 14 - First-Run Diagnostics UX and Safety Onboarding

**Goal:** Provide in-app first-run confidence checks and clear safety expectations before automation use.

1. **Diagnostics service in app runtime**

- Add main-process diagnostics checks callable via IPC:
  - Runtime dependency availability.
  - Settings/config contract validity.
  - Template and database readiness.
  - LLM API key env binding.

2. **Home tab onboarding UX**

- Replace static Home panel with:
  - Safety mode guidance (Review/Autonomous/Batch behavior).
  - Local-first data handling copy.
  - First-run checklist with persisted onboarding status.
  - Run Diagnostics action with detailed pass/fail report rendering.

3. **Onboarding persistence**

- Extend settings contract with onboarding fields:
  - `firstRunCompleted`
  - `acceptedSafetyNotice`
  - `lastCompletedAt`
- Persist first-run completion only after explicit safety acknowledgement.

4. **Regression coverage**

- Extend smoke automation to cover diagnostics execution and onboarding update/restore path.

**Definition of Done (Phase 14):**

- Users can run diagnostics from Home and see structured results.
- Safety acknowledgement and first-run completion persist in settings.
- Smoke run validates diagnostics and onboarding flows.

---

## Notes for Coding Agents

- `references/*` are inspiration and must remain read-only.
- Implement in `automa/` only.
- Keep this file and `automa/docs/steps.md` in sync.
- If implementation diverges from architecture, update this plan before adding features.
- For each completed phase, record the exact reference file paths consulted so the implementation rationale stays auditable.

## Phase Completion Log

### Phase 10 - References Consulted

- `references/job-apply-plugin/skills/job-apply/SKILL.md`
- `references/career-ops/README.md`
- `references/job_application_agent_SL/README.md`

### Phase 11 - References Consulted

- `references/AutoApply-AI-Agentic-Browser-Automation-for-Job-Search/ARCHITECTURE.md`
- `references/job-apply-plugin/skills/job-apply/SKILL.md`
- `references/auto-apply-bot-luismiguel/src/token-tracker.ts`
- `automa/docs/ARCH_AUTOMA_JOB_AGENT.md`

### Phase 12 - References Consulted

- `references/AutoApply-AI-Agentic-Browser-Automation-for-Job-Search/ARCHITECTURE.md`
- `references/job-apply-plugin/skills/job-apply/SKILL.md`
- `references/auto-apply-bot-luismiguel/src/token-tracker.ts`

### Phase 13 - References Consulted

- `references/AutoApply-AI-Agentic-Browser-Automation-for-Job-Search/ARCHITECTURE.md`
- `references/job-apply-plugin/skills/job-apply/SKILL.md`
- `references/career-ops/README.md`

### Phase 14 - References Consulted

- `references/AutoApply-AI-Agentic-Browser-Automation-for-Job-Search/ARCHITECTURE.md`
- `references/job-apply-plugin/skills/job-apply/SKILL.md`
- `architecture.md`
