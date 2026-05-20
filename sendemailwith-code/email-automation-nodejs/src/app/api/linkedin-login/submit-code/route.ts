import { NextResponse } from 'next/server';
import { appendPipelineLog } from '@/lib/pipeline';
import { postManualLoginJson } from '@/lib/linkedin-login';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => ({}));
    const runId = typeof body.runId === 'string' ? body.runId.trim() : '';
    const code = typeof body.code === 'string' ? body.code : '';

    const result = await postManualLoginJson<Record<string, unknown>>('/submit-code', {
      code,
      runId,
    });

    if (runId) {
      await appendPipelineLog(runId, 'info', 'CODE_SUBMITTED');
      if (result.status === 'LOGIN_SUCCESS') {
        await appendPipelineLog(runId, 'info', 'LOGIN_SUCCESS');
      } else if (result.status === 'LOGIN_CHALLENGE_REQUIRED') {
        await appendPipelineLog(runId, 'warning', 'LOGIN_CHALLENGE_REQUIRED');
      }
    }

    return NextResponse.json({ ok: true, ...result });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Failed to submit verification code.';
    return NextResponse.json({ ok: false, error: message });
  }
}
