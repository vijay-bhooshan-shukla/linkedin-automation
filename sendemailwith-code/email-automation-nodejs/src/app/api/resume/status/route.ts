import { NextResponse } from 'next/server';
import { defaultResumeExists, getDefaultResumePath } from '@/lib/resume';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET() {
  try {
    const exists = await defaultResumeExists();
    const targetPath = getDefaultResumePath();
    return NextResponse.json({
      uploaded: exists,
      path: targetPath,
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
