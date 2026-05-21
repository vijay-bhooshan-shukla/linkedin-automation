import { NextResponse } from 'next/server';
import { safeProxyRequest } from '@/lib/linkedin-login';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({})));
  const field = typeof body.field === 'string' ? body.field : typeof body.type === 'string' ? body.type : '';
  const value = typeof body.value === 'string' ? body.value : '';
  const email = typeof body.email === 'string' ? body.email.trim() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  const action = typeof body.action === 'string' ? body.action : field ? `fill_${field}` : '';

  if (!field || !value) {
    return NextResponse.json(
      { ok: false, status: 'INVALID_PARAMS', error: 'Missing field type or value.' },
      { status: 400 },
    );
  }

  console.log(`[Next.js API] /api/linkedin-login/fill-field field=${field} emailPresent=${!!email} passwordPresent=${!!password} action=${action}`);

  const result = await safeProxyRequest('/fill-field', 'POST', {
    field,
    type: field,
    value,
    email,
    password,
    action,
  }, 120000);

  if (result.status === 'HELPER_PROXY_FAILED') {
    return NextResponse.json(result, { status: 502 });
  }

  const statusCode = typeof result.helperStatus === 'number' && result.helperStatus >= 400
    ? result.helperStatus
    : 200;
  return NextResponse.json(result, { status: statusCode });
}
