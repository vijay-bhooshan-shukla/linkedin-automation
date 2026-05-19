import { NextResponse } from 'next/server';
import { appendPipelineLog } from '@/lib/pipeline';
import { getManualLoginScreenshot } from '@/lib/linkedin-login';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const runId = url.searchParams.get('runId')?.trim() || '';
    const screenshot = await getManualLoginScreenshot();

    if (runId) {
      await appendPipelineLog(runId, 'info', 'SCREENSHOT_UPDATED');
      await appendPipelineLog(runId, 'info', 'LOGIN_SCREENSHOT_SERVED');
    }

    const body = new Uint8Array(screenshot.data);
    return new NextResponse(body, {
      headers: {
        'Content-Type': screenshot.contentType,
        'Cache-Control': 'no-store, must-revalidate',
      },
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Failed to capture LinkedIn screenshot.';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
