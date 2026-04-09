#!/usr/bin/env bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

STAMP="$(date +"%Y%m%d-%H%M%S")"
SANDBOX_DIR="${SANDBOX_DIR:-$ROOT_DIR/.sandbox/live-submit-$STAMP}"
HOME_DIR="$SANDBOX_DIR/home"
LOG_PATH="$SANDBOX_DIR/live-submit-proof.log"
SEED_LOG_PATH="$SANDBOX_DIR/seed-profile.log"
DB_PATH="$SANDBOX_DIR/live-submit.db"
RESUME_FIXTURE_PATH="${QA_RESUME_FILE:-$ROOT_DIR/scripts/fixtures/sandbox-resume.txt}"

mkdir -p "$HOME_DIR"

export HOME="$HOME_DIR"
export DATABASE_URL="file:$DB_PATH"
export LIVE_SUBMIT_ACK="${LIVE_SUBMIT_ACK:-I_UNDERSTAND_AND_AUTHORIZE_REAL_SUBMISSIONS}"
export QA_HEADLESS="${QA_HEADLESS:-true}"
export QA_KEYWORD="${QA_KEYWORD:-software engineer}"
export QA_LOCATION="${QA_LOCATION:-Remote}"
export QA_ATS_PLATFORM="${QA_ATS_PLATFORM:-greenhouse}"
export QA_REQUIRE_SUBMITTED="${QA_REQUIRE_SUBMITTED:-false}"
export QA_RESUME_FILE="$RESUME_FIXTURE_PATH"

echo "Sandbox directory: $SANDBOX_DIR"
echo "Sandbox HOME: $HOME_DIR"
echo "Sandbox DATABASE_URL: $DATABASE_URL"
echo "Running prisma db push in sandbox..."
npm run prisma:push >/dev/null

echo "Building app for sandbox run..."
npm run build >/dev/null

echo "Seeding profile + resume fixture (output logged to $SEED_LOG_PATH)..."
node scripts/qa-seed-sandbox-profile.mjs 2>&1 | tee "$SEED_LOG_PATH"

echo "Running live submit proof (output logged to $LOG_PATH)..."
node scripts/qa-live-submit-proof.mjs 2>&1 | tee "$LOG_PATH"

echo "Sandbox run complete."
echo "Seed log: $SEED_LOG_PATH"
echo "Log: $LOG_PATH"
