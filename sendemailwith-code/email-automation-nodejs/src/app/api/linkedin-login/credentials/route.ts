import { NextResponse } from 'next/server';
import { appendPipelineLog } from '@/lib/pipeline';
import { safeProxyRequest } from '@/lib/linkedin-login';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

type CredentialsBody = {
  runId?: unknown;
  email?: unknown;
  linkedinEmail?: unknown;
  password?: unknown;
  linkedinPassword?: unknown;
  action?: unknown;
};

export async function POST(request: Request) {
  let body: CredentialsBody = {};
  try {
    body = await request.json();
  } catch {
    console.error("[Next.js API] Failed to parse JSON body");
  }

  const runId = typeof body.runId === 'string' ? body.runId.trim() : '';
  const email = typeof body.email === 'string' ? body.email.trim() : typeof body.linkedinEmail === 'string' ? body.linkedinEmail.trim() : '';
  const password = typeof body.password === 'string' ? body.password : typeof body.linkedinPassword === 'string' ? body.linkedinPassword : '';
  const action = typeof body.action === 'string' ? body.action : 'login';

  // Exact logs requested
  console.log(`NEXT_CREDENTIALS_BODY_KEYS=${Object.keys(body)}`);
  console.log(`NEXT_CREDENTIALS_EMAIL_PRESENT=${!!email}`);
  console.log(`NEXT_CREDENTIALS_PASSWORD_PRESENT=${!!password}`);
  console.log(`emailPresent=${!!email} passwordPresent=${!!password} action=${action}`);
  console.log(`NEXT_CREDENTIALS_HELPER_URL=http://127.0.0.1:8765/credentials`);

  if (!email || !password) {
    return NextResponse.json({
      ok: false,
      status: "MISSING_CREDENTIALS",
      error: "Missing email/password. Login not attempted.",
      receivedKeys: Object.keys(body)
    }, { status: 400 });
  }

  // Use safeProxyRequest to ensure helper is running and handle communication
  const result = await safeProxyRequest('/credentials', 'POST', {
    email,
    password,
    action
  }, 120000);

  if (result.ok && runId) {
    try {
      await appendPipelineLog(runId, 'info', 'LOGIN_SUBMIT_CLICKED');
    } catch (logError) {
      console.warn(
        `[Next.js API] Login succeeded but failed to append pipeline log for runId=${runId}:`,
        logError,
      );
    }
  }

  // Handle non-JSON or other errors from safeProxyRequest
  if (result.status === 'HELPER_PROXY_FAILED') {
      return NextResponse.json({
          ok: false,
          status: "HELPER_NON_JSON",
          error: result.error || "LinkedIn helper proxy failed",
          helperStatus: result.helperStatus,
          helperUrl: result.helperUrl,
          helperBodyPreview: result.helperBodyPreview || result.error
      }, { status: 502 });
  }

  const statusCode = typeof result.helperStatus === 'number' && result.helperStatus >= 400
    ? result.helperStatus
    : 200;
  return NextResponse.json(result, { status: statusCode });
}
