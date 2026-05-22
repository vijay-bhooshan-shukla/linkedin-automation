#!/usr/bin/env sh
set -eu

# Fallback environment variables configuration if missing
export HEADLESS="${HEADLESS:-false}"
export RUN_WORKER_IN_WEB="${RUN_WORKER_IN_WEB:-true}"

export PIPELINE_DATA_DIR="/app/data/pipeline"
export BROWSER_PROFILE_DIR="/app/data/chrome/linkedin-profile"
export PIPELINE_BROWSER_PROFILE_DIR="/app/data/chrome/linkedin-profile"

if [ -d "/data" ]; then
  export LOG_DIR="${LOG_DIR:-/data/logs}"
  export SQLITE_DB_PATH="${SQLITE_DB_PATH:-/data/app.db}"
else
  export LOG_DIR="${LOG_DIR:-/app/data/logs}"
  export SQLITE_DB_PATH="${SQLITE_DB_PATH:-/app/data/app.db}"
fi

export PIPELINE_WORKSPACE_ROOT="${PIPELINE_WORKSPACE_ROOT:-/app}"
export PIPELINE_ROOT="${PIPELINE_DATA_DIR}"
export PIPELINE_PYTHON="${PIPELINE_PYTHON:-python3}"
export DEFAULT_RESUME_PATH="${DEFAULT_RESUME_PATH:-/app/data/resumes/default/resume.pdf}"
export DIRECT_EXECUTION_MODE="${DIRECT_EXECUTION_MODE:-true}"
export DISPLAY="${DISPLAY:-:99}"
export PORT="${PORT:-3000}"
export PIPELINE_MODE=true
export PYTHONPATH=/app:/app/linkdin_automation:${PYTHONPATH:-}

# Ensure directories exist
mkdir -p "$PIPELINE_DATA_DIR"
mkdir -p "$BROWSER_PROFILE_DIR"
mkdir -p "$PIPELINE_BROWSER_PROFILE_DIR"
mkdir -p /app/data/debug
mkdir -p /app/data/resumes/default
mkdir -p "$LOG_DIR"
mkdir -p "$(dirname "$SQLITE_DB_PATH")"
mkdir -p "$(dirname "$DEFAULT_RESUME_PATH")"

# Start Xvfb
if ! pgrep Xvfb >/dev/null 2>&1; then
  echo "Starting Xvfb on display $DISPLAY..."
  Xvfb "$DISPLAY" -screen 0 "${XVFB_RESOLUTION:-1920x1080x24}" >/tmp/xvfb.log 2>&1 &
fi

# Print startup verification logs
echo "=== Start Verification Logs ==="
echo "NODE_VERSION: $(node --version 2>/dev/null || echo 'Unknown')"
echo "GLIBC_VERSION: $(ldd --version 2>&1 | head -n 1)"
echo "SQLITE_DB_PATH: ${SQLITE_DB_PATH}"
echo "PIPELINE_DATA_DIR: ${PIPELINE_DATA_DIR}"
echo "HEADLESS: ${HEADLESS}"
echo "WORKER_STARTED: true"
echo "WEB_STARTED: true"
echo "=============================="

# Start Python queue worker in background
echo "Starting Python background queue worker..."
python3 worker.py &

# Start LinkedIn Manual Login Helper
echo "Starting Playwright Manual Login Helper..."
mkdir -p "/opt/render/project/src/browser-profile"
PLAYWRIGHT_USER_DATA_DIR="/opt/render/project/src/browser-profile" HEADLESS=false node pipeline/manual_linkedin_login.js &

# Start Next.js App
echo "Starting Next.js App on port $PORT..."
exec npm --prefix "/app/sendemailwith-code/email-automation-nodejs" start
