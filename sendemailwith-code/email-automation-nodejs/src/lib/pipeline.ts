import 'server-only';

import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import Papa from 'papaparse';
import { query, execute } from './db';
import { assertDefaultResumeUploaded } from './resume';

import type {
  AppliedJobPreviewRow,
  ContactRow,
  DeliveryLogPreviewRow,
  EmailLog,
  EditableLinkedInConfig,
  EditableLinkedInConfigUpdates,
  PipelineArtifactSummary,
  PipelineFailureSummary,
  PipelineRunStatus,
  PipelineRunSummary,
  RecruiterEnrichmentSummary,
  RecruiterPreviewRow,
  WorkflowAutomationSummary,
  WorkflowCounts,
  WorkflowDashboardPayload,
  WorkflowConfigPayload,
  WorkflowRunSummary,
  WorkflowStageId,
  WorkflowStageState,
} from '@/types';


type PipelineManifest = {
  run_id: string;
  status: PipelineRunStatus;
  created_at?: string;
  updated_at: string;
  note?: string;
  last_error?: string;
  email_stats?: {
    total?: number;
    sent?: number;
    failed?: number;
  };
  automation?: WorkflowAutomationSummary;
  appliedRows?: number;
  paths: {
    run_dir: string;
    applied_csv?: string;
    recruiters_csv: string;
    send_report_csv: string;
    manifest_json?: string;
    logs_dir?: string;
    linkedin_stdout_log?: string;
    linkedin_stderr_log?: string;
    rocketreach_stdout_log?: string;
    rocketreach_stderr_log?: string;
  };
  live_status?: {
    current_url?: string;
    page_title?: string;
    login_required?: boolean;
    checkpoint_required?: boolean;
    job_cards_count?: string | number;
    job_details_count?: string | number;
    easy_apply_count?: string | number;
    applied_count?: string | number;
    last_screenshot?: string;
    latestLog?: string;
    latestError?: string;
  };
  artifacts?: {
    applied_csv_exists?: boolean;
    recruiters_csv_exists?: boolean;
    send_report_exists?: boolean;
  };
};

type LiveStatusUpdate = NonNullable<PipelineManifest['live_status']>;

const LIB_ROOT = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(LIB_ROOT, '..', '..');
const DEFAULT_WORKSPACE_ROOT = path.resolve(APP_ROOT, '..', '..');
const SHARED_DATA_DIR = '/app/data/pipeline';
const WORKSPACE_ROOT = process.env.PIPELINE_WORKSPACE_ROOT?.trim()
  ? path.resolve(process.env.PIPELINE_WORKSPACE_ROOT)
  : DEFAULT_WORKSPACE_ROOT;
const IS_CONTAINER_RUNTIME = WORKSPACE_ROOT === '/app' || Boolean(process.env.RAILWAY_ENVIRONMENT || process.env.RAILWAY_PROJECT_ID);

export function getPipelineRoot(): string {
  return PIPELINE_ROOT;
}

// Prioritize shared data dir for hosted Docker/Railway.
const PIPELINE_ROOT = process.env.PIPELINE_DATA_DIR?.trim()
  ? path.resolve(process.env.PIPELINE_DATA_DIR)
  : process.env.PIPELINE_ROOT?.trim()
    ? path.resolve(process.env.PIPELINE_ROOT)
    : IS_CONTAINER_RUNTIME
      ? SHARED_DATA_DIR
      : path.join(WORKSPACE_ROOT, 'pipeline');

const RUNS_ROOT = path.join(PIPELINE_ROOT, 'runs');
const META_ROOT = path.join(PIPELINE_ROOT, 'meta');
const LOGS_ROOT = path.join(PIPELINE_ROOT, 'logs');
const REPORTS_ROOT = path.join(PIPELINE_ROOT, 'reports');
const ROCKETREACH_ROOT = path.join(WORKSPACE_ROOT, 'rocket_reach - testing');
const LINKEDIN_LEGACY_CONFIG_PATH = path.join(WORKSPACE_ROOT, 'linkdin_automation', 'modules', '__deprecated__', '__setup__', 'config.py');
const PIPELINE_ENV_PATH = path.join(PIPELINE_ROOT, 'automation.env');
const PYTHON_BIN = process.env.PIPELINE_PYTHON?.trim() || 'python';
const IS_VERCEL_RUNTIME = Boolean(process.env.VERCEL);

type LatestPipelinePayload = {
  run: PipelineRunSummary | null;
  contacts: ContactRow[];
  latestFailure: PipelineFailureSummary | null;
};

type ManualEnrichmentResult = {
  runDir: string;
  recruitersCsvPath: string;
  contacts: ContactRow[];
  stats: RecruiterEnrichmentSummary;
};

function parseCsvText(csvText: string): Record<string, string>[] {
  const result = Papa.parse<Record<string, string>>(csvText, {
    header: true,
    skipEmptyLines: true,
  });

  if (result.errors.length > 0) {
    throw new Error(result.errors[0]?.message ?? 'Failed to parse pipeline CSV.');
  }

  return result.data;
}

function cleanString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function summarizeLastError(value: unknown): string {
  const raw = cleanString(value);
  if (!raw) {
    return '';
  }

  // Common user-friendly mappings
  const lowered = raw.toLowerCase();
  if (lowered.includes('linkedin login was not confirmed') || lowered.includes('session was blocked') || lowered.includes('checkpoint')) {
    return 'LinkedIn login session missing or verification required.';
  }
  if (lowered.includes('chrome startup needs manual recovery') || lowered.includes('chrome default profile crashed')) {
    return 'Chrome failed to initialize properly. Profile may be locked or corrupted.';
  }
  if (lowered.includes('browser window closed') || lowered.includes('session became invalid')) {
    return 'Automation stopped because the browser was closed or the session timed out.';
  }
  if (lowered.includes('no easy apply jobs found for this search')) {
    return 'No Easy Apply jobs found for the specified search terms.';
  }
  if (lowered.includes('no linkedin job cards found') || lowered.includes('job details not found')) {
    return 'LinkedIn search returned no results or failed to load job listings.';
  }
  if (lowered.includes('no confirmed easy apply submissions')) {
    return 'No jobs were successfully applied to (LinkedIn Easy Apply failed or no matches found).';
  }

  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((line) => !line.startsWith('Traceback '))
    .filter((line) => !line.startsWith('File "'))
    .filter((line) => !line.includes('FutureWarning'))
    .filter((line) => !line.includes('google.generativeai'))
    .filter((line) => !line.includes('deprecated-generative-ai-python'))
    .filter((line) => !line.includes('Exception ignored in:'))
    .filter((line) => !line.includes('Chrome.__del__'))
    .filter((line) => !line.includes('undetected_chromedriver'))
    .filter((line) => !line.includes('[WinError 6]'));

  const useful = lines.find((line) => line.startsWith('Command failed with exit code'))
    ?? lines.find((line) => line.toLowerCase().includes('startup failure:'))
    ?? lines.find((line) => line.toLowerCase().includes('error'))
    ?? lines[0]
    ?? raw.split(/\r?\n/)[0]?.trim()
    ?? '';

  return useful.replace(/\s+/g, ' ').trim();
}

function firstUsableEmail(...candidates: unknown[]): string {
  for (const candidate of candidates) {
    const value = cleanString(candidate);
    if (value.includes('@')) {
      return value;
    }
  }
  return '';
}

async function safeReadManifest(manifestPath: string): Promise<PipelineManifest | null> {
  try {
    const raw = await fs.readFile(manifestPath, 'utf8');
    return JSON.parse(raw) as PipelineManifest;
  } catch {
    return null;
  }
}

function mapContacts(runId: string, rows: Record<string, string>[]) {
  const contacts: ContactRow[] = [];
  const seenEmails = new Set<string>();

  for (const row of rows) {
    const email = firstUsableEmail(row['HR Email'], row['HR Secondary Email']);
    if (!email) {
      continue;
    }

    const normalizedEmail = email.toLowerCase();
    if (seenEmails.has(normalizedEmail)) {
      continue;
    }
    seenEmails.add(normalizedEmail);

    const secondaryEmail = cleanString(row['HR Secondary Email']);
    contacts.push({
      id: `${runId}-${contacts.length}`,
      runId,
      email,
      secondaryEmail: secondaryEmail && secondaryEmail.toLowerCase() !== normalizedEmail ? secondaryEmail : undefined,
      name: cleanString(row['HR Name']) || 'Hiring Team',
      company: cleanString(row['Company Name']),
      position: cleanString(row['Position']) || cleanString(row['HR Position']),
      jobLink: cleanString(row['Job Link']),
      sourceStatus: cleanString(row['RocketReach Status']),
    });
  }

  return contacts;
}

function summarizeRun(manifest: PipelineManifest, rows: Record<string, string>[], contacts: ContactRow[]): PipelineRunSummary {
  const sendableRows = rows.filter((row) => Boolean(firstUsableEmail(row['HR Email'], row['HR Secondary Email']))).length;
  const skippedRows = Math.max(rows.length - sendableRows, 0);
  const blockedReason = manifest.status === 'blocked_runtime'
    ? cleanString(manifest.last_error) || cleanString(manifest.note)
    : '';
  const noSendableReason = manifest.status === 'blocked_runtime'
    ? blockedReason
    : sendableRows > 0
      ? ''
      : cleanString(manifest.note) || 'RocketReach completed, but no recruiter rows contained a usable email address.';

  return {
    runId: manifest.run_id,
    status: manifest.status,
    updatedAt: manifest.updated_at,
    runDir: manifest.paths.run_dir,
    recruitersCsvPath: manifest.paths.recruiters_csv,
    totalRows: rows.length,
    sendableRows,
    dedupedRows: contacts.length,
    skippedRows,
    readyToSend: manifest.status !== 'blocked_runtime' && manifest.status !== 'linkedin_completed_rocketreach_on_hold' && contacts.length > 0,
    setupRequired: manifest.status === 'blocked_runtime',
    blockedReason,
    noSendableReason,
    note: manifest.note || '',
  };
}

function summarizeFailure(manifest: PipelineManifest): PipelineFailureSummary {
  return {
    runId: manifest.run_id,
    status: manifest.status,
    updatedAt: manifest.updated_at,
    note: cleanString(manifest.note),
    lastError: summarizeLastError(manifest.last_error),
  };
}

function isActionableFailure(manifest: PipelineManifest): boolean {
  if (manifest.status !== 'failed') {
    return false;
  }

  const note = cleanString(manifest.note);
  const lastError = cleanString(manifest.last_error);
  if (
    lastError.includes('LinkedIn login was not confirmed')
    || lastError.includes('Browser window closed or session became invalid.')
  ) {
    return false;
  }
  if (
    note === 'LinkedIn stage completed with zero saved applied rows.'
    && lastError === 'No confirmed Easy Apply submissions were written to applied_jobs.csv.'
  ) {
    return false;
  }

  return true;
}

async function readRecruiterCsv(csvPath: string, runId: string): Promise<{ rows: Record<string, string>[]; contacts: ContactRow[] }> {
  const csvText = await fs.readFile(csvPath, 'utf8');
  const rows = parseCsvText(csvText);
  return {
    rows,
    contacts: mapContacts(runId, rows),
  };
}

async function listManifestPaths(): Promise<string[]> {
  try {
    const entries = await fs.readdir(META_ROOT, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
      .map((entry) => path.join(META_ROOT, entry.name));
  } catch {
    return [];
  }
}

function parseStatsPayload(stdout: string): RecruiterEnrichmentSummary {
  const trimmed = stdout.trim();
  if (!trimmed) {
    throw new Error('RocketReach enrichment did not report summary stats.');
  }

  const start = trimmed.lastIndexOf('{');
  if (start < 0) {
    throw new Error('RocketReach enrichment returned unreadable stats output.');
  }

  return JSON.parse(trimmed.slice(start)) as RecruiterEnrichmentSummary;
}

function buildFailureMessage(prefix: string, stderr: string, stdout: string): string {
  const detail = stderr.trim() || stdout.trim();
  return detail ? `${prefix} ${detail}` : prefix;
}

function buildManualRunId(): string {
  return `run-manual-${randomUUID().replace(/-/g, '').slice(0, 12)}`;
}

function buildManualNote(stats: RecruiterEnrichmentSummary): string {
  return [
    'Manual RocketReach enrichment completed.',
    `total=${stats.total}`,
    `matched=${stats.matched}`,
    `sendable_rows=${stats.sendable_rows}`,
    `profile_only=${stats.profile_only}`,
    `no_match=${stats.no_match}`,
    `lookup_quota_reached=${stats.lookup_quota_reached}`,
  ].join(' ');
}

function csvEscape(value: string): string {
  if (value.includes(',') || value.includes('"') || value.includes('\n')) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

async function fileExists(targetPath: string | undefined): Promise<boolean> {
  if (!targetPath) {
    return false;
  }

  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function readCsvIfExists(csvPath: string | undefined): Promise<Record<string, string>[]> {
  if (!csvPath || !(await fileExists(csvPath))) {
    return [];
  }

  try {
    const csvText = await fs.readFile(csvPath, 'utf8');
    return parseCsvText(csvText);
  } catch {
    return [];
  }
}

function toInt(value: unknown): number {
  const num = Number(value);
  return Number.isFinite(num) ? num : 0;
}

function pickCurrentStage(status: string): WorkflowStageId {
  switch (status) {
    case 'queued':
    case 'starting':
    case 'blocked_runtime':
    case 'waiting_login':
    case 'linkedin_running':
      return 'linkedin';
    case 'rocketreach_running':
    case 'linkedin_completed_rocketreach_on_hold':
      return 'rocketreach';
    case 'email_running':
    case 'waiting_review':
    case 'sending':
    case 'completed':
    case 'failed':
    case 'manual_review':
      return 'email';
    default:
      return 'linkedin';
  }
}

function buildCounts(
  manifest: PipelineManifest,
  appliedRows: Record<string, string>[],
  recruiterRows: Record<string, string>[],
  contacts: ContactRow[],
): WorkflowCounts {
  const sendableRows = recruiterRows.filter((row) => Boolean(firstUsableEmail(row['HR Email'], row['HR Secondary Email']))).length;
  return {
    appliedRows: appliedRows.length || toInt(manifest.appliedRows) || toInt(manifest.automation?.jobs_applied) || toInt(manifest.live_status?.applied_count),
    recruiterRows: recruiterRows.length,
    sendableRows,
    dedupedSendableRows: contacts.length,
    skippedRows: Math.max(recruiterRows.length - sendableRows, 0),
    emailTotal: toInt(manifest.email_stats?.total),
    emailSent: toInt(manifest.email_stats?.sent),
    emailFailed: toInt(manifest.email_stats?.failed),
  };
}

function buildArtifacts(manifest: PipelineManifest): PipelineArtifactSummary[] {
  return [
    {
      key: 'appliedCsv',
      label: 'Applied Jobs CSV',
      available: Boolean(manifest.artifacts?.applied_csv_exists),
    },
    {
      key: 'recruitersCsv',
      label: 'Recruiter CSV',
      available: Boolean(manifest.artifacts?.recruiters_csv_exists),
    },
    {
      key: 'sendReportCsv',
      label: 'Send Report CSV',
      available: Boolean(manifest.artifacts?.send_report_exists),
    },
    {
      key: 'linkedinStdout',
      label: 'LinkedIn Stdout',
      available: Boolean(cleanString(manifest.paths.linkedin_stdout_log)),
    },
    {
      key: 'linkedinStderr',
      label: 'LinkedIn Stderr',
      available: Boolean(cleanString(manifest.paths.linkedin_stderr_log)),
    },
    {
      key: 'rocketreachStdout',
      label: 'RocketReach Stdout',
      available: Boolean(cleanString(manifest.paths.rocketreach_stdout_log)),
    },
    {
      key: 'rocketreachStderr',
      label: 'RocketReach Stderr',
      available: Boolean(cleanString(manifest.paths.rocketreach_stderr_log)),
    },
  ];
}

function buildStageStates(manifest: PipelineManifest, counts: WorkflowCounts): WorkflowStageState[] {
  const status = manifest.status;
  const note = cleanString(manifest.note);
  const error = summarizeLastError(manifest.last_error);
  const linkedinMode = manifest.automation?.linkedin?.mode || 'saved_session';
  const linkedinActiveStatuses = ['starting', 'running', 'browser_launched', 'linkedin_loaded', 'applying', 'linkedin_running'];

  const linkedinDetail = counts.appliedRows > 0
    ? `${counts.appliedRows} applied row(s) captured.`
    : status === 'blocked_runtime'
      ? (cleanString(manifest.last_error) || 'Compatible LinkedIn runtime is required.')
      : status === 'waiting_login' || status === 'manual_login_required'
        ? note || (linkedinMode === 'auto_login'
          ? 'Auto-login needs attention. Check credentials or complete LinkedIn verification in Chrome.'
          : 'Chrome opened with your default profile. Log into LinkedIn there and keep the browser window open.')
      : note || 'LinkedIn application stage is ready to start.';

  const rocketreachDetail = counts.recruiterRows > 0
    ? `${counts.sendableRows} sendable recruiter row(s) found from ${counts.recruiterRows} enriched row(s).`
    : status === 'rocketreach_running'
      ? 'Recruiter enrichment is currently running.'
      : 'Recruiter enrichment will run after LinkedIn applications are saved.';

  const emailDetail = counts.emailTotal > 0 || counts.emailSent > 0 || counts.emailFailed > 0
    ? `total=${counts.emailTotal} sent=${counts.emailSent} failed=${counts.emailFailed}`
    : status === 'waiting_review' || status === 'manual_review'
      ? 'Manual review is waiting before emails are sent.'
      : counts.dedupedSendableRows > 0
        ? `${counts.dedupedSendableRows} deduped contact(s) are ready for email review.`
        : note || 'Email stage will activate after enrichment.';

  const states: WorkflowStageState[] = [
    {
      id: 'linkedin',
      label: 'Apply LinkedIn Jobs',
      status:
        status === 'blocked_runtime' ? 'blocked'
          : status === 'waiting_login' || status === 'manual_login_required' ? 'waiting'
          : status === 'failed' && counts.appliedRows === 0 ? 'failed'
            : linkedinActiveStatuses.includes(status) ? 'running'
              : counts.appliedRows > 0 || ['rocketreach_running', 'email_running', 'waiting_review', 'sending', 'completed', 'manual_review'].includes(status) ? 'completed'
                : ['queued', 'starting'].includes(status) ? 'queued'
                  : 'idle',
      description: 'Run the LinkedIn automation and save applied jobs to CSV.',
      detail: linkedinDetail,
    },
    {
      id: 'rocketreach',
      label: 'LinkedIn Automation Job Applier System',
      status:
        status === 'failed' && counts.appliedRows > 0 && counts.recruiterRows === 0 ? 'failed'
          : status === 'rocketreach_running' ? 'running'
            : status === 'linkedin_completed_rocketreach_on_hold' ? 'on_hold'
              : counts.recruiterRows > 0 || ['email_running', 'waiting_review', 'sending', 'completed', 'manual_review'].includes(status) ? 'completed'
                : counts.appliedRows > 0 || status === 'queued' ? 'queued'
                  : 'idle',
      description: 'Run the job applier and extract recruiter contact profiles.',
      detail: status === 'linkedin_completed_rocketreach_on_hold'
        ? (manifest.note || 'RocketReach on hold: API key missing.')
        : rocketreachDetail,
    },
    {
      id: 'email',
      label: 'Auto Email Campaign',
      status:
        status === 'failed' && (counts.recruiterRows > 0 || counts.emailTotal > 0) ? 'failed'
          : ['email_running', 'sending'].includes(status) ? 'running'
            : ['waiting_review', 'manual_review'].includes(status) ? 'waiting'
              : status === 'completed' ? 'completed'
                : status === 'linkedin_completed_rocketreach_on_hold' ? 'idle'
                  : counts.recruiterRows > 0 ? 'queued'
                    : 'idle',
      description: 'Review sendable contacts, then send and track outcomes.',
      detail: error && status === 'failed' ? error : emailDetail,
    },
  ];

  return states;
}

function mapAppliedPreview(rows: Record<string, string>[]): AppliedJobPreviewRow[] {
  return rows.slice(0, 8).map((row) => ({
    company: cleanString(row['Company Name']),
    position: cleanString(row['Position']),
    submitted: cleanString(row['Submitted']) || 'Pending',
    date: cleanString(row['Date']),
    hrName: cleanString(row['HR Name']),
    jobLink: cleanString(row['Job Link']),
  }));
}

function mapRecruiterPreview(rows: Record<string, string>[]): RecruiterPreviewRow[] {
  return rows
    .filter((row) => Boolean(firstUsableEmail(row['HR Email'], row['HR Secondary Email']) || cleanString(row['HR Name']) || cleanString(row['Company Name'])))
    .slice(0, 8)
    .map((row) => ({
      name: cleanString(row['HR Name']) || 'Hiring Team',
      company: cleanString(row['Company Name']),
      position: cleanString(row['Position']) || cleanString(row['HR Position']),
      email: firstUsableEmail(row['HR Email']),
      secondaryEmail: cleanString(row['HR Secondary Email']),
      status: cleanString(row['RocketReach Status']) || 'pending',
    }));
}

function mapSendReportPreview(rows: Record<string, string>[]): DeliveryLogPreviewRow[] {
  return rows.slice(0, 8).map((row) => ({
    timestamp: cleanString(row.Timestamp),
    email: cleanString(row.Email),
    success: cleanString(row.Success).toLowerCase() === 'true',
    error: cleanString(row.Error),
    company: cleanString(row.Company),
    position: cleanString(row.Position),
  }));
}

function buildActiveRunPriority(status: string): number {
  switch (status) {
    case 'waiting_login':
      return 8;
    case 'sending':
    case 'email_running':
      return 7;
    case 'waiting_review':
    case 'manual_review':
      return 6;
    case 'rocketreach_running':
    case 'linkedin_completed_rocketreach_on_hold':
      return 5;
    case 'linkedin_running':
    case 'applying':
    case 'linkedin_loaded':
    case 'browser_launched':
    case 'running':
    case 'starting':
      return 4;
    case 'queued':
      return 3;
    case 'blocked_runtime':
      return 2;
    case 'failed':
      return 1;
    case 'completed':
      return 0;
    default:
      return -1;
  }
}

async function waitForWorkflowRun(runId: string, timeoutMs = 60000): Promise<WorkflowRunSummary> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown = null;

  while (Date.now() < deadline) {
    try {
      return await getWorkflowRun(runId);
    } catch (error: unknown) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }

  throw lastError instanceof Error ? lastError : new Error(`Pipeline run ${runId} did not become visible in time.`);
}

async function hydrateWorkflowRun(manifest: PipelineManifest): Promise<WorkflowRunSummary> {
  const paths = manifest.paths || {};
  let appliedRows: Record<string, string>[] = [];
  try {
    const dbApplied = await query('SELECT * FROM applied_jobs WHERE run_id = ? ORDER BY id ASC', [manifest.run_id]);
    if (dbApplied && dbApplied.length > 0) {
      appliedRows = dbApplied.map(row => ({
        'Company Name': row.company,
        'Position': row.title,
        'Submitted': row.status,
        'Date': row.applied_at,
        'HR Name': '',
        'Job Link': row.job_url,
      }));
    } else {
      appliedRows = await readCsvIfExists(paths.applied_csv);
    }
  } catch (e) {
    console.error('Failed to load applied jobs from DB:', e);
    appliedRows = await readCsvIfExists(paths.applied_csv);
  }
  const recruiterRows = await readCsvIfExists(paths.recruiters_csv);
  const sendReportRows = await readCsvIfExists(paths.send_report_csv);
  const contacts = mapContacts(manifest.run_id, recruiterRows);
  const counts = buildCounts(manifest, appliedRows, recruiterRows, contacts);
  const blockedReason = manifest.status === 'blocked_runtime'
    ? cleanString(manifest.last_error) || cleanString(manifest.note)
    : '';
  const noSendableReason = manifest.status === 'waiting_login'
    ? cleanString(manifest.last_error) || cleanString(manifest.note)
    : blockedReason || (counts.sendableRows > 0 ? '' : cleanString(manifest.note));

  return {
    runId: manifest.run_id,
    status: manifest.status,
    currentStage: pickCurrentStage(manifest.status),
    updatedAt: manifest.updated_at,
    createdAt: manifest.created_at,
    note: cleanString(manifest.note),
    lastError: summarizeLastError(manifest.last_error),
    retryEligible: manifest.status === 'waiting_login',
    readyToSend: manifest.status !== 'blocked_runtime' && counts.dedupedSendableRows > 0,
    setupRequired: manifest.status === 'blocked_runtime',
    blockedReason,
    noSendableReason,
    runDir: paths.run_dir || '',
    recruitersCsvPath: paths.recruiters_csv || '',
    stageStates: buildStageStates(manifest, counts),
    counts,
    artifacts: buildArtifacts(manifest),
    automation: manifest.automation ?? null,
    liveStatus: manifest.live_status ? {
      currentUrl: manifest.live_status.current_url,
      pageTitle: manifest.live_status.page_title,
      loginRequired: manifest.live_status.login_required,
      checkpointRequired: manifest.live_status.checkpoint_required,
      jobCardsCount: manifest.live_status.job_cards_count,
      jobDetailsCount: manifest.live_status.job_details_count,
      easyApplyCount: manifest.live_status.easy_apply_count,
      appliedCount: manifest.live_status.applied_count,
      lastScreenshot: manifest.live_status.last_screenshot,
      latestLog: manifest.live_status.latestLog,
      latestError: manifest.live_status.latestError,
    } : undefined,
    logs: await getLatestLogs(manifest.run_id, 100),
    contacts,
    preview: {
      appliedJobs: mapAppliedPreview(appliedRows),
      recruiters: mapRecruiterPreview(recruiterRows),
      emailLogs: mapSendReportPreview(sendReportRows),
    },
  };
}

async function readManifestByRunId(runId: string): Promise<PipelineManifest> {
  try {
    const rows = await query('SELECT * FROM runs WHERE id = ?', [runId]);
    if (rows && rows.length > 0) {
      return mapDbRowToManifest(rows[0]);
    }
  } catch (e) {
    console.error(`[Pipeline] Failed to read manifest from DB for ${runId}:`, e);
  }


  const manifestPath = path.join(META_ROOT, `${runId}.json`);
  const manifest = await safeReadManifest(manifestPath);
  if (!manifest) {
    throw new Error(`Pipeline run not found: ${runId}`);
  }
  return manifest;
}

async function writeManifest(runId: string, manifest: PipelineManifest): Promise<void> {
  const manifestPath = path.join(META_ROOT, `${runId}.json`);
  await fs.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
}

function assertWithinPipelineRoot(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  const pipelineRootWithSep = `${path.resolve(PIPELINE_ROOT)}${path.sep}`;
  if (!resolved.startsWith(pipelineRootWithSep) && resolved !== path.resolve(PIPELINE_ROOT)) {
    throw new Error('Requested artifact is outside the pipeline workspace.');
  }
  return resolved;
}

function resolveArtifactPath(manifest: PipelineManifest, artifactKey: PipelineArtifactSummary['key']): string {
  const mapping: Record<PipelineArtifactSummary['key'], string | undefined> = {
    appliedCsv: manifest.paths.applied_csv,
    recruitersCsv: manifest.paths.recruiters_csv,
    sendReportCsv: manifest.paths.send_report_csv,
    linkedinStdout: manifest.paths.linkedin_stdout_log,
    linkedinStderr: manifest.paths.linkedin_stderr_log,
    rocketreachStdout: manifest.paths.rocketreach_stdout_log,
    rocketreachStderr: manifest.paths.rocketreach_stderr_log,
  };

  const targetPath = mapping[artifactKey];
  if (!targetPath) {
    throw new Error(`Artifact is unavailable for run ${manifest.run_id}.`);
  }
  return assertWithinPipelineRoot(targetPath);
}

function rowText(row: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) {
    const value = row[key];
    if (typeof value === 'string' && value.trim()) {
      return value;
    }
    if (typeof value === 'number' || typeof value === 'boolean') {
      return String(value);
    }
  }
  return '';
}

function mapDbRowToManifest(row: Record<string, unknown>): PipelineManifest {
  const run_id = rowText(row, 'id', 'run_id');
  const status = rowText(row, 'status') as PipelineRunStatus;
  const created_at = rowText(row, 'created_at');
  const updated_at = rowText(row, 'updated_at');
  const note = rowText(row, 'note');
  const last_error = rowText(row, 'last_error');
  const email_total = toInt(row.email_total ?? row.emailtotal);
  const email_sent = toInt(row.email_sent ?? row.emailsent);
  const email_failed = toInt(row.email_failed ?? row.emailfailed);
  const appliedRows = toInt(row.appliedRows ?? row.appliedrows);

  return {
    run_id,
    status,
    created_at,
    updated_at,
    note,
    last_error,
    email_stats: {
      total: email_total,
      sent: email_sent,
      failed: email_failed,
    },
    appliedRows,
    automation: {
      jobs_applied: appliedRows,
      external_links_logged: 0,
      rows_written_to_applied_csv: appliedRows,
      rows_missing_hr_profile: 0,
      failed_jobs: 0,
      skipped_jobs: 0,
      unexpected_failure: status === 'failed',
    },
    paths: {
      run_dir: rowText(row, 'run_dir', 'rundir'),
      applied_csv: rowText(row, 'applied_csv_path', 'appliedcsvpath'),
      recruiters_csv: rowText(row, 'recruiters_csv_path', 'recruiterscsvpath'),
      send_report_csv: rowText(row, 'send_report_path', 'sendreportpath'),
      manifest_json: rowText(row, 'manifest_path', 'manifestpath'),
      logs_dir: rowText(row, 'log_dir', 'logdir'),
      linkedin_stdout_log: rowText(row, 'linkedin_stdout_log', 'linkedinstdoutlog'),
      linkedin_stderr_log: rowText(row, 'linkedin_stderr_log', 'linkedinstderrlog'),
      rocketreach_stdout_log: rowText(row, 'rocketreach_stdout_log', 'rocketreachstdoutlog'),
      rocketreach_stderr_log: rowText(row, 'rocketreach_stderr_log', 'rocketreachstderrlog'),
    },
    live_status: {
      current_url: '',
      page_title: '',
      login_required: status === 'waiting_login',
      checkpoint_required: false,
      job_cards_count: 0,
      job_details_count: 0,
      easy_apply_count: 0,
      applied_count: appliedRows,
      last_screenshot: '',
      latestLog: note,
      latestError: last_error,
    }
  };
}

export async function findWorkflowDashboard(limit = 8): Promise<WorkflowDashboardPayload> {
  try {
    let manifests: PipelineManifest[] = [];
    try {
      const rows = await query('SELECT * FROM runs ORDER BY created_at DESC LIMIT 25');
      manifests = (rows || []).map(mapDbRowToManifest);
    } catch (e) {
      console.error('[Dashboard] Failed to query runs from database:', e);
      const manifestPaths = await listManifestPaths();
    // Optimization: Only read and process the most recent 25 manifests to avoid 502 timeouts on Render
      manifests = (await Promise.all(manifestPaths.slice(0, 25).map((manifestPath) => safeReadManifest(manifestPath))))
      .filter((manifest): manifest is PipelineManifest => Boolean(manifest))
      .sort((left, right) => right.updated_at.localeCompare(left.updated_at));
    }

    const latestFailure = manifests.find((manifest) => isActionableFailure(manifest)) ?? null;
    const hydratedRuns = await Promise.all(manifests.slice(0, Math.min(limit, manifests.length)).map((manifest) => hydrateWorkflowRun(manifest)));
    const activeRun = hydratedRuns
      .slice()
      .sort((left, right) => {
        const priorityDiff = buildActiveRunPriority(right.status) - buildActiveRunPriority(left.status);
        if (priorityDiff !== 0) {
          return priorityDiff;
        }
        return right.updatedAt.localeCompare(left.updatedAt);
      })[0] ?? null;

    return {
      activeRun,
      recentRuns: hydratedRuns,
      latestFailure: latestFailure ? summarizeFailure(latestFailure) : null,
      preview: {
        applied_csv: activeRun?.preview?.appliedJobs ?? [],
        recruiter_csv: activeRun?.preview?.recruiters ?? [],
        email_logs: activeRun?.preview?.emailLogs ?? []
      },
      artifacts: {
        applied_csv: activeRun?.artifacts?.find(a => a.key === 'appliedCsv') ?? null,
        recruiter_csv: activeRun?.artifacts?.find(a => a.key === 'recruitersCsv') ?? null,
        email_log_csv: activeRun?.artifacts?.find(a => a.key === 'sendReportCsv') ?? null
      }
    };
  } catch (e) {
    console.error('[Dashboard] Failed to load dashboard:', e);
    return {
      activeRun: null,
      recentRuns: [],
      latestFailure: null,
      preview: {
        applied_csv: [],
        recruiter_csv: [],
        email_logs: []
      },
      artifacts: {
        applied_csv: null,
        recruiter_csv: null,
        email_log_csv: null
      }
    };
  }
}

export async function findLatestPipelineRun(): Promise<LatestPipelinePayload> {
  try {
    const manifestPaths = await listManifestPaths();
    // Optimization: Only scan the most recent 25 runs for the 'latest' actionable run
    const manifests = await Promise.all(manifestPaths.slice(0, 25).map((manifestPath) => safeReadManifest(manifestPath)));
    const resolvedManifests = manifests.filter((manifest): manifest is PipelineManifest => Boolean(manifest));
    const latestFailure = resolvedManifests
      .filter((manifest) => isActionableFailure(manifest))
      .sort((left, right) => right.updated_at.localeCompare(left.updated_at))[0] ?? null;

    const eligible = resolvedManifests
      .filter((manifest) => ['waiting_review', 'waiting_login', 'sending', 'blocked_runtime'].includes(manifest.status))
      .sort((left, right) => right.updated_at.localeCompare(left.updated_at));

    for (const manifest of eligible) {
      if (manifest.status === 'blocked_runtime') {
        return {
          run: summarizeRun(manifest, [], []),
          contacts: [],
          latestFailure: latestFailure ? summarizeFailure(latestFailure) : null,
        };
      }

      try {
        const { rows, contacts } = await readRecruiterCsv(manifest.paths.recruiters_csv, manifest.run_id);
        return {
          run: summarizeRun(manifest, rows, contacts),
          contacts,
          latestFailure: latestFailure ? summarizeFailure(latestFailure) : null,
        };
      } catch {
        continue;
      }
    }

    return {
      run: null,
      contacts: [],
      latestFailure: latestFailure ? summarizeFailure(latestFailure) : null,
    };
  } catch {
    return { run: null, contacts: [], latestFailure: null };
  }
}

async function readRunData(runId: string): Promise<{ manifest: PipelineManifest; rows: Record<string, string>[]; contacts: ContactRow[] }> {
  const manifest = await readManifestByRunId(runId);
  const { rows, contacts } = await readRecruiterCsv(manifest.paths.recruiters_csv, runId);
  return {
    manifest,
    rows,
    contacts,
  };
}

export async function writeSendReport(runId: string, logs: EmailLog[]): Promise<string> {
  const { manifest, contacts } = await readRunData(runId);
  const contactByEmail = new Map(contacts.map((contact) => [contact.email.toLowerCase(), contact]));
  const lines = [
    'Timestamp,Email,Success,Error,Message ID,Name,Company,Position,Job Link',
  ];

  for (const log of logs) {
    const contact = contactByEmail.get(log.email.toLowerCase());
    const row = [
      log.timestamp || '',
      log.email || '',
      log.success ? 'true' : 'false',
      log.error || '',
      log.messageId || '',
      contact?.name || '',
      contact?.company || '',
      contact?.position || '',
      contact?.jobLink || '',
    ].map((value) => csvEscape(String(value)));
    lines.push(row.join(','));
  }

  await fs.mkdir(REPORTS_ROOT, { recursive: true });
  await fs.writeFile(manifest.paths.send_report_csv, `${lines.join('\n')}\n`, 'utf8');
  return manifest.paths.send_report_csv;
}

export async function updatePipelineRunStatus(runId: string, status: PipelineRunStatus, note: string): Promise<void> {
  // Update in database
  try {
    await query(
      'UPDATE runs SET status = ?, note = ?, updated_at = ? WHERE id = ?',
      [status, note, new Date().toISOString(), runId]
    );
  } catch (e) {
    console.error(`[Pipeline] Failed to update pipeline status in DB for ${runId}:`, e);
  }

  // Update in manifest file
  try {
    const manifestPath = path.join(META_ROOT, `${runId}.json`);
    const content = await fs.readFile(manifestPath, 'utf8').catch(() => null);
    if (content) {
      const manifest = JSON.parse(content);
      manifest.status = status;
      manifest.note = note;
      manifest.updated_at = new Date().toISOString();
      await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2));
    }
  } catch (e) {
    console.error(`[Pipeline] Failed to update manifest file for ${runId}:`, e);
  }

}

export async function appendPipelineLog(runId: string, level: string, message: string): Promise<void> {
  if (!runId.trim() || !message.trim()) {
    return;
  }

  try {
    await execute(
      'INSERT INTO automation_logs (run_id, level, message, created_at) VALUES (?, ?, ?, ?)',
      [runId, level, message, new Date().toISOString()]
    );
  } catch (error) {
    console.error(`[Pipeline] Failed to append automation log for ${runId}:`, error);
  }

  try {
    const manifestPath = path.join(META_ROOT, `${runId}.json`);
    const content = await fs.readFile(manifestPath, 'utf8').catch(() => null);
    if (!content) {
      return;
    }
    const manifest = JSON.parse(content) as PipelineManifest;
    manifest.live_status = {
      ...(manifest.live_status || {}),
      latestLog: message,
    };
    manifest.updated_at = new Date().toISOString();
    await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2));
  } catch (error) {
    console.error(`[Pipeline] Failed to update latest log in manifest for ${runId}:`, error);
  }
}

















export async function getWorkflowRun(runId: string): Promise<WorkflowRunSummary> {
  const manifest = await readManifestByRunId(runId);
  return hydrateWorkflowRun(manifest);
}

export async function getArtifactForRun(runId: string, artifactKey: PipelineArtifactSummary['key']) {
  const manifest = await readManifestByRunId(runId);
  const artifactPath = resolveArtifactPath(manifest, artifactKey);
  if (!(await fileExists(artifactPath))) {
    throw new Error(`Artifact file does not exist for run ${runId}.`);
  }

  return {
    filePath: artifactPath,
    fileName: path.basename(artifactPath),
  };
}

// Kept for the legacy attached-process path used by older deployments.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
async function launchAutomationProcess(runId: string, args: string[]): Promise<void> {
  const logFile = path.join(PIPELINE_ROOT, runId, 'automation.log');
  await fs.mkdir(path.dirname(logFile), { recursive: true });

  console.log(`[Pipeline] Launching attached process with live stdout/stderr for ${runId}...`);
  const bin = IS_CONTAINER_RUNTIME ? 'python3' : PYTHON_BIN;
  const cwd = IS_CONTAINER_RUNTIME ? '/app' : WORKSPACE_ROOT;
  const dataDir = IS_CONTAINER_RUNTIME ? SHARED_DATA_DIR : PIPELINE_ROOT;
  
  console.log(`[Pipeline] Command: ${bin} -u ${args.join(' ')}`);
  console.log(`[Pipeline] PIPELINE_DATA_DIR: ${dataDir}`);

  // Kill any existing zombie processes for this runId (crucial for container runtimes)
  try {
    const cp = require('child_process');
    if (process.platform === 'win32') {
      cp.execSync(`wmic process where "commandline like '%${runId}%' and name='python.exe'" call terminate`, { stdio: 'ignore' });
      // We don't forcefully kill chrome on Windows as it might kill the user's personal browser
    } else {
      cp.execSync(`pkill -f "${runId}"`, { stdio: 'ignore' });
      // In container environments, kill any orphaned chrome/chromedriver to release profile locks
      try { cp.execSync(`pkill -f chrome`, { stdio: 'ignore' }); } catch (e) {}
      try { cp.execSync(`pkill -f chromedriver`, { stdio: 'ignore' }); } catch (e) {}
    }
  } catch (err) {
    // Ignore errors if no processes are found
  }

  // Force unbuffered Python output
  const child = spawn(
    bin,
    ['-u', ...args],
    {
      cwd: cwd,
      detached: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        PYTHONUNBUFFERED: '1',
        PYTHONPATH: IS_CONTAINER_RUNTIME ? '/app' : WORKSPACE_ROOT,
        PIPELINE_DATA_DIR: dataDir,
        PIPELINE_ROOT: dataDir,
        BROWSER_PROFILE_DIR: path.join(dataDir, runId, 'browser-profile'),
        HEADLESS: process.env.HEADLESS === 'false' ? 'false' : 'true',
        PIPELINE_CHROME_HEADLESS: process.env.PIPELINE_CHROME_HEADLESS === 'false' ? 'false' : 'true',
        PIPELINE_RUN_IN_BACKGROUND: process.env.PIPELINE_RUN_IN_BACKGROUND === 'false' ? 'false' : 'true',
      },
    }
  );

  const pid = child.pid;
  console.log(`[Pipeline] AUTOMATION_PROCESS_SPAWNED pid=${pid}`);

  let started = false;
  let lastActivityAt = Date.now();
  let stdoutBuffer = '';

  const STAGE_MATCHERS: Array<{ pattern: string; status: PipelineRunStatus; note: string }> = [
    { pattern: 'SCRIPT_STARTED: pipeline.run_once', status: 'running', note: 'Automation script confirmed running.' },
    { pattern: 'LINKEDIN_STAGE_STARTED', status: 'starting', note: 'Preparing LinkedIn automation...' },
    { pattern: 'LINKEDIN_COMMAND_STARTED', status: 'starting', note: 'LinkedIn automation command started.' },
    { pattern: 'Browser launch started', status: 'starting', note: 'Launching Chrome browser...' },
    { pattern: 'Chrome is ready', status: 'browser_launched', note: 'Chrome browser is ready.' },
    { pattern: 'LinkedIn opened', status: 'browser_launched', note: 'LinkedIn opened, checking session...' },
    { pattern: 'LINKEDIN_PAGE_LOADED', status: 'linkedin_loaded', note: 'LinkedIn page loaded successfully.' },
    { pattern: 'MANUAL_LOGIN_REQUIRED', status: 'manual_login_required', note: 'LinkedIn manual login is required. Please log in using the Chrome browser.' },
    { pattern: 'Now searching for', status: 'applying', note: 'Searching for jobs...' },
    { pattern: 'Trying target job', status: 'applying', note: 'Applying to target job...' },
    { pattern: 'APPLY_ATTEMPT_STARTED', status: 'applying', note: 'Filling application form...' },
    { pattern: 'APPLICATION_SUBMITTED', status: 'applying', note: 'Job application submitted successfully.' },
    { pattern: 'LinkedIn stage summary', status: 'completed', note: 'LinkedIn automation finished.' },
  ];

  let commandStarted = false;
  let browserStarted = false;
  let linkedinLoaded = false;
  let manualLoginWaiting = false;
  const processStartedAt = Date.now();

  const checkTimeouts = setInterval(() => {
    const now = Date.now();
    const idleSeconds = (now - lastActivityAt) / 1000;
    const runtimeSeconds = (now - processStartedAt) / 1000;

    // Timeout: Command failed to start at all
    if (!commandStarted && runtimeSeconds > 30) {
       handleFailure('LinkedIn automation command did not start within 30 seconds.');
    }
    // Timeout: Browser launch stuck
    if (commandStarted && !browserStarted && runtimeSeconds > 60) {
       handleFailure('Chrome failed to launch within 60 seconds.');
    }
    // Timeout: LinkedIn load stuck
    if (browserStarted && !linkedinLoaded && runtimeSeconds > 90) {
       handleFailure('LinkedIn did not load within 90 seconds.');
    }
    // Timeout: Stuck in starting state with no progress
    if (!started && idleSeconds > 20) {
       handleFailure('Automation failed to progress past "starting" within 20 seconds.');
    }
    // Global idle timeout: No progress during application
    // If waiting for manual login, allow up to 15 minutes (900 seconds)
    const timeoutLimit = manualLoginWaiting ? 900 : 180;
    if (idleSeconds > timeoutLimit) {
       handleFailure(`Automation stalled with no progress for ${timeoutLimit} seconds.`);
    }
  }, 5000);

  function handleFailure(reason: string) {
    clearInterval(checkTimeouts);
    if (!child.killed) child.kill();
    updatePipelineRunStatus(runId, 'failed', reason);
    console.error(`[Pipeline] RUN_FAILED runId=${runId} reason=${reason}`);
  }

  child.stdout.on('data', async (data: Buffer) => {
    const chunk = data.toString();
    stdoutBuffer += chunk;
    lastActivityAt = Date.now();

    // Append to log file
    try {
      await fs.appendFile(logFile, chunk);
    } catch { /* ignore */ }

    // Process complete lines
    const lines = stdoutBuffer.split(/\r?\n/);
    stdoutBuffer = lines.pop() || '';

    for (const line of lines) {
      console.log('[automation stdout]', line);

      // Status markers
      if (line.includes('LINKEDIN_COMMAND_STARTED') || line.includes('SCRIPT_STARTED: pipeline.run_once')) {
        commandStarted = true;
      }
      if (line.includes('Browser launch started')) browserStarted = true;
      if (line.includes('LINKEDIN_PAGE_LOADED') || line.includes('MANUAL_LOGIN_WAITING') || line.includes('LOGIN_REQUIRED=')) {
          linkedinLoaded = true;
      }

      // Check for stage transitions
      for (const matcher of STAGE_MATCHERS) {
        if (line.includes(matcher.pattern)) {
          if (matcher.status === 'running') started = true;
          try {
            updatePipelineRunStatus(runId, matcher.status, matcher.note);
          } catch { /* ignore */ }
        }
      }

      if (line.includes('MANUAL_LOGIN_WAITING')) {
        manualLoginWaiting = true;
      }
      if (line.includes('CONTINUING_JOB_APPLY') || line.includes('LOGIN_SUCCESS')) {
        manualLoginWaiting = false;
      }

      // Live status updates from signals
      const liveUpdate: LiveStatusUpdate = {};

      if (line.includes('LINKEDIN_PAGE_LOADED')) {
        const matchUrl = line.match(/CURRENT_URL=([^\s|]+)/);
        const matchTitle = line.match(/PAGE_TITLE=([^|]+)/);
        if (matchUrl) { liveUpdate.current_url = matchUrl[1]; }
        if (matchTitle) { liveUpdate.page_title = matchTitle[1].trim(); }
      }
      if (line.includes('LOGIN_REQUIRED=')) {
        const required = line.includes('LOGIN_REQUIRED=true');
        // If it's explicitly waiting for manual login, DO NOT fail!
        const isWaitingForManual = line.includes('MANUAL_LOGIN_WAITING') || manualLoginWaiting;
        if (required && !isWaitingForManual) {
           // We let the python script handle manual login fallback!
           // handleFailure('LinkedIn session invalid or verification required.');
        }
      }
      if (line.includes('CHECKPOINT_REQUIRED=true')) {
        const isWaitingForManual = line.includes('MANUAL_LOGIN_WAITING') || manualLoginWaiting;
        if (!isWaitingForManual) {
          // handleFailure('LinkedIn security checkpoint detected.');
        }
      }
      if (line.includes('JOB_CARDS_FOUND=')) {
        const match = line.match(/JOB_CARDS_FOUND=(\d+)/);
        if (match) { 
          const count = parseInt(match[1]);
          liveUpdate.job_cards_count = count; 
          if (count === 0 && linkedinLoaded) {
             handleFailure('No LinkedIn job cards found.');
          }
        }
      }
      if (line.includes('EASY_APPLY_BUTTONS_FOUND=')) {
        const match = line.match(/EASY_APPLY_BUTTONS_FOUND=(\d+)/);
        if (match) { 
          const count = parseInt(match[1]);
          liveUpdate.easy_apply_count = count; 
          if (count === 0 && linkedinLoaded && line.includes('JOB_CARDS_FOUND=')) {
             // Only fail if we actually looked at cards and found 0 easy apply
             // (Some pages might load cards but buttons come later, so this is sensitive)
          }
        }
      }
      if (line.includes('APPLIED_ROWS_UPDATED=')) {
        const match = line.match(/APPLIED_ROWS_UPDATED=(\d+)/);
        if (match) { 
          liveUpdate.applied_count = parseInt(match[1], 10); 
        }
      }
      if (line.includes('SCREENSHOT_PATH=')) {
        const match = line.match(/SCREENSHOT_PATH=(.+)/);
        if (match) { liveUpdate.last_screenshot = match[1].trim(); }
      }
      if (line.includes('No Easy Apply jobs found')) {
        handleFailure('No Easy Apply jobs found.');
      }

      // Update Manifest with live status and latest log line
      try {
        const manifest = await readManifestByRunId(runId);
        if (manifest) {
          manifest.live_status = {
            ...(manifest.live_status || {}),
            ...liveUpdate,
            latestLog: line
          };
          const appliedCount = toInt(liveUpdate.applied_count);
          if (appliedCount > 0) {
            manifest.appliedRows = appliedCount;
            manifest.automation = {
              ...(manifest.automation || {}),
              jobs_applied: appliedCount,
            };
          }
          await writeManifest(runId, manifest);
        }
      } catch { /* ignore */ }
    }
  });

  child.stderr.on('data', async (data: Buffer) => {
    const chunk = data.toString();
    console.error('[automation stderr]', chunk);
    lastActivityAt = Date.now();
    try {
      await fs.appendFile(logFile, chunk);
      const manifest = await readManifestByRunId(runId);
      if (manifest) {
        manifest.live_status = {
          ...(manifest.live_status || {}),
          latestError: chunk.trim().split('\n').pop() || ''
        };
        await writeManifest(runId, manifest);
      }
    } catch { /* ignore */ }
  });

  child.on('error', (err) => {
    clearInterval(checkTimeouts);
    console.error(`[Pipeline] AUTOMATION_PROCESS_ERROR ${err.stack}`);
    updatePipelineRunStatus(runId, 'failed', `Automation process error: ${err.message}`);
  });

  child.on('close', (code) => {
    clearInterval(checkTimeouts);
    console.log(`[Pipeline] AUTOMATION_PROCESS_EXIT code=${code}`);
    if (code !== 0 && code !== null) {
      updatePipelineRunStatus(runId, 'failed', `Automation process exited with code ${code}.`);
    }
  });
}

async function pickDefaultAutomationConfigPath(): Promise<string> {
  const configuredPath = process.env.PIPELINE_AUTOMATION_CONFIG_PATH?.trim();
  if (configuredPath) {
    return path.resolve(configuredPath);
  }
  if (await fileExists(PIPELINE_ENV_PATH)) {
    return PIPELINE_ENV_PATH;
  }
  if (await fileExists(LINKEDIN_LEGACY_CONFIG_PATH)) {
    return LINKEDIN_LEGACY_CONFIG_PATH;
  }
  return '';
}

function assertConfigPathAllowed(configPath: string): string {
  if (!configPath.trim()) {
    return '';
  }
  const resolved = path.resolve(configPath);
  const workspaceRootWithSep = `${path.resolve(WORKSPACE_ROOT)}${path.sep}`;
  if (!resolved.startsWith(workspaceRootWithSep) && resolved !== path.resolve(WORKSPACE_ROOT)) {
    throw new Error('Automation config must be inside the workspace.');
  }
  return resolved;
}

function runPythonJson<T>(script: string, input?: unknown): T {
  const result = spawnSync(PYTHON_BIN, ['-c', script], {
    cwd: WORKSPACE_ROOT,
    encoding: 'utf8',
    input: input === undefined ? undefined : JSON.stringify(input),
  });

  if (result.status !== 0) {
    const detail = result.stderr?.trim() || result.stdout?.trim();
    throw new Error(detail || 'Python helper failed.');
  }

  return JSON.parse(result.stdout.trim() || '{}') as T;
}

function loadEditableConfig(): EditableLinkedInConfig {
  return runPythonJson<EditableLinkedInConfig>([
    'import json',
    'from pipeline.config import load_editable_linkedin_config',
    'print(json.dumps(load_editable_linkedin_config()))',
  ].join('; '));
}

export async function getWorkflowConfig(): Promise<WorkflowConfigPayload> {
  if (IS_VERCEL_RUNTIME) {
    return {
      configPath: '',
      summary: {
        error: 'Connect your local bridge URL to load and save Python automation settings from this SaaS dashboard.',
        source: 'vercel-saas-mode',
        linkedin: {
          mode: 'saved_session',
          auto_login: false,
          safe_mode: true,
          username_configured: false,
        },
      },
      editable: { files: {} },
    };
  }

  const configPath = await pickDefaultAutomationConfigPath();
  const summary = runPythonJson<WorkflowAutomationSummary>([
    'import json',
    'from pipeline.config import load_automation_summary',
    'print(json.dumps(load_automation_summary(r"""' + configPath.replaceAll('\\', '\\\\').replaceAll('"""', '\\"\\"\\"') + '""")))',
  ].join('; '));

  return {
    configPath,
    summary,
    editable: loadEditableConfig(),
  };
}

export async function saveWorkflowConfig(updates: EditableLinkedInConfigUpdates): Promise<WorkflowConfigPayload> {
  if (IS_VERCEL_RUNTIME) {
    throw new Error('Connect a local bridge URL before saving Python automation settings from Vercel.');
  }

  runPythonJson<EditableLinkedInConfig>([
    'import json, sys',
    'from pipeline.config import update_editable_linkedin_config',
    'payload=json.load(sys.stdin)',
    'print(json.dumps(update_editable_linkedin_config(None, payload)))',
  ].join('; '), updates);
  return getWorkflowConfig();
}

export async function getLatestLogs(runId: string, maxLines = 100): Promise<string[]> {
  try {
    const logRows = await query(
      'SELECT message, level FROM automation_logs WHERE run_id = ? ORDER BY id ASC',
      [runId]
    );
    if (logRows && logRows.length > 0) {
      return logRows.map(row => row.message);
    }
  } catch (e) {
    console.error(`[Pipeline] Failed to query logs from DB for ${runId}:`, e);
  }


  const logFile = path.join(PIPELINE_ROOT, runId, 'automation.log');
  if (!(await fileExists(logFile))) {
    return [];
  }
  try {
    const content = await fs.readFile(logFile, 'utf8');
    const lines = content.split(/\r?\n/).filter(Boolean);
    return lines.slice(-maxLines);
  } catch (e) {
    console.error(`[Pipeline] Failed to read logs for ${runId}:`, e);
    return [];
  }
}

export async function startPipelineRun(configPath?: string): Promise<{ runId: string; run: WorkflowRunSummary }> {
  if (IS_VERCEL_RUNTIME) {
    throw new Error('Connect a local bridge URL before starting browser automation from Vercel.');
  }

  await assertDefaultResumeUploaded();

  // 1. Concurrency Check: Prevent multiple overlapping runs
  try {
    const dashboard = await findWorkflowDashboard(10);
    const active = dashboard.activeRun;
    if (active && ['starting', 'running', 'browser_launched', 'linkedin_loaded', 'applying', 'linkedin_running', 'rocketreach_running', 'email_running'].includes(active.status)) {
       // Check if the run is stale (no update for > 5 minutes)
       const lastUpdate = new Date(active.updatedAt).getTime();
       const now = Date.now();
       const staleThreshold = 5 * 60 * 1000; // 5 minutes
       
       if (now - lastUpdate > staleThreshold) {
         console.warn(`[Pipeline] STALE RUN DETECTED: Run ${active.runId} has not updated for ${Math.round((now - lastUpdate) / 1000)}s. Force-failing it.`);
         updatePipelineRunStatus(active.runId, 'failed', 'Run aborted because it became stale (no activity for 5+ minutes).');
       } else {
         console.warn(`[Pipeline] BLOCKING START: A run is already active (${active.runId} status=${active.status})`);
         throw new Error(`Automation already running (ID: ${active.runId}). Please wait for it to finish or use Reset.`);
       }
    }
  } catch (e) {
    if (e instanceof Error && e.message.includes('already running')) throw e;
    console.error('[Pipeline] Error checking active runs:', e);
  }

  const runId = 'run-ui-external';
  const resolvedConfigPath = assertConfigPathAllowed(configPath ?? await pickDefaultAutomationConfigPath());
  
  console.log(`[Pipeline] Initializing fresh run: ${runId}`);
  const args = ['-m', 'pipeline.run_once', '--fresh', '--run-id', runId];
  if (resolvedConfigPath) {
    args.push('--config', resolvedConfigPath);
  }

  // 2. Pre-create the directory and MANIFEST (Task 2)
  const runDir = path.join(RUNS_ROOT, runId);
  const logsDir = path.join(LOGS_ROOT, runId);
  await fs.mkdir(runDir, { recursive: true });
  await fs.mkdir(logsDir, { recursive: true });
  await fs.mkdir(META_ROOT, { recursive: true });

  const manifest = {
    run_id: runId,
    status: 'starting',
    updated_at: new Date().toISOString(),
    created_at: new Date().toISOString(),
    note: 'Starting automation process...',
    paths: {
      run_dir: runDir,
      applied_csv: path.join(runDir, 'applied_jobs.csv'),
      external_jobs_csv: path.join(runDir, 'external_jobs.csv'),
      recruiters_csv: path.join(runDir, 'recruiters.csv'),
      send_report_csv: path.join(REPORTS_ROOT, `${runId}.csv`),
      manifest_json: path.join(META_ROOT, `${runId}.json`),
      logs_dir: logsDir,
      linkedin_stdout_log: path.join(logsDir, 'linkedin.stdout.log'),
      linkedin_stderr_log: path.join(logsDir, 'linkedin.stderr.log'),
      rocketreach_stdout_log: path.join(logsDir, 'rocketreach.stdout.log'),
      rocketreach_stderr_log: path.join(logsDir, 'rocketreach.stderr.log'),
    }
  };
  await fs.writeFile(path.join(META_ROOT, `${runId}.json`), JSON.stringify(manifest, null, 2));

  // Initialize in DB too via mark_status (Task 4)
  try {
    const now = new Date().toISOString();
    await execute(`
      INSERT INTO runs (
        id, status, config_path, run_dir, applied_csv_path, external_jobs_csv_path,
        recruiters_csv_path, send_report_path, manifest_path, log_dir,
        linkedin_stdout_log, linkedin_stderr_log, rocketreach_stdout_log, rocketreach_stderr_log,
        created_at, updated_at, stage_started_at, stage_finished_at, retry_count,
        email_total, email_sent, email_failed, provider_success_count, no_email_count,
        provider_retry_count, workflow_retry_count, temporal_workflow_id, temporal_task_queue,
        orchestration_backend, last_workflow_rerun_reason, last_failed_stage, note, last_error,
        "linkedinStatus", "rocketReachStatus", "rocketReachReason", "emailStatus",
        "appliedRows", "recruiterRows", "readyToSend", "emailSent"
      ) VALUES (
        ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?
      ) ON CONFLICT(id) DO UPDATE SET status=EXCLUDED.status, updated_at=EXCLUDED.updated_at, note=EXCLUDED.note
    `, [
      runId, 'starting', resolvedConfigPath, runDir, manifest.paths.applied_csv, manifest.paths.external_jobs_csv,
      manifest.paths.recruiters_csv, manifest.paths.send_report_csv, manifest.paths.manifest_json, manifest.paths.logs_dir,
      manifest.paths.linkedin_stdout_log, manifest.paths.linkedin_stderr_log, manifest.paths.rocketreach_stdout_log, manifest.paths.rocketreach_stderr_log,
      now, now, '', '', 0,
      0, 0, 0, 0, 0,
      0, 0, '', '',
      'direct', '', '', 'Spawning automation process...', '',
      'idle', 'idle', '', 'idle',
      0, 0, 0, 0
    ]);
  } catch (e) {
    console.error(`[Pipeline] Failed to insert queued run into DB:`, e);
  }

  // 3. Launch Process Attached (Task 5)
  launchAutomationProcess(runId, args);
  
  const run = await waitForWorkflowRun(runId);
  return { runId, run };
}

export async function resetPipelineRun(): Promise<void> {
  console.log('[Pipeline] Resetting pipeline environment...');
  
  // Kill active python processes
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/F', '/IM', 'python.exe', '/T']);
      spawnSync('taskkill', ['/F', '/IM', 'chrome.exe', '/T']);
    } else {
      spawnSync('pkill', ['-9', '-f', 'pipeline.run_once']);
      spawnSync('pkill', ['-9', '-f', 'python3']);
      spawnSync('pkill', ['-9', '-f', 'chromium']);
      spawnSync('pkill', ['-9', '-f', 'chrome']);
    }
  } catch (e) {
    console.error('[Pipeline] Error killing processes during reset:', e);
  }

  // Clear all queued/running runs in DB to prevent locks
  try {
    await query(`
      UPDATE runs 
      SET status = 'failed', note = 'Run cancelled via manual reset.', updated_at = ? 
      WHERE status IN ('queued', 'starting', 'running', 'browser_launched', 'linkedin_loaded', 'applying', 'linkedin_running', 'rocketreach_running', 'email_running')
    `, [new Date().toISOString()]);
  } catch (e) {
    console.error('[Pipeline] Failed to reset active runs in DB:', e);
  }

  // Clear stale lock if any (e.g. mark running as failed)
  try {
    const dashboard = await findWorkflowDashboard(5);
    if (dashboard.activeRun && ['queued', 'starting', 'running', 'browser_launched', 'linkedin_loaded', 'applying', 'linkedin_running', 'rocketreach_running', 'email_running'].includes(dashboard.activeRun.status)) {
       await updatePipelineRunStatus(dashboard.activeRun.runId, 'failed', 'Run cancelled via manual reset.');
    }
  } catch { /* ignore */ }
}

export async function retryPipelineRun(runId: string): Promise<{ runId: string; run: WorkflowRunSummary }> {
  if (IS_VERCEL_RUNTIME) {
    throw new Error('Connect a local bridge URL before retrying browser automation from Vercel.');
  }
  
  await updatePipelineRunStatus(runId, 'queued', 'Run queued for retry.');
  
  const args = ['-m', 'pipeline.run_once', '--resume', '--run-id', runId];
  launchAutomationProcess(runId, args);

  const run = await waitForWorkflowRun(runId);
  return { runId, run };
}

export async function createManualRecruiterEnrichment(fileName: string, csvBuffer: Buffer): Promise<ManualEnrichmentResult> {
  if (IS_VERCEL_RUNTIME) {
    throw new Error('Connect a local bridge URL before running manual Python enrichment from Vercel.');
  }
  if (!csvBuffer.length) {
    throw new Error('Uploaded CSV file is empty.');
  }

  const runId = buildManualRunId();
  const runDir = path.join(RUNS_ROOT, runId);
  const logsDir = path.join(LOGS_ROOT, runId);
  const inputCsvPath = path.join(runDir, 'applied_jobs.csv');
  const recruitersCsvPath = path.join(runDir, 'recruiters_enriched.csv');
  const stdoutLogPath = path.join(logsDir, 'rocketreach.stdout.log');
  const stderrLogPath = path.join(logsDir, 'rocketreach.stderr.log');
  const manifestPath = path.join(META_ROOT, `${runId}.json`);
  const reportPath = path.join(REPORTS_ROOT, `${runId}.csv`);

  await fs.mkdir(runDir, { recursive: true });
  await fs.mkdir(logsDir, { recursive: true });
  await fs.mkdir(META_ROOT, { recursive: true });
  await fs.mkdir(REPORTS_ROOT, { recursive: true });
  await fs.writeFile(inputCsvPath, csvBuffer);

  const result = spawnSync(
    PYTHON_BIN,
    ['bulk_enrich.py', '--input', inputCsvPath, '--output', recruitersCsvPath],
    {
      cwd: ROCKETREACH_ROOT,
      encoding: 'utf8',
    },
  );

  await fs.writeFile(stdoutLogPath, result.stdout ?? '', 'utf8');
  await fs.writeFile(stderrLogPath, result.stderr ?? '', 'utf8');

  if (result.status !== 0) {
    throw new Error(buildFailureMessage(`RocketReach enrichment failed for ${path.basename(fileName || 'uploaded.csv')}.`, result.stderr ?? '', result.stdout ?? ''));
  }

  const stats = parseStatsPayload(result.stdout ?? '');
  const { contacts } = await readRecruiterCsv(recruitersCsvPath, runId);

  const manifest = {
    run_id: runId,
    status: 'manual_review',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    stage_started_at: '',
    stage_finished_at: '',
    retry_count: 0,
    note: buildManualNote(stats),
    last_error: '',
    paths: {
      run_dir: runDir,
      applied_csv: inputCsvPath,
      recruiters_csv: recruitersCsvPath,
      send_report_csv: reportPath,
      manifest_json: manifestPath,
      logs_dir: logsDir,
      linkedin_stdout_log: path.join(logsDir, 'linkedin.stdout.log'),
      linkedin_stderr_log: path.join(logsDir, 'linkedin.stderr.log'),
      rocketreach_stdout_log: stdoutLogPath,
      rocketreach_stderr_log: stderrLogPath,
    },
    artifacts: {
      applied_csv_exists: true,
      recruiters_csv_exists: true,
      send_report_exists: false,
    },
  };
  await fs.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

  return {
    runDir,
    recruitersCsvPath,
    contacts,
    stats,
  };
}
