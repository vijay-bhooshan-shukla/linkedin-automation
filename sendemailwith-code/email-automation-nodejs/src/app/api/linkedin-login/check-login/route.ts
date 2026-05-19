import { NextResponse } from 'next/server';
import { appendPipelineLog, updatePipelineRunStatus } from '@/lib/pipeline';
import { postManualLoginJson } from '@/lib/linkedin-login';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => ({}));
    const runId = typeof body.runId === 'string' ? body.runId.trim() : '';
    const result = await postManualLoginJson<Record<string, unknown>>('/check-login', {
      runId,
      releaseOnSuccess: true,
    });

    if (runId) {
      await appendPipelineLog(runId, 'info', 'USER_CLICKED_COMPLETED_LOGIN');
      if (result.status === 'LOGIN_SUCCESS') {
        await appendPipelineLog(runId, 'info', 'LOGIN_SUCCESS');
        await appendPipelineLog(runId, 'info', 'CONTINUING_JOB_APPLY');
        await updatePipelineRunStatus(runId, 'queued', 'LOGIN_SUCCESS. CONTINUING_JOB_APPLY');
      } else if (result.status === 'LOGIN_CHALLENGE_REQUIRED') {
        await appendPipelineLog(runId, 'warning', 'LOGIN_CHALLENGE_REQUIRED');
        await updatePipelineRunStatus(runId, 'waiting_login', 'LOGIN_CHALLENGE_REQUIRED');
      } else {
        await appendPipelineLog(runId, 'info', 'LOGIN_REQUIRED');
        await updatePipelineRunStatus(runId, 'waiting_login', 'LinkedIn Manual Login Required');
      }
    }

    return NextResponse.json({ ok: true, ...result });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Failed to check LinkedIn login.';
    return NextResponse.json({ ok: false, error: message });
  }
}
