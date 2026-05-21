import { NextResponse } from 'next/server';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs/promises';
import os from 'node:os';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => ({}));
    const cookiesVal = body?.cookies;

    if (!cookiesVal) {
      return NextResponse.json({ error: 'Cookies are required' }, { status: 400 });
    }

    // Parse cookies JSON if it's a string, or stringify if it's an object/array
    let cookiesStr = '';
    if (typeof cookiesVal === 'string') {
      cookiesStr = cookiesVal.trim();
    } else {
      cookiesStr = JSON.stringify(cookiesVal);
    }

    // Try parsing to validate it's JSON
    try {
      JSON.parse(cookiesStr);
    } catch {
      return NextResponse.json({ error: 'Invalid JSON format for cookies' }, { status: 400 });
    }

    const workspaceRoot = path.resolve(process.cwd(), '..', '..');
    const pythonBin = process.env.PIPELINE_PYTHON?.trim() || 'python3';
    const helperPath = path.join(workspaceRoot, 'pipeline', 'login_helper.py');

    // Save cookies to temp file
    const profileDir = process.env.BROWSER_PROFILE_DIR || (os.platform() === 'win32' ? path.join(os.tmpdir(), 'chrome-profile') : '/tmp/chrome-profile');
    await fs.mkdir(profileDir, { recursive: true });
    const tempCookiesPath = path.join(profileDir, 'temp_cookies.json');
    await fs.writeFile(tempCookiesPath, cookiesStr, 'utf8');

    console.log(`[API] Saved temp cookies file at ${tempCookiesPath}. Running login cookies importer helper.`);
    const result = spawnSync(pythonBin, [helperPath, 'cookies'], {
      cwd: workspaceRoot,
      encoding: 'utf8',
      timeout: 45000,
    });

    // Clean up temp file
    try {
      await fs.unlink(tempCookiesPath);
    } catch (e) {
      console.warn(`[API] Failed to clean up temp cookies file:`, e);
    }

    const stdout = result.stdout || '';
    const stderr = result.stderr || '';
    
    let status = 'LOGIN_REQUIRED';
    let currentUrl = '';
    let pageTitle = '';

    for (const line of stdout.split('\n')) {
      const trimmed = line.trim();
      if (trimmed.startsWith('LOGIN_STATUS:')) {
        status = trimmed.substring('LOGIN_STATUS:'.length).trim();
      } else if (trimmed.startsWith('CURRENT_URL:')) {
        currentUrl = trimmed.substring('CURRENT_URL:'.length).trim();
      } else if (trimmed.startsWith('PAGE_TITLE:')) {
        pageTitle = trimmed.substring('PAGE_TITLE:'.length).trim();
      }
    }

    console.log(`[API] Cookie import result: status=${status}, url=${currentUrl}`);

    return NextResponse.json({
      status,
      currentUrl,
      pageTitle,
      stdout,
      stderr,
      code: result.status,
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Failed to import LinkedIn cookies';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
