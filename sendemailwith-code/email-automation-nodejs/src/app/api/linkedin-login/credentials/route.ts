import { NextResponse } from 'next/server';
import { appendPipelineLog } from '@/lib/pipeline';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(request: Request) {
  let body: any = {};
  try {
    body = await request.json();
  } catch (e) {
    console.error("[Next.js API] Failed to parse JSON body");
  }

  const runId = typeof body.runId === 'string' ? body.runId.trim() : '';
  const email = body.email || body.linkedinEmail;
  const password = body.password || body.linkedinPassword;

  console.log(`NEXT_CREDENTIALS_BODY_KEYS=${Object.keys(body)}`);
  console.log(`NEXT_CREDENTIALS_EMAIL_PRESENT=${!!email}`);
  console.log(`NEXT_CREDENTIALS_PASSWORD_PRESENT=${!!password}`);
  console.log(`NEXT_CREDENTIALS_HELPER_URL=http://127.0.0.1:8765/credentials`);

  if (!email || !password) {
    return NextResponse.json({
      ok: false,
      status: "MISSING_CREDENTIALS_IN_NEXT",
      receivedKeys: Object.keys(body)
    }, { status: 400 });
  }

  const helperUrl = 'http://127.0.0.1:8765/credentials';
  
  try {
    const helperRes = await fetch(helperUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Accept": "application/json"
      },
      body: JSON.stringify({ email, password }),
      cache: 'no-store'
    });

    const text = await helperRes.text();
    let result: any;
    try {
      result = JSON.parse(text);
    } catch (e) {
      return NextResponse.json({
        ok: false,
        status: "HELPER_NON_JSON",
        helperStatus: helperRes.status,
        helperUrl,
        helperBodyPreview: text.slice(0, 500)
      }, { status: 500 });
    }

    if (result.ok && runId) {
      await appendPipelineLog(runId, 'info', 'LOGIN_SUBMIT_CLICKED');
    }

    return NextResponse.json(result, { status: helperRes.status });
  } catch (err: any) {
    return NextResponse.json({
      ok: false,
      status: "HELPER_FETCH_ERROR",
      error: err.message,
      helperUrl
    }, { status: 500 });
  }
}
