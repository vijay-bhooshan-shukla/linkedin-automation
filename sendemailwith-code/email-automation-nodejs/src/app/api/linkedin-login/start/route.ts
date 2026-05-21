import { NextResponse } from 'next/server';
import { appendPipelineLog, updatePipelineRunStatus } from '@/lib/pipeline';
import { safeProxyRequest } from '@/lib/linkedin-login';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const runId = typeof body.runId === 'string' ? body.runId.trim() : '';
  const email = (typeof body.email === 'string' ? body.email : (typeof body.linkedinEmail === 'string' ? body.linkedinEmail : '')).trim();
  const password = (typeof body.password === 'string' ? body.password : (typeof body.linkedinPassword === 'string' ? body.linkedinPassword : '')).trim();

  console.log(`Payload Info: emailPresent=${!!email} passwordPresent=${!!password}`);

  if (!email || !password) {
    return NextResponse.json(
      { ok: false, error: 'Missing email/password. Cannot submit LinkedIn login.' },
      { status: 400 }
    );
  }

  console.log(`[Next.js API] /api/linkedin-login/start called. runId=${runId}`);
  console.log(`[Next.js API] Proxying to helper: /start`);

  const result = await safeProxyRequest('/start', 'POST', { runId, email, password });

  if (result.ok && runId) {
    console.log(`[Next.js API] Start login successful for runId=${runId}. Updating status.`);
    await appendPipelineLog(runId, 'info', 'LOGIN_REQUIRED');
    await appendPipelineLog(runId, 'info', 'MANUAL_LOGIN_MODAL_OPENED');
    await updatePipelineRunStatus(runId, 'waiting_login', 'LinkedIn Manual Login Required');
  } else if (!result.ok) {
    console.error(`[Next.js API] Start login failed: ${result.error || 'Unknown error'}`);
  }

  if (result.ok) {
    result.screenshotUrl = `/api/linkedin-login/screenshot?runId=${encodeURIComponent(runId)}&t=${Date.now()}`;
  }

  console.log(`[Next.js API] /api/linkedin-login/start returning status=${result.ok ? 'OK' : 'FAILED'}`);
  return NextResponse.json(result);
}
