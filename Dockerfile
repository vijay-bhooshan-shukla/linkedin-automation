FROM node:20-bookworm-slim

ENV NEXT_TELEMETRY_DISABLED=1 \
    NODE_ENV=production \
    PIPELINE_WORKSPACE_ROOT=/app \
    PIPELINE_ROOT=/app/data/pipeline \
    PIPELINE_PYTHON=python3 \
    PIPELINE_CHROME_BINARY=/usr/bin/chromium \
    PIPELINE_CHROMEDRIVER=/usr/bin/chromedriver \
    HEADLESS=true \
    NODE_OPTIONS="--max-old-space-size=320" \
    PIPELINE_CHROME_HEADLESS=true \
    DEFAULT_RESUME_PATH=/app/data/resumes/default/resume.pdf \
    BROWSER_PROFILE_DIR=/app/data/chrome/linkedin-profile \
    MANUAL_LOGIN_HELPER_URL=http://127.0.0.1:8765 \
    DISPLAY=:99 \
    PORT=3000

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
      python3 \
      python3-pip \
      python3-venv \
      python3-setuptools \
      make \
      g++ \
      pkg-config \
      sqlite3 \
      libsqlite3-dev \
      ca-certificates \
      curl \
      bash \
      xvfb \
      chromium \
      chromium-driver \
      fonts-liberation \
      libasound2 \
      libatk-bridge2.0-0 \
      libatk1.0-0 \
      libcups2 \
      libdbus-1-3 \
      libdrm2 \
      libgbm1 \
      libgtk-3-0 \
      libnss3 \
      libu2f-udev \
      libxcomposite1 \
      libxdamage1 \
      libxfixes3 \
      libxkbcommon0 \
      libxrandr2 \
      libx11-6 \
      libxext6 \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt /app/requirements.txt
RUN python3 -m pip install --break-system-packages --no-cache-dir -r /app/requirements.txt

COPY . /app

WORKDIR /app/sendemailwith-code/email-automation-nodejs
RUN rm -rf node_modules \
    && npm ci --include=dev \
    && npm rebuild sqlite3 --build-from-source \
    && npx playwright install chromium \
    && npx playwright install-deps chromium \
    && npm run build \
    && npm prune --omit=dev

WORKDIR /app
RUN chmod +x /app/scripts/start-saas.sh /app/scripts/start-worker.sh \
    && mkdir -p /app/data/pipeline /app/data/chrome/linkedin-profile /app/data/debug /app/data/resumes/default \
    && ln -sf /usr/bin/chromium /usr/bin/google-chrome

EXPOSE 3000

CMD ["/app/scripts/start-saas.sh"]
