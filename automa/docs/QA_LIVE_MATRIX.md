# Live QA Matrix (Pre-Release)

This matrix runs real non-dry-run submission attempts across:
- `linkedin`
- `greenhouse`
- `lever`
- `ashby`
- `workday`

It is intended for **pre-release validation** with reproducible artifacts.

## Commands

- Standard run:
  - `npm run qa:live-matrix`
- Pre-release gate (hard fail unless all portals submit):
  - `npm run qa:live-matrix:pre-release`

## Required Environment

- `LIVE_SUBMIT_ACK=I_UNDERSTAND_AND_AUTHORIZE_REAL_SUBMISSIONS`

## Optional Environment

- `QA_KEYWORD` (default: `software engineer`)
- `QA_LOCATION` (default: `Remote`)
- `QA_HEADLESS` (`true` default, set `false` for visible browser)
- `QA_REQUIRE_ALL_SUBMITTED` (`true` for strict gate; used by `qa:live-matrix:pre-release`)

Portal-specific company hints (optional):
- `QA_LINKEDIN_COMPANY`
- `QA_GREENHOUSE_COMPANY`
- `QA_LEVER_COMPANY`
- `QA_ASHBY_COMPANY`
- `QA_WORKDAY_COMPANY`

## Pass Criteria

- Portal row passes only when `result.state === "submitted"`.
- Overall matrix passes only when all five portal rows pass.

Failure groups are normalized to:
- `discovery_failure`
- `auth_failure`
- `automation_failure`
- `submission_not_reached`

## Artifacts

Each run writes artifacts under:
- `.qa/live-matrix/<timestamp>/`

Produced files:
- `matrix-summary.json` (overall result + per-portal rows)
- `portal-<portal>.json` (detailed portal payload)
- `portal-<portal>.log` (flat log snapshot)

Each portal payload includes telemetry proof from `automation_result`:
- `telemetry.telemetryFilledFields`
- `telemetry.telemetryFieldSet`
- `telemetry.questionAnswerCount`
