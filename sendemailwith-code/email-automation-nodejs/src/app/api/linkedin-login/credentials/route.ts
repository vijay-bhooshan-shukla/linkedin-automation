import { NextResponse } from 'next/server';
import { appendPipelineLog } from '@/lib/pipeline';
import { safeProxyRequest } from '@/lib/linkedin-login';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const runId = typeof body.runId === 'string' ? body.runId.trim() : '';
  const username = typeof body.username === 'string' ? body.username : (typeof body.email === 'string' ? body.email : '');
  const password = typeof body.password === 'string' ? body.password : '';

  console.log(`[Next.js API] /api/linkedin-login/credentials called. runId=${runId}, username=${username}`);
  const helperPath = '/credentials';
  console.log(`[Next.js API] Proxying to helper: ${helperPath}`);

  const result = await safeProxyRequest(helperPath, 'POST', {
    username,
    password,
    runId,
  });

  if (result.ok && runId) {
    await appendPipelineLog(runId, 'info', 'LOGIN_SUBMIT_CLICKED');
    if (result.status === 'LOGIN_CHALLENGE_REQUIRED') {
      await appendPipelineLog(runId, 'warning', 'LOGIN_CHALLENGE_REQUIRED');
    }
  }

  return NextResponse.json(result);
}
