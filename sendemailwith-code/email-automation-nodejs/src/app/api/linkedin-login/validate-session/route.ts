import { NextResponse } from 'next/server';
import { safeProxyRequest } from '@/lib/linkedin-login';

export const dynamic = 'force-dynamic';

export async function GET() {
  const result = await safeProxyRequest('/api/linkedin-login/validate-session', 'GET');
  return NextResponse.json(result);
}
