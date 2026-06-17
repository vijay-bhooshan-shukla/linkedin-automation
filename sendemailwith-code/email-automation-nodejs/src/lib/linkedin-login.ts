import 'server-only';

import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';

let helperProcess: ChildProcess | null = null;
let helperStartingPromise: Promise<void> | null = null;
const globalForLinkedInLogin = globalThis as typeof globalThis & {
  __rocketflowLinkedInShutdownHandlersInstalled?: boolean;
};

const WORKSPACE_ROOT = process.env.PIPELINE_WORKSPACE_ROOT?.trim()
  ? path.resolve(process.env.PIPELINE_WORKSPACE_ROOT)
  : path.resolve(process.cwd(), '..', '..');
const HELPER_PORT = Number(process.env.LINKEDIN_LOGIN_HELPER_PORT || 8765);
const HELPER_BASE_URL = `http://127.0.0.1:${HELPER_PORT}`;
const DEFAULT_PLAYWRIGHT_USER_DATA_DIR = os.platform() === 'linux'
  ? '/app/browser-profile'
  : path.join(WORKSPACE_ROOT, 'browser-profile');

function helperUrl(pathname: string) {
  return `${HELPER_BASE_URL}${pathname}`;
}

async function fetchWithTimeout(url: string, init: RequestInit = {}, timeoutMs = 1000) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
}

async function helperIsHealthy(): Promise<boolean> {
  try {
    const response = await fetchWithTimeout(helperUrl('/health'), { cache: 'no-store' }, 2000);
    return response.ok;
  } catch {
    return false;
  }
}

function stopHelperProcess() {
  if (helperProcess && helperProcess.exitCode === null) {
    helperProcess.kill();
  }
  helperProcess = null;
}

if (!globalForLinkedInLogin.__rocketflowLinkedInShutdownHandlersInstalled) {
  globalForLinkedInLogin.__rocketflowLinkedInShutdownHandlersInstalled = true;
  process.once('SIGTERM', () => {
    stopHelperProcess();
    process.exit(0);
  });
  process.once('SIGINT', () => {
    stopHelperProcess();
    process.exit(0);
  });
}

export async function ensureManualLoginHelper(): Promise<void> {
  // 1. Pre-spawn polling: Poll /health for up to 10 seconds to see if helper is already booting/running
  const prePollStart = Date.now();
  while (Date.now() - prePollStart < 10_000) {
    if (await helperIsHealthy()) {
      console.log('[linkedin-login] Helper health OK');
      console.log('[linkedin-login] Helper ready');
      return;
    }
    // Check if helper started spawning in another request during our pre-poll loop
    if (helperStartingPromise) {
      console.log('[linkedin-login] Helper already starting, waiting');
      await helperStartingPromise;
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }

  // 2. If already starting, wait for the existing startup instead of spawning again
  if (helperStartingPromise) {
    console.log('[linkedin-login] Helper already starting, waiting');
    await helperStartingPromise;
    return;
  }

  // 3. Spawns helper and polls for health up to 90 seconds
  helperStartingPromise = (async () => {
    try {
      if (helperProcess && helperProcess.exitCode === null) {
        helperProcess.kill();
        helperProcess = null;
      }

      console.log('[linkedin-login] Helper spawn requested');
      console.log('[linkedin-login] Helper not found. Spawning manual login helper in background...');

      const helperScript = path.join(WORKSPACE_ROOT, 'pipeline', 'manual_linkedin_login.js');
      helperProcess = spawn(process.execPath, [helperScript], {
        cwd: WORKSPACE_ROOT,
        env: {
          ...process.env,
          NODE_OPTIONS: '--max-old-space-size=64',
          NODE_PATH: [
            path.join(process.cwd(), 'node_modules'),
            path.join(WORKSPACE_ROOT, 'sendemailwith-code', 'email-automation-nodejs', 'node_modules'),
            process.env.NODE_PATH || ''
          ].filter(Boolean).join(path.delimiter),
          PLAYWRIGHT_USER_DATA_DIR: process.env.PLAYWRIGHT_USER_DATA_DIR?.trim() || DEFAULT_PLAYWRIGHT_USER_DATA_DIR,
          BROWSER_PROFILE_DIR: process.env.BROWSER_PROFILE_DIR?.trim() || process.env.PLAYWRIGHT_USER_DATA_DIR?.trim() || DEFAULT_PLAYWRIGHT_USER_DATA_DIR,
          HEADLESS: process.env.HEADLESS === 'false' ? 'false' : 'true',
          PIPELINE_CHROME_HEADLESS: process.env.PIPELINE_CHROME_HEADLESS === 'false' ? 'false' : 'true',
          LINKEDIN_LOGIN_HELPER_PORT: String(HELPER_PORT),
        },
        stdio: ['ignore', 'pipe', 'pipe'],
        shell: false,
        windowsHide: true,
      });

      helperProcess.stdout?.on('data', (chunk: Buffer) => {
        const text = chunk.toString().trimEnd();
        console.log(`[linkedin-login-helper] ${text}`);
        if (text.includes('Browser is ready') || text.includes('Server is running')) {
          console.log('[linkedin-login] Playwright browser ready');
        }
      });

      helperProcess.stderr?.on('data', (chunk: Buffer) => {
        console.error(`[linkedin-login-helper] ${chunk.toString().trimEnd()}`);
      });

      helperProcess.on('exit', () => {
        helperProcess = null;
      });

      // Poll /health up to 90 seconds (every 1 second)
      const startedAt = Date.now();
      let healthy = false;
      while (Date.now() - startedAt < 90_000) {
        if (await helperIsHealthy()) {
          healthy = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }

      if (!healthy) {
        throw new Error('LinkedIn manual login helper did not start within 90 seconds.');
      }

      console.log('[linkedin-login] Helper health OK');
      console.log('[linkedin-login] Helper ready');
    } finally {
      helperStartingPromise = null;
    }
  })();

  await helperStartingPromise;
}

export type SafeProxyResponse = {
  ok: boolean;
  status: string;
  error?: string;
  helperUrl?: string;
  helperStatus?: number;
  helperBodyPreview?: string;
  [key: string]: unknown;
};

export async function safeProxyRequest(
  pathname: string,
  method: 'GET' | 'POST',
  body?: Record<string, unknown>,
  timeoutMs = 60000,
  runId?: string
): Promise<SafeProxyResponse> {
  const finalRunId = runId || (body?.runId as string | undefined) || '';
  const urlObj = new URL(helperUrl(pathname));
  if (finalRunId) {
    urlObj.searchParams.set('runId', finalRunId);
  }
  const url = urlObj.toString();
  
  const emailPresent = !!(body?.email || body?.username || body?.linkedinEmail);
  const passwordPresent = !!(body?.password || body?.linkedinPassword);

  console.log(`[Next.js API Proxy] ${method} ${pathname} called.`);
  console.log(`[Next.js API Proxy] FULL_HELPER_URL: ${url}`);
  console.log(`[Next.js API Proxy] Payload Info: emailPresent=${emailPresent} passwordPresent=${passwordPresent}`);

  try {
    await ensureManualLoginHelper();
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    console.error(`[Next.js API Proxy] Playwright helper spawn failed: ${errorMsg}`);
    return {
      ok: false,
      status: 'HELPER_PROXY_FAILED',
      error: 'Playwright manual login helper unavailable',
      details: `Failed to ensure helper is running: ${errorMsg}`,
      helperUrl: url,
    };
  }

  console.log('[linkedin-login] Forwarding request to helper');

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(url, {
      method,
      headers: method === 'POST' ? { 
        'Content-Type': 'application/json',
        'Accept': 'application/json'
      } : {
        'Accept': 'application/json'
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
      cache: 'no-store',
    });

    clearTimeout(timeoutId);

    console.log(`[Next.js API Proxy] helper response status: ${response.status}`);
    const contentType = response.headers.get('content-type') || '';
    console.log(`[Next.js API Proxy] helper response content-type: ${contentType}`);

    const responseText = await response.text();
    const bodyPreview = responseText.substring(0, 500);

    if (!contentType.toLowerCase().includes('application/json')) {
      console.error(`[Next.js API Proxy] Error: Helper returned non-JSON or error status. Preview: ${bodyPreview}`);
      return {
        ok: false,
        status: 'HELPER_PROXY_FAILED',
        error: `Helper returned status ${response.status} with non-JSON content`,
        helperUrl: url,
        helperStatus: response.status,
        helperBodyPreview: bodyPreview,
      };
    }

    try {
      const resultJson = JSON.parse(responseText) as Record<string, unknown>;
      console.log(`[Next.js API Proxy] Successfully parsed JSON response from helper`);
      const helperPayloadOk = typeof resultJson.ok === 'boolean' ? resultJson.ok : true;
      const status = typeof resultJson.status === 'string'
        ? resultJson.status
        : response.ok ? 'HELPER_OK' : 'HELPER_ERROR';
      return {
        ...resultJson,
        ok: response.ok && helperPayloadOk,
        status,
        helperStatus: response.status,
      };
    } catch (parseErr: unknown) {
      console.error(`[Next.js API Proxy] JSON parse error: ${parseErr}`);
      return {
        ok: false,
        status: 'HELPER_PROXY_FAILED',
        error: 'Failed to parse helper JSON response',
        helperUrl: url,
        helperStatus: response.status,
        helperBodyPreview: bodyPreview,
        details: parseErr instanceof Error ? parseErr.message : String(parseErr),
      };
    }
  } catch (error: unknown) {
    clearTimeout(timeoutId);

    if (error instanceof Error && error.name === 'AbortError') {
      console.error(`[Next.js API Proxy] Request to helper timed out after ${timeoutMs}ms.`);
      return {
        ok: false,
        status: 'HELPER_PROXY_FAILED',
        error: `Playwright manual login helper timed out after ${timeoutMs}ms`,
        helperUrl: url,
      };
    }

    const message = error instanceof Error ? error.message : String(error);
    console.error(`[Next.js API Proxy] Error during helper communication: ${message}`);
    return {
      ok: false,
      status: 'HELPER_PROXY_FAILED',
      error: `Error communicating with helper: ${message}`,
      helperUrl: url,
    };
  }
}

export async function postManualLoginJson<T = unknown>(
  pathname: string,
  body?: Record<string, unknown>,
  timeoutMs = 60000
): Promise<T> {
  const result = await safeProxyRequest(pathname, 'POST', body, timeoutMs);
  return result as T;
}

export async function getManualLoginScreenshot(runId: string): Promise<{ data: Buffer; contentType: string }> {
  await ensureManualLoginHelper();
  console.log('[linkedin-login] Forwarding request to helper');
  const url = helperUrl(`/screenshot?runId=${encodeURIComponent(runId)}`);
  const response = await fetch(url, { cache: 'no-store' });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(typeof data.error === 'string' ? data.error : 'Failed to capture LinkedIn screenshot.');
  }
  const contentType = response.headers.get('content-type') || 'image/png';
  const data = Buffer.from(await response.arrayBuffer());
  return { data, contentType };
}
