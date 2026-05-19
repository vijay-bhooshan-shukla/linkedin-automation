import { NextResponse } from 'next/server';
import { appendPipelineLog, updatePipelineRunStatus } from '@/lib/pipeline';
import { postManualLoginJson } from '@/lib/linkedin-login';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => ({}));
    const runId = typeof body.runId === 'string' ? body.runId.trim() : '';
    const result = await postManualLoginJson<Record<string, unknown>>('/cancel', { runId });

    if (runId) {
      await appendPipelineLog(runId, 'warning', 'MANUAL_LOGIN_CANCELLED');
      await updatePipelineRunStatus(runId, 'cancelled', 'Manual LinkedIn login was cancelled.');
    }

    return NextResponse.json(result);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Failed to cancel LinkedIn login.';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
