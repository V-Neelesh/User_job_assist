import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { RowDataPacket } from 'mysql2/promise';
import { env } from '../config/env.ts';
import { getDbPool } from '../db/database.ts';
import type {
  ApplicationsQuery,
  ApproveApplicationInput,
  PrepareApplicationInput,
  UpdateApplicationStatusInput,
} from '../schema/applications.schema.ts';
import {
  type AutoApplyMode,
  getAutoApplyMode,
  hasConsent,
} from './consent.service.ts';
import { getJobByIdForUser, tailorResumeForJob } from './jobs.service.ts';

export type ApplicationStatus =
  | 'prepared'
  | 'approved'
  | 'submitted'
  | 'interview'
  | 'rejected'
  | 'offer'
  | 'withdrawn';

export interface ApplicationRecord {
  applicationId: string;
  userId: string;
  jobId: string;
  jobTitle: string;
  company: string;
  resumeId: string;
  mode: AutoApplyMode;
  applyUrl: string;
  coverLetter: string;
  status: ApplicationStatus;
  approvedAt: string | null;
  submittedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

interface ServiceError extends Error {
  status?: number;
  code?: string;
}

let applicationsQueue: Promise<unknown> = Promise.resolve();

function withApplicationsLock<T>(task: () => Promise<T>): Promise<T> {
  const next = applicationsQueue.then(task, task);
  applicationsQueue = next.catch(() => undefined);
  return next;
}

function getApplicationsPath(userId: string): string {
  return path.resolve(process.cwd(), 'data', 'applications', `${userId}.json`);
}

function createServiceError(
  message: string,
  status: number,
  code: string,
): ServiceError {
  const err: ServiceError = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

async function readApplications(userId: string): Promise<ApplicationRecord[]> {
  const pool = getDbPool();
  if (pool) {
    const [rows] = await pool.query<RowDataPacket[]>(
      'SELECT id AS applicationId, user_id AS userId, job_id AS jobId, job_title AS jobTitle, company, resume_id AS resumeId, mode, apply_url AS applyUrl, cover_letter AS coverLetter, status, approved_at AS approvedAt, submitted_at AS submittedAt, created_at AS createdAt, updated_at AS updatedAt FROM applications WHERE user_id = ? ORDER BY updated_at DESC',
      [userId],
    );
    return rows.map((row) => ({
      applicationId: String(row.applicationId),
      userId: String(row.userId),
      jobId: String(row.jobId),
      jobTitle: String(row.jobTitle),
      company: String(row.company),
      resumeId: String(row.resumeId),
      mode: row.mode === 'gmail' ? 'gmail' : 'link',
      applyUrl: String(row.applyUrl),
      coverLetter: String(row.coverLetter),
      status: String(row.status) as ApplicationStatus,
      approvedAt: row.approvedAt ? String(row.approvedAt) : null,
      submittedAt: row.submittedAt ? String(row.submittedAt) : null,
      createdAt: String(row.createdAt),
      updatedAt: String(row.updatedAt),
    }));
  }

  try {
    const raw = await readFile(getApplicationsPath(userId), 'utf8');
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as ApplicationRecord[]) : [];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

async function writeApplications(
  userId: string,
  apps: ApplicationRecord[],
): Promise<void> {
  const pool = getDbPool();
  if (pool) {
    for (const app of apps) {
      await pool.query(
        `INSERT INTO applications
         (id, user_id, job_id, job_title, company, resume_id, mode, apply_url, cover_letter, status, approved_at, submitted_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           cover_letter = VALUES(cover_letter),
           status = VALUES(status),
           approved_at = VALUES(approved_at),
           submitted_at = VALUES(submitted_at),
           updated_at = VALUES(updated_at)`,
        [
          app.applicationId,
          app.userId,
          app.jobId,
          app.jobTitle,
          app.company,
          app.resumeId,
          app.mode,
          app.applyUrl,
          app.coverLetter,
          app.status,
          app.approvedAt,
          app.submittedAt,
          app.createdAt,
          app.updatedAt,
        ],
      );
    }
    return;
  }

  const filePath = getApplicationsPath(userId);
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, JSON.stringify(apps, null, 2), 'utf8');
}

export async function prepareApplication(
  userId: string,
  input: PrepareApplicationInput,
): Promise<{
  applicationId: string;
  status: ApplicationStatus;
  application: ApplicationRecord;
}> {
  const job = await getJobByIdForUser(userId, input.jobId);
  const tailored = await tailorResumeForJob(
    userId,
    job.jobId,
    input.resumeId,
  );
  const mode = await getAutoApplyMode(userId);

  const application = await withApplicationsLock(async () => {
    const apps = await readApplications(userId);
    const now = new Date().toISOString();
    const record: ApplicationRecord = {
      applicationId: randomUUID(),
      userId,
      jobId: job.jobId,
      jobTitle: job.title,
      company: job.company,
      resumeId: tailored.tailoredResumeId,
      mode,
      applyUrl: job.applyUrl,
      coverLetter: input.coverLetter || tailored.coverLetter,
      status: 'prepared',
      approvedAt: null,
      submittedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    apps.push(record);
    await writeApplications(userId, apps);
    return record;
  });

  return {
    applicationId: application.applicationId,
    status: application.status,
    application,
  };
}

export async function approveApplication(
  userId: string,
  applicationId: string,
  input: ApproveApplicationInput,
): Promise<{
  applicationId: string;
  status: ApplicationStatus;
  approvedAt: string;
}> {
  return withApplicationsLock(async () => {
    const apps = await readApplications(userId);
    const app = apps.find((item) => item.applicationId === applicationId);
    if (!app) {
      throw createServiceError(
        'Application not found',
        404,
        'APPLICATION_NOT_FOUND',
      );
    }

    if (app.status !== 'prepared' && app.status !== 'approved') {
      throw createServiceError(
        `Cannot approve application in status '${app.status}'`,
        409,
        'INVALID_APPLICATION_STATE',
      );
    }

    const now = new Date().toISOString();
    if (input.editedCoverLetter) {
      app.coverLetter = input.editedCoverLetter;
    }
    app.status = 'approved';
    app.approvedAt = now;
    app.updatedAt = now;

    await writeApplications(userId, apps);
    return {
      applicationId: app.applicationId,
      status: app.status,
      approvedAt: now,
    };
  });
}

export async function assertApplicationApproved(
  userId: string,
  applicationId: string,
): Promise<void> {
  const apps = await readApplications(userId);
  const app = apps.find((item) => item.applicationId === applicationId);
  if (!app) {
    throw createServiceError(
      'Application not found',
      404,
      'APPLICATION_NOT_FOUND',
    );
  }
  if (app.status === 'prepared') {
    throw createServiceError(
      'Application must be approved before submission',
      403,
      'APPROVAL_REQUIRED',
    );
  }
  if (app.status !== 'approved') {
    throw createServiceError(
      `Application cannot be submitted in status '${app.status}'`,
      409,
      'INVALID_APPLICATION_STATE',
    );
  }
}

export async function submitApplication(
  userId: string,
  applicationId: string,
): Promise<{
  applicationId: string;
  status: ApplicationStatus;
  mode: AutoApplyMode;
  applyUrl: string;
  emailSent?: boolean;
}> {
  const consentGranted = await hasConsent(userId, 'auto_apply');
  if (!consentGranted) {
    throw createServiceError(
      'User consent required for auto_apply',
      403,
      'CONSENT_REQUIRED',
    );
  }

  return withApplicationsLock(async () => {
    const apps = await readApplications(userId);
    const app = apps.find((item) => item.applicationId === applicationId);
    if (!app) {
      throw createServiceError(
        'Application not found',
        404,
        'APPLICATION_NOT_FOUND',
      );
    }
    if (app.status !== 'approved') {
      throw createServiceError(
        'Application must be approved before submission',
        403,
        'APPROVAL_REQUIRED',
      );
    }

    const todayPrefix = new Date().toISOString().slice(0, 10);
    const submittedToday = apps.filter(
      (item) => item.submittedAt && item.submittedAt.startsWith(todayPrefix),
    ).length;
    if (submittedToday >= env.maxDailyApplications) {
      throw createServiceError(
        `Daily application limit (${env.maxDailyApplications}) reached`,
        429,
        'DAILY_LIMIT_EXCEEDED',
      );
    }

    const now = new Date().toISOString();
    app.status = 'submitted';
    app.submittedAt = now;
    app.updatedAt = now;
    await writeApplications(userId, apps);

    if (app.mode === 'gmail') {
      return {
        applicationId: app.applicationId,
        status: app.status,
        mode: app.mode,
        applyUrl: app.applyUrl,
        emailSent: Boolean(process.env.GMAIL_ACCESS_TOKEN),
      };
    }

    return {
      applicationId: app.applicationId,
      status: app.status,
      mode: app.mode,
      applyUrl: app.applyUrl,
    };
  });
}

export async function listApplications(
  userId: string,
  query: ApplicationsQuery,
): Promise<{
  applications: ApplicationRecord[];
  page: number;
  limit: number;
  total: number;
}> {
  const apps = await readApplications(userId);
  const filtered = query.status
    ? apps.filter((item) => item.status === query.status)
    : apps;

  const sorted = [...filtered].sort((a, b) =>
    b.updatedAt.localeCompare(a.updatedAt),
  );
  const offset = (query.page - 1) * query.limit;

  return {
    applications: sorted.slice(offset, offset + query.limit),
    page: query.page,
    limit: query.limit,
    total: sorted.length,
  };
}

export async function updateApplicationStatus(
  userId: string,
  applicationId: string,
  input: UpdateApplicationStatusInput,
): Promise<{ applicationId: string; status: ApplicationStatus }> {
  return withApplicationsLock(async () => {
    const apps = await readApplications(userId);
    const app = apps.find((item) => item.applicationId === applicationId);
    if (!app) {
      throw createServiceError(
        'Application not found',
        404,
        'APPLICATION_NOT_FOUND',
      );
    }

    app.status = input.status;
    app.updatedAt = new Date().toISOString();
    await writeApplications(userId, apps);

    return {
      applicationId: app.applicationId,
      status: app.status,
    };
  });
}

export async function deleteUserApplications(userId: string): Promise<void> {
  const pool = getDbPool();
  if (pool) {
    await pool.query('DELETE FROM applications WHERE user_id = ?', [userId]);
    return;
  }
  await rm(getApplicationsPath(userId), { force: true });
}
