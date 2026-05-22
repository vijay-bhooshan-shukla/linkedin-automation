# Railway SaaS Deployment

This project should run as a persistent Docker service for LinkedIn automation. Vercel can host the dashboard, but it cannot reliably run long browser sessions. The Railway Docker deployment below serves the dashboard and runs Python plus Playwright Chromium from one Linux container.

## Recommended Host

Use Railway with the included `Dockerfile` and `railway.json`.

Recommended service resources:

- 2 vCPU minimum
- 2 GB RAM minimum
- A persistent Railway volume mounted at `/app/browser-profile` for LinkedIn session data

This repo includes `railway.json` for Railway config-as-code. `render.yaml` has been removed.

## Railway Variables

Set these in the Railway service:

```text
LINKEDIN_EMAIL=
LINKEDIN_PASSWORD=
PLAYWRIGHT_USER_DATA_DIR=/app/browser-profile
HEADLESS=true
NODE_ENV=production
PORT=3000
NODE_OPTIONS=--max-old-space-size=512
```

Optional but commonly needed:

```text
PIPELINE_LINKEDIN_USERNAME=
PIPELINE_LINKEDIN_PASSWORD=
ROCKETREACH_API_KEY=
SMTP_USER=
SMTP_PASSWORD=
SMTP_FROM=
```

## Deploy

```bash
git clone <your-repo-url> rocketflow
cd rocketflow
railway link
railway up
```

Open:

```text
https://<your-railway-domain>
```

Railway will build from `Dockerfile` and start `/app/scripts/start-saas.sh`.

## Runtime Notes

- No ngrok is required.
- No local laptop process is required.
- Pipeline state is stored under `/app/data/pipeline`.
- Playwright persistent session data is stored under `/app/browser-profile`.
- Attach a Railway volume at `/app/browser-profile` if you want LinkedIn cookies/session data to survive redeploys.
- The dashboard starts automation by calling the same server's `/api/pipeline/start` endpoint.
- Browser screenshots are refreshed manually from the login UI; screenshot polling is disabled by default to save memory.

## Logs

```bash
railway logs
railway shell
```

Inside the container:

```bash
ls -la /app/data/pipeline
ls -la /app/browser-profile
```

## Upgrade

```bash
git pull
railway up
```

## Important

LinkedIn automation may trigger account verification, OTP, CAPTCHA, or bot-detection checks. Do not bypass these checks. Use the manual login panel to fill credentials, submit login, enter verification codes, and check login status; the user must manually complete OTP/CAPTCHA if LinkedIn asks.
