import { NextResponse } from 'next/server';
import { getManualLoginValidateSession } from '@/lib/linkedin-login';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET() {
  try {
    const result = await getManualLoginValidateSession<Record<string, unknown>>();
    return NextResponse.json(result);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Failed to validate LinkedIn session.';
    return NextResponse.json({ authenticated: false, error: message }, { status: 500 });
  }
}
