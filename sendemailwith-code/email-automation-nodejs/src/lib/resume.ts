import 'server-only';

import fs from 'node:fs/promises';
import path from 'node:path';

const WORKSPACE_ROOT = process.env.PIPELINE_WORKSPACE_ROOT?.trim()
  ? path.resolve(process.env.PIPELINE_WORKSPACE_ROOT)
  : path.resolve(process.cwd(), '..', '..');

export function getDefaultResumePath(): string {
  const configuredPath = process.env.DEFAULT_RESUME_PATH?.trim();
  if (configuredPath) {
    return path.resolve(configuredPath);
  }
  if (process.env.RENDER || process.env.NODE_ENV === 'production') {
    return '/app/data/resumes/default/resume.pdf';
  }
  return path.join(WORKSPACE_ROOT, 'all resumes', 'default', 'resume.pdf');
}

export async function defaultResumeExists(): Promise<boolean> {
  try {
    await fs.access(getDefaultResumePath());
    return true;
  } catch {
    return false;
  }
}

export async function assertDefaultResumeUploaded(): Promise<void> {
  if (!(await defaultResumeExists())) {
    throw new Error('Upload resume before applying');
  }
}
