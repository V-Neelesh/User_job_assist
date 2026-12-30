import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { RowDataPacket } from 'mysql2/promise';
import { getDbPool } from '../db/database.ts';

export type ConsentType = 'job_search' | 'auto_apply';
export type AutoApplyMode = 'link' | 'gmail';

export interface JobSearchConsentRecord {
  type: 'job_search';
  granted: boolean;
  timestamp: string;
}

export interface AutoApplyConsentRecord {
  type: 'auto_apply';
  granted: boolean;
  mode: AutoApplyMode;
  timestamp: string;
}

export interface UserConsents {
  userId: string;
  job_search: JobSearchConsentRecord;
  auto_apply: AutoApplyConsentRecord;
}

let consentQueue: Promise<unknown> = Promise.resolve();

function withConsentLock<T>(task: () => Promise<T>): Promise<T> {
  const next = consentQueue.then(task, task);
  consentQueue = next.catch(() => undefined);
  return next;
}

function getConsentPath(userId: string): string {
  return path.resolve(process.cwd(), 'data', 'consents', `${userId}.json`);
}

function buildDefaultConsents(userId: string): UserConsents {
  const epoch = new Date(0).toISOString();
  return {
    userId,
    job_search: { type: 'job_search', granted: false, timestamp: epoch },
    auto_apply: {
      type: 'auto_apply',
      granted: false,
      mode: 'link',
      timestamp: epoch,
    },
  };
}

async function readConsentsFile(userId: string): Promise<UserConsents> {
  const pool = getDbPool();
  if (pool) {
    const consents = buildDefaultConsents(userId);
    const [rows] = await pool.query<RowDataPacket[]>(
      'SELECT type, granted, mode, timestamp FROM consents WHERE user_id = ?',
      [userId],
    );
    for (const row of rows) {
      if (row.type === 'job_search') {
        consents.job_search = {
          type: 'job_search',
          granted: Boolean(row.granted),
          timestamp: String(row.timestamp),
        };
      } else if (row.type === 'auto_apply') {
        consents.auto_apply = {
          type: 'auto_apply',
          granted: Boolean(row.granted),
          mode: row.mode === 'gmail' ? 'gmail' : 'link',
          timestamp: String(row.timestamp),
        };
      }
    }
    return consents;
  }

  try {
    const raw = await readFile(getConsentPath(userId), 'utf8');
    return JSON.parse(raw) as UserConsents;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return buildDefaultConsents(userId);
    }
    throw error;
  }
}

async function writeConsentsFile(consents: UserConsents): Promise<void> {
  const filePath = getConsentPath(consents.userId);
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, JSON.stringify(consents, null, 2), 'utf8');
}

async function upsertConsentRow(
  userId: string,
  type: ConsentType,
  granted: boolean,
  mode: AutoApplyMode | null,
  timestamp: string,
): Promise<void> {
  const pool = getDbPool();
  if (!pool) return;
  await pool.query(
    `INSERT INTO consents (user_id, type, granted, mode, timestamp)
     VALUES (?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       granted = VALUES(granted),
       mode = VALUES(mode),
       timestamp = VALUES(timestamp)`,
    [userId, type, granted ? 1 : 0, mode, timestamp],
  );
}

export async function setJobSearchConsent(
  userId: string,
  granted: boolean,
): Promise<JobSearchConsentRecord> {
  return withConsentLock(async () => {
    const timestamp = new Date().toISOString();
    const record: JobSearchConsentRecord = {
      type: 'job_search',
      granted,
      timestamp,
    };
    if (getDbPool()) {
      await upsertConsentRow(userId, 'job_search', granted, null, timestamp);
      return record;
    }

    const consents = await readConsentsFile(userId);
    consents.job_search = record;
    await writeConsentsFile(consents);
    return record;
  });
}

export async function setAutoApplyConsent(
  userId: string,
  granted: boolean,
  mode: AutoApplyMode,
): Promise<AutoApplyConsentRecord> {
  return withConsentLock(async () => {
    const timestamp = new Date().toISOString();
    const record: AutoApplyConsentRecord = {
      type: 'auto_apply',
      granted,
      mode,
      timestamp,
    };
    if (getDbPool()) {
      await upsertConsentRow(userId, 'auto_apply', granted, mode, timestamp);
      return record;
    }

    const consents = await readConsentsFile(userId);
    consents.auto_apply = record;
    await writeConsentsFile(consents);
    return record;
  });
}

export async function getUserConsents(userId: string): Promise<UserConsents> {
  return readConsentsFile(userId);
}

export async function hasConsent(
  userId: string,
  type: ConsentType,
): Promise<boolean> {
  const consents = await readConsentsFile(userId);
  return consents[type].granted === true;
}

export async function getAutoApplyMode(userId: string): Promise<AutoApplyMode> {
  const consents = await readConsentsFile(userId);
  return consents.auto_apply.mode || 'link';
}

export async function deleteUserConsents(userId: string): Promise<void> {
  const pool = getDbPool();
  if (pool) {
    await pool.query('DELETE FROM consents WHERE user_id = ?', [userId]);
    return;
  }
  await rm(getConsentPath(userId), { force: true });
}
