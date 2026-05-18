import { NextResponse } from 'next/server';
import fs from 'fs/promises';
import path from 'path';
import { getPipelineRoot } from '@/lib/pipeline';

export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const runId = searchParams.get('runId');

    if (!runId) {
      return NextResponse.json({ error: 'runId is required' }, { status: 400 });
    }

    const pipelineRoot = getPipelineRoot();
    const logPaths = [
      path.join(pipelineRoot, runId, 'automation.log'),
      path.join(pipelineRoot, runId, 'logs', 'automation.log'),
    ];

    for (const logPath of logPaths) {
      try {
        const content = await fs.readFile(logPath, 'utf-8');
        const lines = content.split(/\r?\n/);
        const last100 = lines.slice(-100).join('\n');
        return NextResponse.json({ logs: last100 });
      } catch {
        // Try the next known log location.
      }
    }

    return NextResponse.json({ logs: 'No logs available yet.' });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Failed to load logs.';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
