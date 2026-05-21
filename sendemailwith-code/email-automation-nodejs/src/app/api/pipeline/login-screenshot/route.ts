import { NextResponse } from 'next/server';
import path from 'node:path';
import fs from 'node:fs/promises';
import os from 'node:os';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET() {
  try {
    const profileDir = process.env.BROWSER_PROFILE_DIR || (os.platform() === 'win32' ? path.join(os.tmpdir(), 'chrome-profile') : '/tmp/chrome-profile');
    const screenshotPath = path.join(profileDir, 'login_screenshot.png');

    try {
      const data = await fs.readFile(screenshotPath);
      return new NextResponse(data, {
        headers: {
          'Content-Type': 'image/png',
          'Cache-Control': 'no-store, must-revalidate',
        },
      });
    } catch {
      // Return a transparent 1x1 fallback png if not found
      const fallbackPng = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
        'base64'
      );
      return new NextResponse(fallbackPng, {
        headers: {
          'Content-Type': 'image/png',
          'Cache-Control': 'no-store, must-revalidate',
        },
      });
    }
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Failed to retrieve screenshot';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
