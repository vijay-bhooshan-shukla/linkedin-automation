import { NextResponse } from 'next/server';
import { safeProxyRequest } from '@/lib/linkedin-login';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

type ControlBody = {
  action?: unknown;
  x?: unknown;
  y?: unknown;
  deltaY?: unknown;
  text?: unknown;
  key?: unknown;
  url?: unknown;
  email?: unknown;
  linkedinEmail?: unknown;
  password?: unknown;
  linkedinPassword?: unknown;
};

export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as ControlBody;
  const action = typeof body.action === 'string' ? body.action : '';
  const email = (typeof body.email === 'string' ? body.email : (typeof body.linkedinEmail === 'string' ? body.linkedinEmail : '')).trim();
  const password = (typeof body.password === 'string' ? body.password : (typeof body.linkedinPassword === 'string' ? body.linkedinPassword : '')).trim();

  console.log(`Payload Info: emailPresent=${!!email} passwordPresent=${!!password}`);

  if (!email || !password) {
    return NextResponse.json(
      { ok: false, error: 'Missing email/password. Cannot submit LinkedIn login.' },
      { status: 400 }
    );
  }

  if (!action) {
    return NextResponse.json(
      { ok: false, status: 'INVALID_CONTROL_ACTION', error: 'Missing control action.' },
      { status: 400 },
    );
  }

  const result = await safeProxyRequest('/control', 'POST', {
    action,
    x: body.x,
    y: body.y,
    deltaY: body.deltaY,
    text: typeof body.text === 'string' ? body.text : undefined,
    key: typeof body.key === 'string' ? body.key : undefined,
    url: typeof body.url === 'string' ? body.url : undefined,
    email,
    password,
  }, 120000);

  if (result.status === 'HELPER_PROXY_FAILED') {
    return NextResponse.json(result, { status: 502 });
  }

  return NextResponse.json(result);
}
