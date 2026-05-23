import { NextResponse } from 'next/server';
import { safeProxyRequest } from '@/lib/linkedin-login';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

type InjectCookieBody = {
  runId?: unknown;
  cookie?: unknown;
};

export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as InjectCookieBody;
  const runId = typeof body.runId === 'string' ? body.runId.trim() : '';
  const cookie = typeof body.cookie === 'string' ? body.cookie.trim() : '';

  if (!cookie) {
    return NextResponse.json({
      ok: false,
      status: 'MISSING_COOKIE',
      error: 'Missing cookie value.',
    }, { status: 400 });
  }

  const result = await safeProxyRequest('/inject-cookie', 'POST', {
    runId,
    cookie,
  });

  if (result.status === 'HELPER_PROXY_FAILED') {
    return NextResponse.json(result, { status: 502 });
  }

  const statusCode = typeof result.helperStatus === 'number' && result.helperStatus >= 400
    ? result.helperStatus
    : 200;
  return NextResponse.json(result, { status: statusCode });
}
