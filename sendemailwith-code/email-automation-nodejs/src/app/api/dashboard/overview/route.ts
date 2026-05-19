import { NextResponse } from 'next/server';
import { findWorkflowDashboard } from '@/lib/pipeline';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';


export async function GET() {
  const start = Date.now();
  console.log('[API] /api/dashboard/overview - Start');
  try {
    const payload = await findWorkflowDashboard();
    const duration = Date.now() - start;
    console.log(`[API] /api/dashboard/overview - Success (${duration}ms)`);
    return NextResponse.json({ ok: true, ...payload });
  } catch (error: unknown) {
    const duration = Date.now() - start;
    const message = error instanceof Error ? error.message : 'Failed to load workflow dashboard.';
    console.error(`[API] /api/dashboard/overview - Error after ${duration}ms: ${message}`);
    return NextResponse.json({ 
      ok: false,
      error: message,
      activeRun: null, 
      recentRuns: [], 
      latestFailure: null
    });
  }
}
