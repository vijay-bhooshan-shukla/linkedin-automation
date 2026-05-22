#!/usr/bin/env sh
set -eu

# Print verification logs
echo "=== Start Verification Logs ==="
echo "NODE_VERSION: $(node --version 2>/dev/null || echo 'Unknown')"
echo "GLIBC_VERSION: $(ldd --version 2>&1 | head -n 1)"
echo "SQLITE_DB_PATH: ${SQLITE_DB_PATH:-/app/data/app.db}"
echo "PIPELINE_DATA_DIR: ${PIPELINE_DATA_DIR:-/app/data/pipeline}"
echo "BROWSER_PROFILE_DIR: ${BROWSER_PROFILE_DIR:-/app/browser-profile}"
echo "DEFAULT_RESUME_PATH: ${DEFAULT_RESUME_PATH:-/app/data/resumes/default/resume.pdf}"
echo "LOG_DIR: ${LOG_DIR:-/app/data/logs}"
echo "HEADLESS: ${HEADLESS:-true}"
echo "WORKER_STARTED: true"
echo "=============================="

# Ensure directories exist
mkdir -p "${PIPELINE_DATA_DIR:-/app/data/pipeline}"
mkdir -p "${PLAYWRIGHT_USER_DATA_DIR:-/app/browser-profile}"
mkdir -p "${BROWSER_PROFILE_DIR:-/app/browser-profile}"
mkdir -p "${LOG_DIR:-/app/data/logs}"
mkdir -p "$(dirname ${SQLITE_DB_PATH:-/app/data/app.db})"
mkdir -p "$(dirname ${DEFAULT_RESUME_PATH:-/app/data/resumes/default/resume.pdf})"

export DEFAULT_RESUME_PATH="${DEFAULT_RESUME_PATH:-/app/data/resumes/default/resume.pdf}"
echo "Launching Python background worker..."
exec python3 worker.py
