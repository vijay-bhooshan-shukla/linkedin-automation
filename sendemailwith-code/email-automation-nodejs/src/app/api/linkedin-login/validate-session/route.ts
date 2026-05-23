import { NextResponse } from 'next/server';
import { safeProxyRequest } from '@/lib/linkedin-login';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const url = new URL(req.url);
  const runId = url.searchParams.get('runId')?.trim() || '';
  const result = await safeProxyRequest('/validate-session', 'GET', undefined, 60000, runId);
  return NextResponse.json(result);
}
