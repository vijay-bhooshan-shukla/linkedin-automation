import { NextResponse } from 'next/server';
import { appendPipelineLog } from '@/lib/pipeline';
import { safeProxyRequest } from '@/lib/linkedin-login';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const runId = typeof body.runId === 'string' ? body.runId.trim() : '';
  const code = typeof body.code === 'string' ? body.code : '';

  console.log(`[Next.js API] /api/linkedin-login/submit-code called. runId=${runId}, code=${code}`);
  console.log(`[Next.js API] Proxying to helper: /submit-code`);

  const result = await safeProxyRequest('/submit-code', 'POST', { code, runId }, 120000);

  if (result.ok && runId) {
    console.log(`[Next.js API] Code submission successful. Result status: ${result.status}`);
    await appendPipelineLog(runId, 'info', 'CODE_SUBMITTED');
    if (result.status === 'LOGIN_SUCCESS') {
      console.log(`[Next.js API] 2FA Login success for runId=${runId}`);
      await appendPipelineLog(runId, 'info', 'LOGIN_SUCCESS');
    } else if (result.status === 'LOGIN_CHALLENGE_REQUIRED') {
      console.log(`[Next.js API] Additional challenge required for runId=${runId}`);
      await appendPipelineLog(runId, 'warning', 'LOGIN_CHALLENGE_REQUIRED');
    }
  } else if (!result.ok) {
    console.error(`[Next.js API] Code submission failed: ${result.error || 'Unknown error'}`);
  }

  console.log(`[Next.js API] /api/linkedin-login/submit-code returning status=${result.ok ? 'OK' : 'FAILED'}`);
  return NextResponse.json(result);
}
