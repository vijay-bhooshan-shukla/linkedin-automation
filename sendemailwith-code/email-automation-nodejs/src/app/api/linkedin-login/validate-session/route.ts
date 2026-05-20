import { NextResponse } from 'next/server';
import { safeProxyRequest } from '@/lib/linkedin-login';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET() {
  console.log('[Next.js API] /api/linkedin-login/validate-session called.');
  console.log(`[Next.js API] Proxying to helper: /validate-session`);

  const result = await safeProxyRequest('/validate-session', 'GET');

  if (result.ok) {
    console.log(`[Next.js API] Session validation check successful. authenticated=${result.authenticated}`);
  } else {
    console.error(`[Next.js API] Session validation check failed: ${result.error || 'Unknown error'}`);
  }

  console.log(`[Next.js API] /api/linkedin-login/validate-session returning status=${result.ok ? 'OK' : 'FAILED'}`);
  return NextResponse.json(result);
}
