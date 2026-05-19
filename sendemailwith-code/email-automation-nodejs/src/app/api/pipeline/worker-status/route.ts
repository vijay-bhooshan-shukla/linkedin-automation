import { NextResponse } from 'next/server';
import { query } from '@/lib/db';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET() {
  try {
    // 1. Get heartbeat
    const heartbeats = await query("SELECT last_poll FROM worker_heartbeat WHERE id = 'main'");
    const lastPollStr = heartbeats?.[0]?.last_poll;
    
    let workerRunning = false;
    if (lastPollStr) {
      const lastPoll = new Date(lastPollStr);
      const diffMs = Date.now() - lastPoll.getTime();
      // If worker polled in the last 30 seconds, consider it running
      if (diffMs < 30000) {
        workerRunning = true;
      }
    }
    
    // 2. Count queued runs
    const queuedRows = await query("SELECT COUNT(*) as count FROM runs WHERE status = 'queued'");
    const queuedRuns = queuedRows?.[0]?.count || 0;
    
    // 3. Count active runs
    const activeRows = await query(`
      SELECT COUNT(*) as count FROM runs 
      WHERE status IN ('starting', 'running', 'browser_launched', 'linkedin_loaded', 'applying', 'linkedin_running', 'rocketreach_running', 'email_running')
    `);
    const activeRuns = activeRows?.[0]?.count || 0;
    
    return NextResponse.json({
      worker_running: workerRunning,
      last_poll: lastPollStr || null,
      queued_runs: Number(queuedRuns),
      active_runs: Number(activeRuns)
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Failed to query worker status';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
