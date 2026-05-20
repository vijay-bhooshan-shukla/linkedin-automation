import { NextResponse } from 'next/server';
import { safeProxyRequest } from '@/lib/linkedin-login';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET() {
  console.log('[Next.js API] validate-session endpoint called.');

  const result = await safeProxyRequest('/validate-session', 'GET');

  console.log(`[Next.js API] validate-session endpoint returning: ${JSON.stringify(result)}`);
  return NextResponse.json(result);
}
