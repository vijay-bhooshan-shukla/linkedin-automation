import { NextResponse } from 'next/server';
import { appendPipelineLog, updatePipelineRunStatus } from '@/lib/pipeline';
import { safeProxyRequest } from '@/lib/linkedin-login';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const runId = typeof body.runId === 'string' ? body.runId.trim() : '';

  console.log(`[Next.js API] /api/linkedin-login/start-automation-run called. runId=${runId}`);
  
  if (!runId) {
    return NextResponse.json({ ok: false, error: 'runId is required' }, { status: 400 });
  }

  await updatePipelineRunStatus(runId, 'linkedin_running', 'Starting Playwright job application loop...');
  await appendPipelineLog(runId, 'info', 'STARTING_JOB_APPLY');

  const result = await safeProxyRequest('/start-automation-run', 'POST', { runId }, 600000); // 10 minutes timeout since job apply takes a while

  return NextResponse.json(result);
}
