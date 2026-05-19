import { NextResponse } from 'next/server';
import path from 'node:path';
import fs from 'node:fs/promises';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: Request) {
  try {
    const formData = await req.formData();
    const file = formData.get('file') as File | null;

    if (!file) {
      return NextResponse.json({ error: 'No file uploaded' }, { status: 400 });
    }

    // Determine target path
    const targetPath = process.env.DEFAULT_RESUME_PATH?.trim() || '/app/data/resumes/default/resume.pdf';
    const parentDir = path.dirname(targetPath);

    // Create directories if missing
    await fs.mkdir(parentDir, { recursive: true });

    // Read and save buffer
    const arrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    await fs.writeFile(targetPath, buffer);

    console.log(`[API] Saved uploaded resume PDF to ${targetPath}`);

    return NextResponse.json({
      success: true,
      path: targetPath,
      name: file.name,
      size: file.size,
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Failed to upload resume';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
