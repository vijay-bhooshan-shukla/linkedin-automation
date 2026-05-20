import { NextResponse } from 'next/server';
import { safeProxyRequest } from '@/lib/linkedin-login';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET() {
  console.log(`[Next.js API] /api/linkedin-login/debug-ping called.`);
  console.log(`[Next.js API] Proxying to helper: /debug-ping`);

  const result = await safeProxyRequest('/debug-ping', 'GET');

  if (result.ok) {
    console.log(`[Next.js API] Debug ping successful.`);
  } else {
    console.warn(`[Next.js API] Debug ping failed: ${result.error || 'Unknown error'}`);
  }

  return NextResponse.json(result);
}
