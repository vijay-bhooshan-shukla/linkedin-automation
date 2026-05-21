#!/usr/bin/env sh
set -eu

# Print verification logs
echo "=== Start Verification Logs ==="
echo "NODE_VERSION: $(node --version 2>/dev/null || echo 'Unknown')"
echo "GLIBC_VERSION: $(ldd --version 2>&1 | head -n 1)"
echo "SQLITE_DB_PATH: ${SQLITE_DB_PATH:-/data/app.db}"
echo "PIPELINE_DATA_DIR: ${PIPELINE_DATA_DIR:-/data/pipeline}"
echo "BROWSER_PROFILE_DIR: ${BROWSER_PROFILE_DIR:-/data/browser-profile}"
echo "DEFAULT_RESUME_PATH: ${DEFAULT_RESUME_PATH:-/app/data/resumes/default/resume.pdf}"
echo "LOG_DIR: ${LOG_DIR:-/data/logs}"
echo "HEADLESS: ${HEADLESS:-true}"
echo "WORKER_STARTED: true"
echo "=============================="

# Ensure directories exist
mkdir -p "${PIPELINE_DATA_DIR:-/data/pipeline}"
mkdir -p "${BROWSER_PROFILE_DIR:-/data/browser-profile}"
mkdir -p "${LOG_DIR:-/data/logs}"
mkdir -p "$(dirname ${SQLITE_DB_PATH:-/data/app.db})"
mkdir -p "$(dirname ${DEFAULT_RESUME_PATH:-/app/data/resumes/default/resume.pdf})"

# Start Xvfb
if ! pgrep Xvfb >/dev/null 2>&1; then
  echo "Starting Xvfb on display :99..."
  Xvfb :99 -screen 0 1920x1080x24 >/tmp/xvfb.log 2>&1 &
fi

# Wait for Xvfb display to become available
echo "Waiting for Xvfb display to become available..."
for i in 1 2 3 4 5; do
  if [ -S "/tmp/.X11-unix/X99" ]; then
    echo "Xvfb is ready (socket found)."
    break
  fi
  sleep 1
done
sleep 1

export DISPLAY=:99
export DEFAULT_RESUME_PATH="${DEFAULT_RESUME_PATH:-/app/data/resumes/default/resume.pdf}"
echo "Launching Python background worker..."
exec python3 worker.py
