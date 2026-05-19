import { NextResponse } from 'next/server';
import { getWorkflowConfig, saveWorkflowConfig } from '@/lib/pipeline';
import type { EditableLinkedInConfigUpdates } from '@/types';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET() {
  try {
    const payload = await getWorkflowConfig();
    return NextResponse.json(payload);
  } catch (error: unknown) {
    console.error('[API CONFIG GET ERROR]', error);
    const message = error instanceof Error ? error.message : 'Failed to load automation config.';
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => ({}));
    const updates = body && typeof body === 'object' && 'updates' in body
      ? (body.updates as EditableLinkedInConfigUpdates)
      : {};
    const payload = await saveWorkflowConfig(updates);
    return NextResponse.json(payload);
  } catch (error: unknown) {
    console.error('[API CONFIG POST ERROR]', error);
    const message = error instanceof Error ? error.message : 'Failed to save automation config.';
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
