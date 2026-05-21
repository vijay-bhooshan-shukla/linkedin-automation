import { NextResponse } from 'next/server';
import { safeProxyRequest } from '@/lib/linkedin-login';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

type ClickLoginBody = {
  email?: unknown;
  linkedinEmail?: unknown;
  password?: unknown;
  linkedinPassword?: unknown;
  action?: unknown;
  runId?: unknown;
};

export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as ClickLoginBody;
  const email = typeof body.email === 'string' ? body.email.trim() : typeof body.linkedinEmail === 'string' ? body.linkedinEmail.trim() : '';
  const password = typeof body.password === 'string' ? body.password : typeof body.linkedinPassword === 'string' ? body.linkedinPassword : '';
  const action = typeof body.action === 'string' ? body.action : 'login';
  const runId = typeof body.runId === 'string' ? body.runId.trim() : '';

  console.log(`[Next.js API] /api/linkedin-login/click-login emailPresent=${!!email} passwordPresent=${!!password} action=${action}`);

  if (!email || !password) {
    return NextResponse.json({
      ok: false,
      status: 'MISSING_CREDENTIALS',
      error: 'Missing email/password. Login not attempted.',
      receivedKeys: Object.keys(body),
    }, { status: 400 });
  }

  const result = await safeProxyRequest('/click-login', 'POST', {
    email,
    password,
    action,
    runId,
  }, 120000);

  if (result.status === 'HELPER_PROXY_FAILED') {
    return NextResponse.json(result, { status: 502 });
  }

  const statusCode = typeof result.helperStatus === 'number' && result.helperStatus >= 400
    ? result.helperStatus
    : 200;
  return NextResponse.json(result, { status: statusCode });
}
