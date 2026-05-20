import { NextResponse } from 'next/server';
import { appendPipelineLog, updatePipelineRunStatus } from '@/lib/pipeline';
import { postManualLoginJson } from '@/lib/linkedin-login';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => ({}));
    const runId = typeof body.runId === 'string' ? body.runId.trim() : '';
    const result = await postManualLoginJson<Record<string, unknown>>('/start', { runId });

    if (runId) {
      await appendPipelineLog(runId, 'info', 'LOGIN_REQUIRED');
      await appendPipelineLog(runId, 'info', 'MANUAL_LOGIN_MODAL_OPENED');
      await updatePipelineRunStatus(runId, 'waiting_login', 'LinkedIn Manual Login Required');
    }

    return NextResponse.json({
      ok: true,
      ...result,
      screenshotUrl: `/api/linkedin-login/screenshot?runId=${encodeURIComponent(runId)}&t=${Date.now()}`,
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Failed to start LinkedIn manual login.';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
