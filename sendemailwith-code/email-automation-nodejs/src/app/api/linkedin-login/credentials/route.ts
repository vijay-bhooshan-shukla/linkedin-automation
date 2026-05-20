import { NextResponse } from 'next/server';
import { appendPipelineLog } from '@/lib/pipeline';
import { safeProxyRequest } from '@/lib/linkedin-login';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: Request) {
  let body: any = {};
  try {
    body = await req.json();
  } catch (e) {
    console.error("[Next.js API] Failed to parse JSON body");
  }

  const runId = typeof body.runId === 'string' ? body.runId.trim() : '';
  const email = typeof body.email === 'string' ? body.email : (typeof body.linkedinEmail === 'string' ? body.linkedinEmail : '');
  const password = typeof body.password === 'string' ? body.password : (typeof body.linkedinPassword === 'string' ? body.linkedinPassword : '');

  const helperUrlString = 'http://127.0.0.1:8765/credentials';
  console.log(`[Next.js API] NEXT_CREDENTIALS_PROXY helperUrl=${helperUrlString} emailPresent=${!!email} passwordPresent=${!!password}`);

  // We still use safeProxyRequest but it handles the actual fetch
  const result = await safeProxyRequest('/credentials', 'POST', {
    email,
    password,
    runId,
  }, 20000);

  if (result.ok && runId) {
    console.log(`[Next.js API] Credentials submission success. status=${result.status}`);
    await appendPipelineLog(runId, 'info', 'LOGIN_SUBMIT_CLICKED');
    if (result.status === 'LOGIN_CHALLENGE_REQUIRED') {
      await appendPipelineLog(runId, 'warning', 'LOGIN_CHALLENGE_REQUIRED');
    }
  } else if (!result.ok) {
    console.error(`[Next.js API] Credentials submission FAILED. url=${result.helperUrl} status=${result.helperStatus}`);
  }

  return NextResponse.json(result);
}
