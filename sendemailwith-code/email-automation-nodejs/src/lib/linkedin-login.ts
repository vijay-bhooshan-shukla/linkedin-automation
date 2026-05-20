import 'server-only';

import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';

type ManualLoginPayload = Record<string, unknown>;

let helperProcess: ChildProcess | null = null;

const WORKSPACE_ROOT = process.env.PIPELINE_WORKSPACE_ROOT?.trim()
  ? path.resolve(process.env.PIPELINE_WORKSPACE_ROOT)
  : path.resolve(process.cwd(), '..', '..');
const PYTHON_BIN = process.env.PIPELINE_PYTHON?.trim() || (os.platform() === 'win32' ? 'python' : 'python3');
const HELPER_PORT = Number(process.env.LINKEDIN_LOGIN_HELPER_PORT || 8765);
const HELPER_BASE_URL = `http://127.0.0.1:${HELPER_PORT}`;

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
    const response = await fetchWithTimeout(helperUrl('/health'), { cache: 'no-store' }, 500);
    return response.ok;
  } catch {
    return false;
  }
}

export async function ensureManualLoginHelper(): Promise<void> {
  // 1. First poll to see if helper (started on boot by start-saas.sh) is healthy or booting
  const checkStartedAt = Date.now();
  while (Date.now() - checkStartedAt < 5000) {
    if (await helperIsHealthy()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }

  // 2. If already spawned by Node, wait for it or kill it
  if (helperProcess && helperProcess.exitCode === null) {
    const startedAt = Date.now();
    while (Date.now() - startedAt < 5000) {
      if (await helperIsHealthy()) {
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    helperProcess.kill();
  }

  console.log('[linkedin-login] Helper not found. Spawning manual login helper in background...');
  helperProcess = spawn(PYTHON_BIN, ['-m', 'pipeline.manual_linkedin_login'], {
    cwd: WORKSPACE_ROOT,
    env: {
      ...process.env,
      PYTHONUNBUFFERED: '1',
      PYTHONPATH: WORKSPACE_ROOT,
      BROWSER_PROFILE_DIR: process.env.BROWSER_PROFILE_DIR?.trim() || '/tmp/chrome-profile',
      LINKEDIN_LOGIN_HELPER_PORT: String(HELPER_PORT),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: os.platform() === 'win32',
  });

  helperProcess.stdout?.on('data', (chunk: Buffer) => {
    console.log(`[linkedin-login-helper] ${chunk.toString().trimEnd()}`);
  });
  helperProcess.stderr?.on('data', (chunk: Buffer) => {
    console.error(`[linkedin-login-helper] ${chunk.toString().trimEnd()}`);
  });
  helperProcess.on('exit', () => {
    helperProcess = null;
  });

  const startedAt = Date.now();
  while (Date.now() - startedAt < 15_000) {
    if (await helperIsHealthy()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }

  throw new Error('LinkedIn manual login helper did not start.');
}

export async function postManualLoginJson<T>(pathname: string, payload: ManualLoginPayload = {}): Promise<T> {
  await ensureManualLoginHelper();
  const response = await fetch(helperUrl(pathname), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    cache: 'no-store',
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(typeof data.error === 'string' ? data.error : 'LinkedIn manual login helper failed.');
  }
  return data as T;
}

export async function getManualLoginScreenshot(): Promise<{ data: Buffer; contentType: string }> {
  await ensureManualLoginHelper();
  const response = await fetch(helperUrl('/screenshot'), { cache: 'no-store' });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(typeof data.error === 'string' ? data.error : 'Failed to capture LinkedIn screenshot.');
  }
  const contentType = response.headers.get('content-type') || 'image/png';
  const data = Buffer.from(await response.arrayBuffer());
  return { data, contentType };
}

export async function getManualLoginStatus<T>(): Promise<T> {
  await ensureManualLoginHelper();
  const response = await fetch(helperUrl('/status'), {
    method: 'GET',
    cache: 'no-store',
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(typeof data.error === 'string' ? data.error : 'LinkedIn manual login helper failed.');
  }
  return data as T;
}

export async function getManualLoginValidateSession<T>(): Promise<T> {
  await ensureManualLoginHelper();
  const response = await fetch(helperUrl('/validate-session'), {
    method: 'GET',
    cache: 'no-store',
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(typeof data.error === 'string' ? data.error : 'LinkedIn manual login helper failed.');
  }
  return data as T;
}

