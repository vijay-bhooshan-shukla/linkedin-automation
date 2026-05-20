import { NextResponse } from 'next/server';
import { appendPipelineLog } from '@/lib/pipeline';
import { ensureManualLoginHelper } from '@/lib/linkedin-login';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const HELPER_PORT = Number(process.env.LINKEDIN_LOGIN_HELPER_PORT || 8765);
const HELPER_BASE_URL = `http://127.0.0.1:${HELPER_PORT}`;

export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const runId = typeof body.runId === 'string' ? body.runId.trim() : '';
  const code = typeof body.code === 'string' ? body.code : '';

  console.log(`[Next.js API] submit-code endpoint called. runId=${runId}, code=${code}`);

  const helperUrl = `${HELPER_BASE_URL}/api/linkedin-login/submit-code`;
  console.log(`[Next.js API] helper URL used: ${helperUrl}`);

  try {
    // Ensure helper is spawned/running
    await ensureManualLoginHelper();
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    console.error(`[Next.js API] Python helper spawn failed: ${errorMsg}`);
    const errRes = {
      ok: false,
      status: 'CODE_SUBMIT_FAILED',
      error: 'Python manual login helper unavailable',
      details: `Failed to ensure helper is running: ${errorMsg}`
    };
    console.log(`[Next.js API] final JSON returned to browser: ${JSON.stringify(errRes)}`);
    return NextResponse.json(errRes);
  }

  const controller = new AbortController();
  // 20-second timeout
  const timeoutId = setTimeout(() => controller.abort(), 20000);

  try {
    const response = await fetch(helperUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, runId }),
      signal: controller.signal,
      cache: 'no-store',
    });

    clearTimeout(timeoutId);

    console.log(`[Next.js API] helper response status: ${response.status}`);
    const contentType = response.headers.get('content-type') || '';
    console.log(`[Next.js API] helper response content-type: ${contentType}`);

    const responseText = await response.text();
    console.log(`[Next.js API] helper response body first 500 chars: ${responseText.substring(0, 500)}`);

    if (!contentType.toLowerCase().includes('application/json')) {
      // Returned HTML or other format (e.g. 502 Bad Gateway)
      const errRes = {
        ok: false,
        status: 'CODE_SUBMIT_FAILED',
        error: 'Python manual login helper unavailable',
        details: `Helper returned status ${response.status} with non-JSON content. Body: ${responseText.substring(0, 200)}`
      };
      console.log(`[Next.js API] final JSON returned to browser: ${JSON.stringify(errRes)}`);
      return NextResponse.json(errRes);
    }

    let resultJson: Record<string, unknown> = {};
    try {
      resultJson = JSON.parse(responseText);
    } catch (parseErr: unknown) {
      const errRes = {
        ok: false,
        status: 'CODE_SUBMIT_FAILED',
        error: 'Python manual login helper unavailable',
        details: `Failed to parse helper JSON response: ${parseErr instanceof Error ? parseErr.message : String(parseErr)}`
      };
      console.log(`[Next.js API] final JSON returned to browser: ${JSON.stringify(errRes)}`);
      return NextResponse.json(errRes);
    }

    if (runId) {
      await appendPipelineLog(runId, 'info', 'CODE_SUBMITTED');
      if (resultJson.status === 'LOGIN_SUCCESS') {
        await appendPipelineLog(runId, 'info', 'LOGIN_SUCCESS');
      } else if (resultJson.status === 'LOGIN_CHALLENGE_REQUIRED') {
        await appendPipelineLog(runId, 'warning', 'LOGIN_CHALLENGE_REQUIRED');
      }
    }

    const finalRes = { ok: response.ok, ...resultJson };
    console.log(`[Next.js API] final JSON returned to browser: ${JSON.stringify(finalRes)}`);
    return NextResponse.json(finalRes);

  } catch (error: unknown) {
    clearTimeout(timeoutId);
    
    // Check if it was aborted (timeout)
    if (error instanceof Error && error.name === 'AbortError') {
      const errRes = {
        ok: false,
        status: 'CODE_SUBMIT_TIMEOUT',
        error: 'Python manual login helper timed out',
        details: 'The request to the helper was aborted because it took longer than 20 seconds.'
      };
      console.log(`[Next.js API] final JSON returned to browser: ${JSON.stringify(errRes)}`);
      return NextResponse.json(errRes);
    }

    const message = error instanceof Error ? error.message : String(error);
    console.error(`[Next.js API] Error during helper communication: ${message}`);
    const errRes = {
      ok: false,
      status: 'CODE_SUBMIT_FAILED',
      error: 'Python manual login helper unavailable',
      details: message
    };
    console.log(`[Next.js API] final JSON returned to browser: ${JSON.stringify(errRes)}`);
    return NextResponse.json(errRes);
  }
}
