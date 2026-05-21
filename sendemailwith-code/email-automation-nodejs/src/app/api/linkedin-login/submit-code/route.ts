import { NextResponse } from 'next/server';
import { appendPipelineLog } from '@/lib/pipeline';
import { safeProxyRequest } from '@/lib/linkedin-login';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const runId = typeof body.runId === 'string' ? body.runId.trim() : '';
  const code = typeof body.code === 'string' ? body.code : '';
  const email = (typeof body.email === 'string' ? body.email : (typeof body.linkedinEmail === 'string' ? body.linkedinEmail : '')).trim();
  const password = (typeof body.password === 'string' ? body.password : (typeof body.linkedinPassword === 'string' ? body.linkedinPassword : '')).trim();

  console.log(`Payload Info: emailPresent=${!!email} passwordPresent=${!!password}`);

  if (!email || !password) {
    return NextResponse.json(
      { ok: false, error: 'Missing email/password. Cannot submit LinkedIn login.' },
      { status: 400 }
    );
  }

  console.log(`[Next.js API] /api/linkedin-login/submit-code called. runId=${runId}, code=${code}`);
  console.log(`[Next.js API] Proxying to helper: /submit-code`);

  const result = await safeProxyRequest('/submit-code', 'POST', { code, runId, email, password }, 120000);

  if (result.ok && runId) {
    console.log(`[Next.js API] Code submission successful. Result status: ${result.status}`);
    await appendPipelineLog(runId, 'info', 'CODE_SUBMITTED');
    if (result.status === 'LOGIN_SUCCESS') {
      console.log(`[Next.js API] 2FA Login success for runId=${runId}`);
      await appendPipelineLog(runId, 'info', 'LOGIN_SUCCESS');
    } else if (result.status === 'LOGIN_CHALLENGE_REQUIRED') {
      console.log(`[Next.js API] Additional challenge required for runId=${runId}`);
      await appendPipelineLog(runId, 'warning', 'LOGIN_CHALLENGE_REQUIRED');
    }
  } else if (!result.ok) {
    console.error(`[Next.js API] Code submission failed: ${result.error || 'Unknown error'}`);
    if (result.status === 'HELPER_PROXY_FAILED') {
      const originalError = result.error || '';
      if (originalError.toLowerCase().includes('timed out')) {
        result.status = 'CODE_SUBMIT_TIMEOUT';
        result.error = 'Python manual login helper timed out';
      } else {
        result.status = 'CODE_SUBMIT_FAILED';
        result.error = 'Python manual login helper unavailable';
        result.details = result.details || originalError || 'Helper unavailable';
      }
    }
  }

  console.log(`[Next.js API] /api/linkedin-login/submit-code returning status=${result.ok ? 'OK' : 'FAILED'}`);
  return NextResponse.json(result);
}
