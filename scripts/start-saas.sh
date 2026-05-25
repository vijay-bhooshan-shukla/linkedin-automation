#!/usr/bin/env sh
set -eu

export HEADLESS="${HEADLESS:-true}"
export NODE_OPTIONS="${NODE_OPTIONS:---max-old-space-size=128}"
export RUN_WORKER_IN_WEB="${RUN_WORKER_IN_WEB:-true}"
export PIPELINE_WORKSPACE_ROOT="${PIPELINE_WORKSPACE_ROOT:-/app}"
export PIPELINE_DATA_DIR="${PIPELINE_DATA_DIR:-/app/data/pipeline}"
export PIPELINE_ROOT="${PIPELINE_DATA_DIR}"
export PIPELINE_PYTHON="${PIPELINE_PYTHON:-python3}"
export DEFAULT_RESUME_PATH="${DEFAULT_RESUME_PATH:-/app/data/resumes/default/resume.pdf}"
export DIRECT_EXECUTION_MODE="${DIRECT_EXECUTION_MODE:-true}"
export PORT="${PORT:-3000}"
export PLAYWRIGHT_USER_DATA_DIR="${PLAYWRIGHT_USER_DATA_DIR:-/app/browser-profile}"
export BROWSER_PROFILE_DIR="${BROWSER_PROFILE_DIR:-$PLAYWRIGHT_USER_DATA_DIR}"
export PIPELINE_BROWSER_PROFILE_DIR="${PIPELINE_BROWSER_PROFILE_DIR:-$PLAYWRIGHT_USER_DATA_DIR}"
export LOG_DIR="${LOG_DIR:-/app/data/logs}"
export SQLITE_DB_PATH="${SQLITE_DB_PATH:-/app/data/app.db}"
export PIPELINE_MODE=true
export PYTHONPATH=/app:/app/linkdin_automation:${PYTHONPATH:-}

mkdir -p "$PIPELINE_DATA_DIR"
mkdir -p "$PLAYWRIGHT_USER_DATA_DIR"
mkdir -p "$BROWSER_PROFILE_DIR"
mkdir -p "$PIPELINE_BROWSER_PROFILE_DIR"
mkdir -p /app/data/debug
mkdir -p /app/data/resumes/default
mkdir -p "$LOG_DIR"
mkdir -p "$(dirname "$SQLITE_DB_PATH")"
mkdir -p "$(dirname "$DEFAULT_RESUME_PATH")"

echo "=== Start Verification Logs ==="
echo "NODE_VERSION: $(node --version 2>/dev/null || echo 'Unknown')"
echo "GLIBC_VERSION: $(ldd --version 2>&1 | head -n 1)"
echo "SQLITE_DB_PATH: ${SQLITE_DB_PATH}"
echo "PIPELINE_DATA_DIR: ${PIPELINE_DATA_DIR}"
echo "PLAYWRIGHT_USER_DATA_DIR: ${PLAYWRIGHT_USER_DATA_DIR}"
echo "HEADLESS: ${HEADLESS}"
echo "WORKER_STARTED: true"
echo "WEB_STARTED: true"
echo "=============================="

echo "Starting Python background queue worker..."
python3 worker.py &
WORKER_PID=$!

cleanup() {
  if kill -0 "$WORKER_PID" 2>/dev/null; then
    kill "$WORKER_PID" 2>/dev/null || true
  fi
}

trap cleanup INT TERM EXIT

echo "Starting Next.js App on port $PORT..."
npm --prefix "/app/sendemailwith-code/email-automation-nodejs" start &
WEB_PID=$!

wait "$WEB_PID"
