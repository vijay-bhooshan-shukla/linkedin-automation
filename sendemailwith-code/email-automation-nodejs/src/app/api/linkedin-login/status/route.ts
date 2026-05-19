import { NextResponse } from 'next/server';
import { findWorkflowDashboard, appendPipelineLog } from '@/lib/pipeline';
import { getManualLoginStatus } from '@/lib/linkedin-login';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: Request) {
  try {
    const dashboard = await findWorkflowDashboard(1);
    const activeRun = dashboard.activeRun;
    
    let loginRequired = false;
    let loggedIn = false;
    let latestScreenshot = '';
    const runStatus = activeRun?.status || 'idle';
    const runId = activeRun?.runId || '';

    if (runId && (runStatus === 'manual_login_required' || runStatus === 'waiting_login')) {
      try {
        const result = await getManualLoginStatus<{
          loginRequired?: boolean;
          status?: string;
          screenshotUrl?: string;
        }>();
        
        loginRequired = result.loginRequired ?? false;
        loggedIn = result.status === 'LOGIN_SUCCESS';
        latestScreenshot = result.screenshotUrl || `/api/linkedin-login/screenshot?runId=${encodeURIComponent(runId)}&t=${Date.now()}`;
        
        await appendPipelineLog(runId, 'info', 'MANUAL_LOGIN_HELPER_HEALTH_OK');
      } catch (err) {
        console.error('[API status] Failed to query manual login helper status:', err);
        // Fallback: If helper is not responding, construct a default screenshot URL
        latestScreenshot = `/api/linkedin-login/screenshot?runId=${encodeURIComponent(runId)}&t=${Date.now()}`;
      }
    }

    return NextResponse.json({
      loginRequired,
      loggedIn,
      latestScreenshot,
      runStatus,
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Failed to retrieve LinkedIn login status.';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
