import { NextResponse } from 'next/server';
import { appendPipelineLog } from '@/lib/pipeline';
import { getManualLoginScreenshot } from '@/lib/linkedin-login';
import path from 'node:path';
import fs from 'node:fs/promises';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const WORKSPACE_ROOT = process.env.PIPELINE_WORKSPACE_ROOT?.trim()
  ? path.resolve(process.env.PIPELINE_WORKSPACE_ROOT)
  : path.resolve(process.cwd(), '..', '..');

const PIPELINE_ROOT = process.env.PIPELINE_DATA_DIR?.trim()
  ? path.resolve(process.env.PIPELINE_DATA_DIR)
  : process.env.PIPELINE_ROOT?.trim()
    ? path.resolve(process.env.PIPELINE_ROOT)
    : path.join(WORKSPACE_ROOT, 'pipeline');

const META_ROOT = path.join(PIPELINE_ROOT, 'meta');

export async function GET(req: Request) {
  const url = new URL(req.url);
  const runId = url.searchParams.get('runId')?.trim() || '';
  console.log(`[Next.js API] screenshot endpoint called. runId=${runId}`);

  // 1. Try to read active Selenium run screenshot from manifest
  if (runId) {
    const manifestPath = path.join(META_ROOT, `${runId}.json`);
    try {
      const manifestContent = await fs.readFile(manifestPath, 'utf8');
      const manifest = JSON.parse(manifestContent);
      const lastScreenshot = manifest.live_status?.last_screenshot;
      if (lastScreenshot) {
        const resolvedPath = path.resolve(lastScreenshot);
        const data = await fs.readFile(resolvedPath);
        console.log(`[Next.js API] returning active Selenium screenshot: ${resolvedPath}`);
        return new NextResponse(new Uint8Array(data), {
          headers: {
            'Content-Type': 'image/png',
            'Cache-Control': 'no-store, must-revalidate',
          },
        });
      }
    } catch (err) {
      // Fallback silently if manifest or file read fails
    }
  }

  // 2. Fallback to Playwright manual login helper screenshot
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
