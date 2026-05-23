import { NextResponse } from 'next/server';
import { appendPipelineLog } from '@/lib/pipeline';
import { getManualLoginScreenshot } from '@/lib/linkedin-login';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: Request) {
  const url = new URL(req.url);
  const runId = url.searchParams.get('runId')?.trim() || '';
  console.log(`[Next.js API] screenshot endpoint called. runId=${runId}`);

  try {
    const screenshot = await getManualLoginScreenshot(runId);

    if (runId) {
      // Intentionally avoiding log spam during constant screenshot polling
      // await appendPipelineLog(runId, 'info', 'SCREENSHOT_UPDATED');
    }

    console.log(`[Next.js API] screenshot successfully captured. type=${screenshot.contentType}, size=${screenshot.data.length} bytes`);
    const body = new Uint8Array(screenshot.data);
    return new NextResponse(body, {
      headers: {
        'Content-Type': screenshot.contentType,
        'Cache-Control': 'no-store, must-revalidate',
      },
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Failed to capture LinkedIn screenshot.';
    console.error(`[Next.js API] screenshot capture failed: ${message}`);
    return NextResponse.json({
      ok: false,
      status: 'HELPER_PROXY_FAILED',
      error: message,
      helperUrl: `http://127.0.0.1:8765/screenshot`,
    }, { status: 502 });
  }
}
