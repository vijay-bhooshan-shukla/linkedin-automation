import { NextResponse } from 'next/server';
import { retryPipelineRun } from '@/lib/pipeline';
import { safeProxyRequest } from '@/lib/linkedin-login';

export async function POST(req: Request) {
  console.log('[API] /api/pipeline/continue - Received request to resume automation');
  try {
    const body = await req.json();
    const runId = body.runId;
    if (!runId) {
      return NextResponse.json({ error: 'runId is required' }, { status: 400 });
    }
    
    // Close the Playwright session to release the Chrome profile lock before launching Python Selenium
    console.log(`[API] Closing manual login session for runId: ${runId}`);
    try {
      await safeProxyRequest('/close-session', 'POST', { runId }, 5000);
    } catch (err) {
      console.warn(`[API] Failed to close manual session, continuing anyway: ${err}`);
    }

    console.log(`[API] Resuming automation for runId: ${runId}`);
    const { run } = await retryPipelineRun(runId);
    return NextResponse.json({ run });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Failed to resume automation.';
    console.error(`[API] Error resuming automation: ${message}`);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
