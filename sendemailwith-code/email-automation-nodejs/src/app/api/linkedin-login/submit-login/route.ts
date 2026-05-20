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

  console.log(`[Next.js API] submit-login endpoint called. runId=${runId}, username=${username}`);

  const result = await safeProxyRequest('/submit-login', 'POST', {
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

  console.log(`[Next.js API] submit-login endpoint returning: ${JSON.stringify(result)}`);
  return NextResponse.json(result);
}
