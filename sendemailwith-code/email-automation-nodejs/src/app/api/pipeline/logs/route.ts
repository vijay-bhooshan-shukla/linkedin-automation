import { NextResponse } from 'next/server';
import { getLatestLogs } from '@/lib/pipeline';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const runId = searchParams.get('runId');

    if (!runId) {
      return NextResponse.json({ error: 'runId is required' }, { status: 400 });
    }

    const logs = await getLatestLogs(runId, 100);
    return NextResponse.json({ logs: logs.join('\n') || 'No logs available yet.' });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Failed to load logs.';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
