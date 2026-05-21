import { NextResponse } from 'next/server';
import { safeProxyRequest } from '@/lib/linkedin-login';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({})));
  const email = (typeof body.email === 'string' ? body.email : (typeof body.linkedinEmail === 'string' ? body.linkedinEmail : '')).trim();
  const password = (typeof body.password === 'string' ? body.password : (typeof body.linkedinPassword === 'string' ? body.linkedinPassword : '')).trim();

  console.log(`Payload Info: emailPresent=${!!email} passwordPresent=${!!password}`);

  if (!email || !password) {
    return NextResponse.json(
      { ok: false, error: 'Missing email/password. Cannot submit LinkedIn login.' },
      { status: 400 }
    );
  }

  const result = await safeProxyRequest('/click-login', 'POST', {
    email,
    password
  }, 120000);

  if (result.status === 'HELPER_PROXY_FAILED') {
    return NextResponse.json(result, { status: 502 });
  }

  return NextResponse.json(result);
}
