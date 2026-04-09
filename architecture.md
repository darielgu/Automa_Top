# Automa – Full Product & System Design (Candidate‑Only)

## 0. Product Vision

Automa is a **local‑first desktop automation cockpit for job seekers**.

It helps a single user:

- Discover and prioritize relevant jobs across LinkedIn and major ATS portals.
- Evaluate each opportunity in depth.
- Generate tailored, ATS‑friendly resumes (and optionally cover letters).
- Automate application flows (LinkedIn Easy Apply, Greenhouse, Ashby, Lever, Workday, etc.).
- Track everything in a local pipeline with simple analytics.

Everything runs **on the user’s machine** in an Electron app, using Playwright for browser automation and external LLM APIs. There is no hosted backend; Automa is a personal job‑search agent, not a SaaS for recruiters.

Automa fuses and extends ideas from:

- **santifer/career-ops**
- **neonwatty/job-apply-plugin**
- **Dinesh-Satram/job_application_agent_SL (ApplyAgent.AI)**
- **Rayyan9477/AutoApply-AI-Agentic-Browser-Automation-for-Job-Search**
- **pranavvkumar21/the_last_application**
- **LuisMIguelFurlanettoSousa/auto-apply-bot**

---

## 1. Core Use Cases (for Job Seekers)

1. **Profile Setup**
   - Upload one or more resumes.
   - Parse them into a structured profile (personal details, work history, skills, education, preferences, work authorization).
   - Optionally set saved Workday login credentials for full automation on Workday portals.

2. **Job Discovery**
   - Search jobs by title/keywords, location, experience level, and platform (LinkedIn, Greenhouse, Ashby, Lever, Workday, etc.).
   - Scan a curated list of target companies’ career portals (career‑ops style).
   - Score and rank jobs by fit, surfacing the best ones to focus on.

3. **Offer Evaluation & Tailoring**
   - Paste a job URL or select one from search results.
   - Get a deep evaluation of fit (strengths, gaps, strategy).
   - Generate tailored ATS‑optimized PDFs and optional cover letters that match that specific job.

4. **Auto‑Apply**
   - Select a set of jobs to apply for.
   - Choose mode: Review (recommended), Autonomous, or Batch.
   - Let Automa:
     - Navigate portals (LinkedIn Easy Apply, ATS job pages).
     - Fill forms using your profile and tailored docs.
     - Answer screening questions using defaults, RAG over your resumes, and LLMs, with safe fallbacks.
   - For Workday, optionally auto‑login using stored email/password instead of manual login.

5. **Application Tracking & Analytics**
   - View a personal pipeline of where you applied, when, and with which version of your resume.
   - See simple analytics: how many high‑fit jobs you found/applied to, which platforms are most productive, and how your ATS/fit scores are distributed.

There is **no recruiter or multi‑candidate mode**; everything is centered on a single job seeker and their own search.

---

## 2. High‑Level Architecture

Automa is a **desktop Electron app** that bundles:

- A React/TypeScript front‑end.
- Node/TypeScript services for:
  - Browser automation.
  - LLM orchestration and RAG.
  - Profile and document handling.
  - Job/application pipeline and analytics.
  - Policy and safety enforcement.
- A local SQLite (or DuckDB) database for persistence.

No server-side component is required; all user data lives under the OS app‑data directory.

**Main components:**

1. **Electron Shell & UI**
   - Hosts the React app and local Node services.
   - Manages windows, menus, and OS‑level integration.

2. **Automation Service**
   - Uses Playwright (Chromium) to drive the browser.
   - Handles navigation, job discovery, form filling, uploads, and submitting applications.

3. **LLM Service**
   - Wraps external LLMs (OpenAI, Gemini, Anthropic, etc.).
   - Provides higher‑level operations: evaluation, scoring, RAG‑based answering, and tailoring.

4. **Profile & Document Engine**
   - Manages the user’s structured profile and resume variants.
   - Parses PDFs/DOCX/TXT.
   - Generates tailored HTML and PDFs.

5. **Pipeline & DB Service**
   - Stores jobs, applications, questions, and answers locally.
   - Provides query APIs for the UI and analytics.

6. **Policy & Safety Layer**
   - Enforces constraints on automation (especially around logins, submissions, and spammy behavior).

---

## 3. External Inspirations and What We Extract

### 3.1 career-ops – Evaluation, ATS PDFs, and Portal Scanning

We take:

- **Auto‑pipeline idea**: paste a job URL → get evaluation + PDF + tracker entry.
- **6‑block evaluation**:
  - Role summary.
  - CV match/gaps.
  - Level strategy (is this a stretch or safe role?).
  - Comp considerations and geographic context (when available).
  - Personalization hooks.
  - Interview prep (STAR+Reflection snippets).
- **ATS PDF generation**:
  - An HTML‑based CV template plus fonts, rendered to PDF via Playwright/Puppeteer.
- **Portal scanner config**:
  - YAML describing companies, portals, and queries over Greenhouse, Ashby, Lever, etc.
- **Local, file‑based pipeline**:
  - Single source of truth for the user’s opportunities and evaluations.

We repurpose these concepts as:

- An **Evaluation Engine** that uses the same structural prompts, but writes into SQLite instead of TSV.
- A **Document Engine** that uses a customized CV template and Playwright to render PDFs.
- A **Scanner Config** that our Automation Service uses to discover jobs on target portals.

### 3.2 job-apply-plugin – Cross‑Portal Auto‑Apply & Safety

We take:

- **Dual‑tool architecture** (Chrome MCP + Playwright MCP):
  - Conceptually, this becomes:
    - “Session management” (user’s logged‑in browser session).
    - “Form execution” (Playwright stepping through forms and uploads).
- **Cross‑platform mapping**:
  - Support LinkedIn Easy Apply + Greenhouse + Ashby + Lever + Rippling + Workday from one profile.
- **Safety rules**:
  - Never enters passwords (except for the explicit Workday override we define).
  - Never creates accounts.
  - Never enters payment info.
  - Never submits without explicit confirmation by default.
  - Confirms sensitive questions like salary and visa status.

We reuse these as **policy defaults** for Automa’s automation engine.

### 3.3 ApplyAgent.AI – LinkedIn Easy Apply Flows & UI Shape

We take:

- **LinkedIn Easy Apply flow**:
  - Job search URLs → job list → open Easy Apply → multi‑step form navigation → resume upload → success detection.
- **Practical heuristics**:
  - Scroll to the bottom (End key) to reliably find Next/Submit buttons.
- **Local UI patterns**:
  - Tabs for “Profile”, “Browser Setup”, “Apply to Jobs”, “Application History”, “Configuration”.

We map these into:

- Our UI tabs.
- A `LinkedInAutomation` class in the Automation Service that implements the full Easy Apply lifecycle.

### 3.4 AutoApply-AI – ATS Scoring & Analytics

We take:

- **ATS scoring engine**:
  - Multi‑factor scoring of candidate vs job using:
    - Skills & keywords.
    - Experience & education.
  - Returns a numeric score and factor breakdown.
- **Analytics concepts**:
  - Application funnels.
  - Score distributions.
  - Time series of activity.

We use these to:

- Implement a **Fit Scoring module** that enriches jobs with numeric scores and why‑this‑score metadata.
- Drive simple analytics in the “Pipeline & Analytics” tab.

### 3.5 the_last_application – RAG + Strict Form Answering

We take:

- **RAG over resumes + myinfo.txt**:
  - Index resume PDFs and a canonical “my info” text file for reliable, factual context.
- **Answer stack**:
  1. Default answers by label (from JSON).
  2. RAG + LLM.
  3. Deterministic fallback.
- **Strict schemas**:
  - Numbers only when numeric years/amounts.
  - Exactly “Yes”/“No” when binary.
  - Otherwise concise text.

We implement:

- A `FormAnswerEngine` that uses this decision ladder, backed by our LLM Service and a local index of the user’s documents.

### 3.6 auto-apply-bot (LuisMiguel) – Multi‑LLM, Cache, Scoring, and Anonymization

We take:

- **Multi‑LLM adapter**:
  - Primary provider (e.g., Gemini) plus optional fallback (Ollama, OpenAI‑compatible).
- **Answer cache**:
  - SQLite‑stored question→answer mapping to avoid repeated LLM calls.
  - Rules for what to cache (e.g., not caching company‑specific answers or cover letters).
- **Scoring heuristics**:
  - Layered heuristics on top of ATS scoring (tech match, seniority alignment, location, remote vs on‑site).
- **PII anonymization**:
  - Replace personal identifiers with placeholders in prompts; restore them in outputs.

We fold these into:

- Our `LLMProviderAdapter`, `AnswerCache`, `ScoringHeuristics`, and `Anonymizer` modules.

### 3.7 Desktop Copy Priorities (High Value)

For this desktop product, these are mandatory adoptions from `career-ops` style systems:

1. **Doctor preflight checks**
   - Validate dependencies, Playwright availability, and config health during first-run setup.
2. **Strong data contract and versioning**
   - Define strict pipeline record contracts and enforce migration/version strategy.
3. **Pipeline integrity jobs**
   - Run deduplication, status normalization, and job-link liveness checks.
4. **Opinionated evaluation schema**
   - Persist structured scoring blocks, rationale, and recommended action.
5. **ATS-tailored CV generation**
   - Use HTML templates plus Playwright PDF rendering for reproducible outputs.
6. **Portal scanner config model**
   - Use YAML/JSON for company/portal/query definitions with curated defaults.
7. **Batch orchestration model**
   - Use caps, retries, and per-job state transitions as first-class behavior.
8. **Legal and policy package**
   - Include legal disclaimer, acceptable use policy, indemnification language, and safety defaults.
9. **Human-in-the-loop guardrails**
   - Keep Review mode default, hard limits, and sensitive-question confirmation.
10. **Reproducible examples and templates**
   - Provide profile, portal, and report examples so behavior is testable and repeatable.

### 3.8 Copy With Adaptation (Desktop Mapping)

1. **Modes -> desktop workflows/tabs**
   - Mode prompts become tab-driven workflows, not slash commands.
2. **Tracker scripts -> runtime background jobs**
   - Tracker maintenance logic runs as local scheduled/on-demand services.
3. **Update/data-contract ideas -> Prisma schema versioning**
   - Keep data contract enforcement in migrations and explicit schema/version tables.
4. **Scanner/evaluation prompts -> existing engines**
   - Integrate prompt patterns through `EvaluationEngine`, `FormAnswerEngine`, and related adapters.

---

## 4. End‑User UX

### 4.1 Tabs & Screens

1. **Home**
   - Today’s overview:
     - Jobs scanned.
     - Evaluations run.
     - Applications submitted.
     - Shortcuts: “Upload resume”, “Find roles like X”, “Apply to saved jobs”.

2. **Profile**
   - Upload base resumes.
   - Automa parses and suggests profile data, which the user can edit:
     - Personal info.
     - Work history and experience years.
     - Skills and stacks.
     - Education.
     - Preferences (roles, locations, salary bands, remote/on‑site).
     - Work authorization and relocation.
   - Manage multiple resumes (labels like “Backend Core”, “Data/ML”, “Frontend‑heavy”).

3. **Browser Session**
   - “Start Automa Browser” (embedded Chromium) or “Attach to Chrome” (CDP).
   - Show connection status and sign‑in status for LinkedIn and ATS portals.
   - If the user navigates manually to log in, Automa detects that the session is valid and ready.

4. **Discover Jobs**
   - Search:
     - Keywords / roles.
     - Locations (with remote toggles).
     - Seniority.
     - Platform filters (LinkedIn, Ashby, Greenhouse, Lever, Workday).
   - “Scan my target companies”:
     - Uses a maintained list of companies and portal rules (inspired by career‑ops) to find matching roles.
   - Results table:
     - Job title, company, location, platform, URL.
     - Fit score (0–10) with reasons (stack match, remote, level, etc.).
     - Mark favorites / ignore.

5. **Evaluate**
   - Paste a job URL or pick one from “Discover” or “Pipeline”.
   - Automa:
     - Fetches and parses the JD (via automation or HTTP, depending on portal).
     - Runs evaluation prompts (career‑ops style).
   - Shows:
     - Summary of the role.
     - Match/gaps (text + possibly a simple radar chart or bullet breakdown).
     - Strategy: why this might be a stretch, safe, or weak fit.
     - Optional comp context if available.
     - Suggested talking points and STAR stories.
   - Button: **“Generate tailored resume”**:
     - Renders an ATS‑friendly PDF using the CV template, profile, and job specifics.
   - Optionally: **“Generate cover letter”**.

6. **Auto‑Apply**
   - Choose jobs:
     - From search results.
     - From favorites.
   - Configure the run:
     - Mode: Review (must confirm before submit), Autonomous (submit when deemed safe), Batch (longer, scheduled runs).
     - Max applications this run.
     - Minimum fit score threshold.
     - `Dry run` toggle (fill everything but stop before final submission).
     - “Use saved Workday credentials this run” toggle.
   - Run viewer:
     - Per‑job log lines: navigation, form steps, question/answer pairs, errors, outcomes.
     - In Review mode:
       - Before final submit, show a modal summary:
         - Confirmed contact info.
         - Resume used.
         - Key questions + answers.
         - Buttons: “Edit answer”, “Skip job”, “Submit”.
     - In Autonomous mode:
       - Still respects safety rules (e.g., skip ambiguous salary acceptance screens, bail on unexpected login/payment pages).

7. **Pipeline & Analytics**
   - Pipeline view:
     - Each row: job, company, platform, status (planned/applied/failed/skipped), score, applied_at, mode, doc versions.
   - Filters:
     - Platform, status, score, time range, mode.
   - Analytics:
     - Apps over time.
     - Apps by platform.
     - Score distribution of applied jobs.
     - Optional simple LLM usage summary (if user opts in).

8. **Settings**
   - LLM configuration:
     - Provider selection.
     - API keys.
     - Preferences (model choice, temperature bounds).
   - Limits & behavior:
     - Max applications per day.
     - Default minimum score for auto‑apply.
     - Default mode (Review vs Autonomous).
   - Workday Auto‑Login:
     - Email + password inputs.
     - Checkbox: “Allow Automa to automatically sign into Workday using these credentials”.
     - Clear/reset controls.
   - Data:
     - Export pipeline data.
     - Clear answer cache and logs (while preserving profile and resumes).

---

## 5. Backend Module Architecture

### 5.1 Automation Service

**Key Concepts:**

- One Playwright `Browser` instance, reused across runs.
- Per‑platform automation classes.

**Interfaces:**

```ts
interface AutomationConfig {
  headless: boolean;
  reuseSession: boolean;
  cdpEndpoint?: string;
}

interface JobContext {
  id: string;
  url: string;
  platform: 'linkedin' | 'greenhouse' | 'ashby' | 'lever' | 'workday' | 'other';
  title?: string;
  company?: string;
  location?: string;
  score?: number;
}

interface ApplyRunConfig {
  mode: 'review' | 'autonomous' | 'batch';
  dryRun: boolean;
  maxApplications: number;
  useSavedWorkdayCredentials: boolean;
  minScore?: number;
}
```

**Responsibilities:**

- Discover jobs:
  - From LinkedIn search URLs.
  - From ATS portal queries (using a scanned config).
- Apply to jobs:
  - Navigate to job pages.
  - Trigger Easy Apply/Apply actions.
  - Fill contact info from profile.
  - Upload resume files chosen by the pipeline.
  - Iterate multi‑step forms until the last step.
  - In Review mode, stop before final submit until UI approval.
  - Log success or failure states and reasons.

**Workday Auto‑Login Behavior:**

- If the current URL matches `*.myworkdayjobs.com/*` and:
  - `allowAutoLoginWorkday` is true in profile, and
  - credentials are set, and
  - the run config `useSavedWorkdayCredentials` is true:

  then:

  - Detect login form fields (email/username and password).
  - Fill fields with saved Workday credentials.
  - Click login and wait for navigation.
  - Proceed to job application forms once authenticated.

- Otherwise:
  - Pause and prompt the user to sign in manually; resume once they’re through.

### 5.2 LLM Service

**Submodules:**

- `LLMProviderAdapter`
  - Configuration of primary (e.g., OpenAI) and optional secondary providers.
  - Abstracts completion and structured call APIs.

- `RAGEngine`
  - Index user resumes and optional supporting docs.
  - Provide `retrieveForQuestion(job, question)` and `retrieveForEvaluation(job)` functions.

- `EvaluationEngine`
  - Implements the career‑ops style 6‑block evaluation.
  - Outputs structured data into DB.

- `FormAnswerEngine`
  - For each question (text, label, type, job context):
    1. Consult `answer_cache`.
    2. Consult default answers by label.
    3. Run LLM with RAG context and strict output instructions.
    4. Apply deterministic fallback if needed.
  - Return typed outputs:
    - `boolean` | `number` | `string`.

- `DocumentTailorEngine`
  - Construct tailored HTML resumes and optional cover letters:
    - Starting from a base template (inspired by `cv-template.html`).
    - Modified to highlight relevant experience/skills for the job.
  - Ensures no fabricated skills/experience by:
    - Running a self‑check pass over the LLM output with explicit validation prompts.
    - Falling back to safer versions if violations are detected.

- `Anonymizer`
  - Replaces PII with placeholders in prompts.
  - Restores them in outputs before saving or showing to the user.

### 5.3 Profile Service

- Normalizes and stores the user’s profile.
- Provides derived contexts for:
  - Evaluation prompts (career story + proof points).
  - Form answer prompts.
  - RAG indexing.

### 5.4 Pipeline & DB Service

- Uses SQLite (via Prisma or a light ORM) to persist:

  - `profiles`
  - `jobs`
  - `applications`
  - `questions`
  - `answers`
  - `runs`
  - `answer_cache`
  - Optional `stories` (interview stories) table.

- Provides helper methods:

  - `createOrUpdateJob(jobData)`
  - `createApplication(jobId, profileId, runConfig)`
  - `logQuestionAnswer(applicationId, question, answer, source)`
  - `getPipeline(filters)`
  - `getAnalyticsSummary()`

### 5.5 Policy Service

- Central place for automation rules:

  - Default: no auto‑login; no new accounts; no payment info.
  - **Workday exception**:
    - Allow auto‑filling Workday login forms when:
      - Portal is `*.myworkdayjobs.com/*`.
      - Profile’s `allowAutoLoginWorkday` is true.
      - Credentials exist.
      - Run config `useSavedWorkdayCredentials` is true.

  - Cap number of applications per run and per day.
  - Enforce minimum score thresholds for auto‑apply.
  - Require explicit user confirmation before submission in Review mode.

- Error classification and retry decisions:

  - Permanent: job expired, already applied, blocked, unsupported forms.
  - Retriable: transient network errors, timeouts, some missing elements.

### 5.6 Runtime Reliability Layer

- `DoctorService` runs startup and on-demand preflight checks for runtime prerequisites.
- `PipelineIntegrityService` owns dedup, canonical status normalization, and liveness validation.
- `BatchOrchestrator` enforces run caps, retry policies, and per-job transition persistence.
- `DataContractService` validates record-shape compatibility during app upgrades and migrations.
- Integrity and reliability jobs execute as local background tasks and expose status to UI.

---

## 6. Roadmap (Candidate‑Only)

1. **MVP – Single Job, Single Portal**
   - Profile upload and parsing.
   - LinkedIn Easy Apply automation for one job in Review mode.
   - Manual selection of a base resume (no tailoring yet).

2. **Job Discovery & Basic Evaluation**
   - LinkedIn job search integration.
   - Basic scoring and ranking.
   - Per‑job evaluation stub (summary + simple match).

3. **ATS PDFs & Tailoring**
   - Implement HTML resume template and PDF rendering.
   - Integrate LLM tailoring for a single job at a time.

4. **Multi‑Portal Support**
   - Add Greenhouse, Ashby, Lever, and basic Workday flows.
   - Implement Workday auto‑login behavior.

5. **Full Auto‑Apply Runs**
   - Selection of multiple jobs.
   - Run modes (Review, Autonomous, Batch).
   - Answer cache, RAG, and default answers layered properly.

6. **Pipeline & Analytics**
   - Full pipeline view.
   - Simple charts for user’s own job search.

7. **Polish & Safety**
   - Strong, clear copy in the UI about what is automated.
   - Easy toggles and overrides for advanced behavior like Workday auto‑login.

### 6.1 Cross-Phase Mandatory Workstreams

These apply across Phases 1-7 and are not optional:

1. Doctor preflight checks in first-run and Settings diagnostics.
2. Data contract/version table maintenance for all pipeline schema changes.
3. Pipeline integrity jobs (dedup, status normalization, liveness checks).
4. Structured evaluation payloads (score blocks, rationale, recommended action).
5. ATS HTML template plus Playwright PDF pipeline.
6. Curated portal scanner defaults with user-editable YAML/JSON config.
7. Batch orchestration with retries, caps, and explicit run/job state machine transitions.
8. Legal docs package (`LEGAL_DISCLAIMER.md`, acceptable use, indemnification references).
9. Human approval guardrails for sensitive actions and pre-submit review defaults.
10. Reproducible examples under `examples/` for profile, portals, and report outputs.

Automa, in this design, is entirely about **making an individual job search radically more efficient and intelligent**—not about multi‑user pipelines or recruiter workflows.

Architecture Overview ￼

Automa is a local‑first desktop automation cockpit for a single job seeker, built as an Electron app that bundles a React UI with Node/TypeScript backend services and a local SQLite (or DuckDB) database. All user data lives under the OS app‑data directory; there is no hosted backend or multi‑tenant mode.

High‑Level Component Map ￼

- Electron Shell & UI (React/TypeScript)

Hosts the main window, routes between tabs (Home, Profile, Browser Session, Discover, Evaluate, Auto‑Apply, Pipeline & Analytics, Settings), and talks to local services via IPC.

- Automation Service (Playwright)

Manages a long‑lived Chromium browser instance and implements per‑platform flows (LinkedIn Easy Apply, Greenhouse, Ashby, Lever, Workday, etc.). Responsibilities:

 ▫ Attach to an existing user session or start an embedded “Automa Browser”.

 ▫ Discover jobs from search URLs and portal configs.

 ▫ Drive end‑to‑end job application flows (navigation, form filling, uploads, submission).

 ▫ Emit structured run events and status updates for each application.

- LLM Service

A thin orchestration layer over external LLM providers (OpenAI, Gemini, Anthropic, or OpenAI‑compatible). Submodules:

 ▫ ‎`LLMProviderAdapter`: Multi‑provider adapter with primary + fallback models.

 ▫ ‎`RAGEngine`: Indexes resumes and supporting docs; provides targeted retrieval for evaluations and form answers.

 ▫ ‎`EvaluationEngine`: Implements a structured, 6‑block evaluation (role summary, match/gaps, strategy, comp context, personalization hooks, interview prep) and writes results into the DB.

 ▫ ‎`FormAnswerEngine`: Given a question, job context, and profile, chooses answers via a strict decision ladder (defaults → cache → RAG+LLM → deterministic fallback) and enforces typed outputs.

 ▫ ‎`DocumentTailorEngine`: Generates tailored ATS‑friendly HTML resumes and optional cover letters, runs self‑check passes to avoid fabricated skills/experience, then renders PDFs via Playwright.

 ▫ ‎`Anonymizer`: Strips PII from prompts sent to LLMs and restores it in outputs before saving or display.

- Profile Service

Normalizes and stores the user’s profile and base resumes, and derives the canonical “candidate dossier” used by LLM prompts:

 ▫ Personal info and contact details.

 ▫ Work history, skills, stacks, and education.

 ▫ Preferences (roles, locations, salary bands, remote/on‑site).

 ▫ Work authorization, relocation policy, and risk tolerance (stretch vs safe roles).

It also maintains the document index inputs for the RAG engine.

- Pipeline & DB Service (SQLite/DuckDB)

Provides persistent storage and query APIs for:

 ▫ ‎`profiles`, ‎`jobs`, ‎`applications`, ‎`runs`

 ▫ ‎`questions`, ‎`answers`, ‎`answer_cache`

 ▫ Optional ‎`stories` (interview stories / STAR snippets)

Core helpers:

 ▫ ‎`createOrUpdateJob(jobData)`

 ▫ ‎`createApplication(jobId, profileId, runConfig)`

 ▫ ‎`logQuestionAnswer(applicationId, question, answer, source)`

 ▫ ‎`getPipeline(filters)`

 ▫ ‎`getAnalyticsSummary()`

- Policy & Safety Service

Encodes automation policies and safety constraints in one place. It:

 ▫ Governs where and how automation is allowed to act (e.g., Workday auto‑login behavior).

 ▫ Enforces per‑run and per‑day caps and minimum fit score thresholds.

 ▫ Classifies errors (permanent vs retriable) and decides retry vs skip with backoff.

 ▫ Feeds summarized policy decisions back into the UI (e.g., why a job was skipped).

- Observability & Analytics

Cross‑cutting module that:

 ▫ Captures structured logs from automation, LLM, and pipeline flows.

 ▫ Tracks basic LLM usage (calls, tokens, provider breakdown).

 ▫ Powers the “Pipeline & Analytics” tab with funnels, score distributions, platform productivity, and activity over time.

Automation Orchestration Model ￼

Automa treats each Auto‑Apply run as a first‑class object with its own lifecycle and logs.

Run & Application State ￼

- A run is configured with:

 ▫ Selected jobs (from Discover, favorites, or pipeline).

 ▫ Mode: ‎`review`, ‎`autonomous`, or ‎`batch`.

 ▫ ‎`maxApplications`, ‎`minScore`, ‎`dryRun`, and Workday auto‑login toggle.

- For each job in a run, the Automation Service:

 ▫ Creates an ‎`application` record and a ‎`run_application` entry.

 ▫ Transitions through a state machine such as:

‎`pending → in_progress → waiting_review (optional) → submitted | skipped | failed`.

 ▫ Emits granular events: navigation, field detections, question/answer pairs, resume uploads, outcome.

If Automa is interrupted (app crash, laptop sleep, browser closed), the persisted run and application states allow recovery or inspection in the Pipeline view.

Concurrency & Browser Sessions ￼

- A single Playwright ‎`Browser` instance is reused across runs to minimize logins and warm‑up time.

- Within that browser, Automa can open multiple pages or tabs, but caps platform‑specific concurrency to avoid rate‑limits and anti‑bot triggers.

- The Browser Session tab exposes session status (LinkedIn, ATS portals) and allows the user to:

 ▫ Start the embedded Automa browser; or

 ▫ Attach to an existing Chrome session via CDP for “real user” behavior.

AI Contracts & Form Answering ￼

The system defines a strict contract between UI, services, and LLMs so that behavior is predictable and debuggable.

Canonical Candidate Dossier ￼

Every LLM‑backed operation receives a structured dossier describing the candidate:

- Career narrative and key proof points.

- Skills, stacks, and experience breakdown.

- Constraints (locations, salary bands, visa, relocation).

- Preferences and deal‑breakers (remote requirement, industry, role type).

- Risk tolerance for stretch roles.

This dossier is derived from the Profile Service and combined with:

- Parsed job description and structured job metadata.

- Existing application context (previous questions/answers for that job).

Typed Question & Answer Schema ￼

Each form field is normalized into a typed schema, for example:

- ‎`boolean`

- ‎`numeric_value` / ‎`numeric_range`

- ‎`currency`

- ‎`single_select` / ‎`multi_select` with explicit options

- ‎`free_text_short` / ‎`free_text_long`

For every question, Automa logs:

- Raw label and normalized label.

- Field type and any provided options.

- Chosen answer and its type.

- Answer source: ‎`default`, ‎`cache`, ‎`rag_llm`, or ‎`fallback`.

- Any raw LLM output before cleaning.

Answer Decision Ladder ￼

The ‎`FormAnswerEngine` follows a deterministic ladder:

1. Default by label

If a normalized label matches a user‑configurable default answer map, use that value directly.

2. Answer cache

If the question text (normalized) has a cached answer of the same type that is not job/company‑specific, reuse it to save LLM calls.

3. RAG + LLM

Use the RAG engine over resumes and canonical “my info” document, plus the dossier and job context, and request a strictly typed answer:

 ▫ For numbers: digits only.

 ▫ For boolean: constrained ‎`Yes`/‎`No` (or true/false).

 ▫ For selects: must choose from provided options (by value or index).

 ▫ For free text: concise and within character limits.

4. Deterministic fallback

If LLM output is invalid, empty, or the LLM is disabled/unavailable, fall back to safe, deterministic rules based on type and user preferences (e.g., “Prefer not to say” for comp, or “No” for risky legal consent).

All answers respect PII anonymization via the ‎`Anonymizer`, which replaces identifiable fields in prompts and restores them in final outputs.

Job Discovery, Evaluation, and Scoring ￼

Automa unifies ideas from career‑ops and AutoApply AI into a simple, opinionated flow:

- Job Discovery

The Automation Service and scanner configs handle:

 ▫ LinkedIn search URLs.

 ▫ Portal scanning for a curated list of companies and ATS portals (Greenhouse, Ashby, Lever, Workday, etc.).

Each discovered job is normalized into the ‎`jobs` table with platform, URL, base metadata, and a fit score placeholder.

- Evaluation Engine

When a user evaluates a job (from URL or selection), the ‎`EvaluationEngine`:

 ▫ Fetches and parses the JD (via automation or HTTP, depending on platform).

 ▫ Runs a 6‑block evaluation using the candidate dossier and RAG context:

 ⁃ Role summary.

 ⁃ CV match and gaps.

 ⁃ Level/strategy (stretch vs safe).

 ⁃ Comp/geographic context (when available).

 ⁃ Personalization hooks.

 ⁃ Interview prep (STAR + reflection snippets).

 ▫ Persists structured results into the DB (not just markdown blobs).

- Fit Scoring

A dedicated Fit Scoring module uses:

 ▫ Skills and keyword overlap.

 ▫ Experience and education alignment.

 ▫ Location vs preference (remote, hybrid, on‑site).

 ▫ Seniority alignment and other heuristics.

to assign a numeric 0–10 score plus reason metadata (why this score). This score:

 ▫ Surfaces in Discover and Pipeline tables.

 ▫ Acts as a gate in Auto‑Apply (e.g., ‎`minScore` for a run).

 ▫ Powers analytics views such as score distribution and per‑platform productivity.

Configuration & Extensibility ￼

While Automa is a single‑user desktop app, it is designed to be configurable and extensible without modifying core code:

- Portal Scanner Config

A YAML/JSON configuration describes target companies, portals, and per‑platform search rules (inspired by career‑ops’ ‎`portals.yml`). Adding a new portal or company involves editing this config rather than writing new logic.

- Form Defaults and Answer Rules

Default answers and field‑label normalization rules live in local config files, editable by the user (and potentially via UI). This drives the first step of the answer ladder.

- Resume & Cover Letter Templates

HTML/CSS templates for ATS‑friendly resumes and cover letters live under a ‎`templates/` directory, with a minimal variable schema. The ‎`DocumentTailorEngine` populates these with job‑specific content and renders PDFs via Playwright.

- LLM Providers & Models

The LLM configuration in Settings controls:

 ▫ Provider selection (OpenAI, Gemini, Anthropic, OpenAI‑compatible).

 ▫ Model choice, temperature bounds, and timeouts.

 ▫ Optional fallback provider chain, as in auto‑apply‑bot and AutoApply AI.

Error Handling, Reliability, and Policy ￼

Automa’s Policy & Safety Service and Automation Service collaborate to keep runs predictable:

- Error Taxonomy

Each failure is classified as:

 ▫ Permanent (e.g., job expired, already applied, unsupported form, captcha wall).

 ▫ Retriable (network timeout, transient 5xx, missing element, upload glitch).

- Retry Strategy

Retriable errors are subject to bounded retries with exponential backoff. Permanent errors are logged once and the job is marked as ‎`failed` or ‎`skipped` with a clear reason in the pipeline.

- Run Limits & Thresholds

Per‑run and per‑day application caps, along with minimum fit score thresholds, are enforced before and during execution.

The UI exposes these decisions so that users can understand why certain jobs were skipped or failed and adjust configuration or behavior accordingly.

Lifecycle of an Auto‑Apply Run ￼

1. User selects jobs (from Discover, favorites, or Pipeline) and configures run parameters.

2. Automa creates a new ‎`run` record and per‑job ‎`applications`.

3. The Automation Service drives browser flows for each job, using the FormAnswerEngine, tailored resumes, and policy constraints.

4. In Review mode, Automa pauses before final submit for a job, shows a summary (contact info, resume used, key questions and answers), and applies the user’s decision (submit/skip/edit).

5. On completion, the run and applications are updated in the Pipeline, and analytics are refreshed to reflect new applications, platform performance, and score distributions.

