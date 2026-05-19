import { NextResponse } from 'next/server';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST() {
  try {
    const workspaceRoot = path.resolve(process.cwd(), '..', '..');
    const pythonBin = process.env.PIPELINE_PYTHON?.trim() || 'python3';
    const helperPath = path.join(workspaceRoot, 'pipeline', 'login_helper.py');

    console.log(`[API] Running login helper to attempt credentials login`);
    const result = spawnSync(pythonBin, [helperPath, 'login'], {
      cwd: workspaceRoot,
      encoding: 'utf8',
      timeout: 45000,
    });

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

    console.log(`[API] Credentials login helper result: status=${status}, url=${currentUrl}`);

    return NextResponse.json({
      status,
      currentUrl,
      pageTitle,
      stdout,
      stderr,
      code: result.status,
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Failed to trigger login setup';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
