import { Pool } from 'pg';
import sqlite3 from 'sqlite3';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

// Fallback environment variable configuration
if (!process.env.HEADLESS) {
  process.env.HEADLESS = 'true';
}
if (!process.env.RUN_WORKER_IN_WEB) {
  process.env.RUN_WORKER_IN_WEB = 'true';
}

const hasDataDir = fs.existsSync('/data');
if (!process.env.PIPELINE_DATA_DIR) {
  process.env.PIPELINE_DATA_DIR = hasDataDir ? '/data/pipeline' : '/app/data/pipeline';
}
if (!process.env.BROWSER_PROFILE_DIR) {
  const hasAppDir = fs.existsSync('/app');
  if (hasAppDir || process.env.RENDER === 'true') {
    process.env.BROWSER_PROFILE_DIR = '/app/data/chrome/linkedin-profile';
  } else if (os.platform() === 'win32') {
    process.env.BROWSER_PROFILE_DIR = path.join(os.tmpdir(), 'chrome-profile');
  } else {
    process.env.BROWSER_PROFILE_DIR = '/tmp/chrome-profile';
  }
}
if (!process.env.LOG_DIR) {
  process.env.LOG_DIR = hasDataDir ? '/data/logs' : '/app/data/logs';
}
if (!process.env.SQLITE_DB_PATH) {
  process.env.SQLITE_DB_PATH = '/app/data/app.db';
}

// Automatically create persistent folders if missing
try {
  const persistentDirs = [
    process.env.PIPELINE_DATA_DIR,
    process.env.BROWSER_PROFILE_DIR,
    process.env.LOG_DIR,
    path.dirname(process.env.SQLITE_DB_PATH)
  ];
  for (const dir of persistentDirs) {
    if (dir && !fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }
} catch (e) {
  console.error('[DB] Failed to ensure persistent directories:', e);
}


export function getDbPathOrUrl(): { isPostgres: boolean; pathOrUrl: string } {
  const dbUrl = process.env.DATABASE_URL?.trim();
  if (dbUrl && (dbUrl.startsWith('postgres://') || dbUrl.startsWith('postgresql://'))) {
    return { isPostgres: true, pathOrUrl: dbUrl };
  }

  // Use SQLITE_DB_PATH env var first
  const sqliteEnvPath = process.env.SQLITE_DB_PATH?.trim();
  if (sqliteEnvPath) {
    return { isPostgres: false, pathOrUrl: sqliteEnvPath };
  }

  // Fallback to SQLite
  return { isPostgres: false, pathOrUrl: '/app/data/app.db' };
}

const { isPostgres, pathOrUrl } = getDbPathOrUrl();

let pgPool: Pool | null = null;
let sqliteDb: sqlite3.Database | null = null;

if (isPostgres) {
  pgPool = new Pool({
    connectionString: pathOrUrl,
    ssl: pathOrUrl.includes('localhost') || pathOrUrl.includes('127.0.0.1') ? false : { rejectUnauthorized: false }
  });
} else {
  // Ensure the directory for SQLite DB exists
  const dir = path.dirname(pathOrUrl);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  sqliteDb = new sqlite3.Database(pathOrUrl);
}


export function convertQuery(sql: string): string {
  if (isPostgres) {
    // Replace ? placeholders with $1, $2, etc.
    let index = 1;
    return sql.replace(/\?/g, () => `$${index++}`);
  }
  return sql;
}

type DbParam = string | number | boolean | null | Buffer | Date;
type DbRow = Record<string, string>;

export async function query<T extends DbRow = DbRow>(sql: string, params: DbParam[] = []): Promise<T[]> {
  const convertedSql = convertQuery(sql);
  if (isPostgres) {
    const res = await pgPool!.query(convertedSql, params);
    return res.rows as T[];
  } else {
    return new Promise((resolve, reject) => {
      sqliteDb!.all(convertedSql, params, (err, rows) => {
        if (err) reject(err);
        else resolve(rows as T[]);
      });
    });
  }
}

export async function execute(sql: string, params: DbParam[] = []): Promise<unknown> {
  const convertedSql = convertQuery(sql);
  if (isPostgres) {
    const res = await pgPool!.query(convertedSql, params);
    return res;
  } else {
    return new Promise((resolve, reject) => {
      sqliteDb!.run(convertedSql, params, function (err) {
        if (err) reject(err);
        else resolve({ lastID: this.lastID, changes: this.changes });
      });
    });
  }
}

export function getIsPostgres(): boolean {
  return isPostgres;
}
