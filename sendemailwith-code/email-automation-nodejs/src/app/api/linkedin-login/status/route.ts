import { NextResponse } from 'next/server';
import { findWorkflowDashboard, appendPipelineLog } from '@/lib/pipeline';
import { safeProxyRequest } from '@/lib/linkedin-login';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET() {
  const dashboard = await findWorkflowDashboard(1).catch(() => null);
  const activeRun = dashboard?.activeRun;
  const runStatus = activeRun?.status || 'idle';
  const runId = activeRun?.runId || '';

  console.log(`[Next.js API] status endpoint called. runId=${runId}, runStatus=${runStatus}`);

  const result = await safeProxyRequest('/status', 'GET');

  if (result.ok) {
    if (runId) {
      await appendPipelineLog(runId, 'info', 'MANUAL_LOGIN_HELPER_HEALTH_OK');
    }
    result.runId = runId;
    result.runStatus = runStatus;
    result.screenshotUrl = `/api/linkedin-login/screenshot?runId=${encodeURIComponent(runId)}&t=${Date.now()}`;
  }

  console.log(`[Next.js API] status endpoint returning: ${JSON.stringify(result)}`);
  return NextResponse.json(result);
}
