#!/usr/bin/env sh
set -eu

export PIPELINE_WORKSPACE_ROOT="${PIPELINE_WORKSPACE_ROOT:-/app}"
export PIPELINE_ROOT="${PIPELINE_ROOT:-/app/data/pipeline}"
export PIPELINE_PYTHON="${PIPELINE_PYTHON:-python3}"
export PIPELINE_DATA_DIR="${PIPELINE_DATA_DIR:-/app/data/pipeline}"
export DISPLAY="${DISPLAY:-:99}"

mkdir -p "$PIPELINE_DATA_DIR" /app/data/chrome /tmp/chrome-profile

if ! pgrep Xvfb >/dev/null 2>&1; then
  echo "Starting Xvfb..."
  Xvfb "$DISPLAY" -screen 0 "${XVFB_RESOLUTION:-1920x1080x24}" >/tmp/xvfb.log 2>&1 &
fi

echo "Starting Pipeline Background Worker..."
exec python3 -m pipeline.launch --no-ui
