import { NextResponse } from 'next/server';
import { findWorkflowDashboard, appendPipelineLog } from '@/lib/pipeline';
import { safeProxyRequest } from '@/lib/linkedin-login';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: Request) {
  const url = new URL(req.url);
  let runId = url.searchParams.get('runId')?.trim() || '';

  const dashboard = await findWorkflowDashboard(1).catch(() => null);
  const activeRun = dashboard?.activeRun;
  const runStatus = activeRun?.status || 'idle';
  
  if (!runId) {
    runId = activeRun?.runId || '';
  }

  console.log(`[Next.js API] /api/linkedin-login/status called. runId=${runId}, runStatus=${runStatus}`);
  console.log(`[Next.js API] Proxying to helper: /status`);

  const result = await safeProxyRequest('/status', 'GET', undefined, 60000, runId);

  if (result.ok) {
    if (runId) {
      await appendPipelineLog(runId, 'info', 'MANUAL_LOGIN_HELPER_HEALTH_OK');
    }
    result.runId = runId;
    result.runStatus = runStatus;
    result.screenshotUrl = `/api/linkedin-login/screenshot?runId=${encodeURIComponent(runId)}&t=${Date.now()}`;
    console.log(`[Next.js API] Status check successful. status=${result.status}`);
  } else {
    console.error(`[Next.js API] Status check failed: ${result.error || 'Unknown error'}`);
  }

  console.log(`[Next.js API] /api/linkedin-login/status returning status=${result.ok ? 'OK' : 'FAILED'}`);
  return NextResponse.json(result);
}
