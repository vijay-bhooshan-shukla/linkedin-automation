#!/usr/bin/env sh
set -eu

export PIPELINE_WORKSPACE_ROOT="${PIPELINE_WORKSPACE_ROOT:-/app}"
export PIPELINE_ROOT="${PIPELINE_ROOT:-/app/data/pipeline}"
export PIPELINE_PYTHON="${PIPELINE_PYTHON:-python3}"
export DIRECT_EXECUTION_MODE="${DIRECT_EXECUTION_MODE:-true}"
export PIPELINE_DATA_DIR="${PIPELINE_DATA_DIR:-/data/pipeline}"
export DISPLAY="${DISPLAY:-:99}"
export PORT="${PORT:-3000}"
export PIPELINE_MODE=true

# Print verification logs
echo "=== Start Verification Logs ==="
echo "NODE_VERSION: $(node --version 2>/dev/null || echo 'Unknown')"
echo "GLIBC_VERSION: $(ldd --version 2>&1 | head -n 1)"
echo "SQLITE_DB_PATH: ${SQLITE_DB_PATH:-/data/app.db}"
echo "PIPELINE_DATA_DIR: ${PIPELINE_DATA_DIR}"
echo "BROWSER_PROFILE_DIR: ${BROWSER_PROFILE_DIR:-/data/browser-profile}"
echo "LOG_DIR: ${LOG_DIR:-/data/logs}"
echo "HEADLESS: ${HEADLESS:-true}"
echo "WEB_STARTED: true"
echo "=============================="

# Ensure directories exist
mkdir -p "$PIPELINE_DATA_DIR"
mkdir -p "${BROWSER_PROFILE_DIR:-/data/browser-profile}"
mkdir -p "${LOG_DIR:-/data/logs}"
mkdir -p "$(dirname ${SQLITE_DB_PATH:-/data/app.db})"

if ! pgrep Xvfb >/dev/null 2>&1; then
  echo "Starting Xvfb on display $DISPLAY..."
  Xvfb "$DISPLAY" -screen 0 "${XVFB_RESOLUTION:-1920x1080x24}" >/tmp/xvfb.log 2>&1 &
fi

echo "Starting Next.js App on port $PORT..."
exec npm --prefix "/app/sendemailwith-code/email-automation-nodejs" start
