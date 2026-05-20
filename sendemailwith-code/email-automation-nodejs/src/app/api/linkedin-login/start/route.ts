import { NextResponse } from 'next/server';
import { appendPipelineLog, updatePipelineRunStatus } from '@/lib/pipeline';
import { safeProxyRequest } from '@/lib/linkedin-login';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const runId = typeof body.runId === 'string' ? body.runId.trim() : '';

  console.log(`[Next.js API] start endpoint called. runId=${runId}`);

  const result = await safeProxyRequest('/start', 'POST', { runId });

  if (result.ok && runId) {
    await appendPipelineLog(runId, 'info', 'LOGIN_REQUIRED');
    await appendPipelineLog(runId, 'info', 'MANUAL_LOGIN_MODAL_OPENED');
    await updatePipelineRunStatus(runId, 'waiting_login', 'LinkedIn Manual Login Required');
  }

  if (result.ok) {
    result.screenshotUrl = `/api/linkedin-login/screenshot?runId=${encodeURIComponent(runId)}&t=${Date.now()}`;
  }

  console.log(`[Next.js API] start endpoint returning: ${JSON.stringify(result)}`);
  return NextResponse.json(result);
}
