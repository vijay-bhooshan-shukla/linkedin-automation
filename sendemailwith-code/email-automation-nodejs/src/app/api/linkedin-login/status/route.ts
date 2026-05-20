import { NextResponse } from 'next/server';
import { findWorkflowDashboard, appendPipelineLog } from '@/lib/pipeline';
import { getManualLoginStatus } from '@/lib/linkedin-login';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET() {
  try {
    const dashboard = await findWorkflowDashboard(1).catch(() => null);
    const activeRun = dashboard?.activeRun;
    const runStatus = activeRun?.status || 'idle';
    const runId = activeRun?.runId || '';

    const result = await getManualLoginStatus<{
      status: string;
      currentUrl: string;
      pageTitle: string;
      loginRequired: boolean;
      challengeRequired: boolean;
      screenshotUrl: string;
    }>();

    console.log('LOGIN_HELPER_STATUS_OK');

    if (runId) {
      await appendPipelineLog(runId, 'info', 'MANUAL_LOGIN_HELPER_HEALTH_OK');
    }

    return NextResponse.json({
      ok: true,
      runId,
      runStatus,
      status: result.status,
      currentUrl: result.currentUrl,
      pageTitle: result.pageTitle,
      loginRequired: result.loginRequired,
      challengeRequired: result.challengeRequired,
      screenshotUrl: `/api/linkedin-login/screenshot?runId=${encodeURIComponent(runId)}&t=${Date.now()}`,
      ...result,
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Failed to retrieve LinkedIn login status.';
    return NextResponse.json({ ok: false, error: message });
  }
}
