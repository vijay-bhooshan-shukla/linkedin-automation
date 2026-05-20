import { NextResponse } from 'next/server';
import { appendPipelineLog } from '@/lib/pipeline';
import { safeProxyRequest } from '@/lib/linkedin-login';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const runId = typeof body.runId === 'string' ? body.runId.trim() : '';
  const username = typeof body.username === 'string' ? body.username : '';
  const password = typeof body.password === 'string' ? body.password : '';

  console.log(`[Next.js API] /api/linkedin-login/submit-login called. runId=${runId}, username=${username}`);
  console.log(`[Next.js API] Proxying to helper: /submit-login`);

  const result = await safeProxyRequest('/submit-login', 'POST', {
    username,
    password,
    runId,
  });

  if (result.ok && runId) {
    console.log(`[Next.js API] Submission successful. Result status: ${result.status}`);
    await appendPipelineLog(runId, 'info', 'LOGIN_SUBMIT_CLICKED');
    if (result.status === 'LOGIN_CHALLENGE_REQUIRED') {
      console.log(`[Next.js API] Challenge required for runId=${runId}`);
      await appendPipelineLog(runId, 'warning', 'LOGIN_CHALLENGE_REQUIRED');
    }
  } else if (!result.ok) {
    console.error(`[Next.js API] Submission failed: ${result.error || 'Unknown error'}`);
  }

  console.log(`[Next.js API] /api/linkedin-login/submit-login returning status=${result.ok ? 'OK' : 'FAILED'}`);
  return NextResponse.json(result);
}
