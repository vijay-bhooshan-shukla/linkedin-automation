import { NextResponse } from 'next/server';
import { appendPipelineLog } from '@/lib/pipeline';
import { safeProxyRequest } from '@/lib/linkedin-login';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const runId = typeof body.runId === 'string' ? body.runId.trim() : '';
  const code = typeof body.code === 'string' ? body.code : '';

  console.log(`[Next.js API] submit-code endpoint called. runId=${runId}, code=${code}`);

  const result = await safeProxyRequest('/submit-code', 'POST', { code, runId });

  if (result.ok && runId) {
    await appendPipelineLog(runId, 'info', 'CODE_SUBMITTED');
    if (result.status === 'LOGIN_SUCCESS') {
      await appendPipelineLog(runId, 'info', 'LOGIN_SUCCESS');
    } else if (result.status === 'LOGIN_CHALLENGE_REQUIRED') {
      await appendPipelineLog(runId, 'warning', 'LOGIN_CHALLENGE_REQUIRED');
    }
  }

  console.log(`[Next.js API] submit-code endpoint returning: ${JSON.stringify(result)}`);
  return NextResponse.json(result);
}
