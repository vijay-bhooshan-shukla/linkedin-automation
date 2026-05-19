import 'server-only';

import fs from 'node:fs/promises';
import path from 'node:path';

export function getDefaultResumePath(): string {
  const configuredPath = process.env.DEFAULT_RESUME_PATH?.trim();
  if (configuredPath) {
    return path.resolve(configuredPath);
  }
  return '/app/data/resumes/default/resume.pdf';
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
