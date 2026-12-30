import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { RowDataPacket } from 'mysql2/promise';
import { getDbPool } from '../db/database.ts';
import type { GoalInput } from '../schema/profile.schema.ts';

export interface UserProfile {
  userId: string;
  targetRole: string;
  location: string;
  salaryMin?: number;
  experienceLevel: string;
  jobType?: string;
  createdAt: string;
  updatedAt: string;
}

interface ServiceError extends Error {
  status?: number;
  code?: string;
}

let profileQueue: Promise<unknown> = Promise.resolve();

function withProfileLock<T>(task: () => Promise<T>): Promise<T> {
  const next = profileQueue.then(task, task);
  profileQueue = next.catch(() => undefined);
  return next;
}

function getProfilePath(userId: string): string {
  return path.resolve(process.cwd(), 'data', 'profiles', `${userId}.json`);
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

async function readProfileFile(userId: string): Promise<UserProfile | null> {
  const pool = getDbPool();
  if (pool) {
    const [rows] = await pool.query<RowDataPacket[]>(
      'SELECT user_id AS userId, target_role AS targetRole, location, salary_min AS salaryMin, experience_level AS experienceLevel, job_type AS jobType, created_at AS createdAt, updated_at AS updatedAt FROM profiles WHERE user_id = ? LIMIT 1',
      [userId],
    );
    const row = rows[0] as
      | (UserProfile & { salaryMin: number | null; jobType: string | null })
      | undefined;
    if (!row) return null;
    return {
      userId: row.userId,
      targetRole: row.targetRole,
      location: row.location,
      ...(row.salaryMin !== null && row.salaryMin !== undefined
        ? { salaryMin: Number(row.salaryMin) }
        : {}),
      experienceLevel: row.experienceLevel,
      ...(row.jobType ? { jobType: row.jobType } : {}),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  try {
    const raw = await readFile(getProfilePath(userId), 'utf8');
    return JSON.parse(raw) as UserProfile;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

export async function upsertProfileGoal(
  userId: string,
  input: GoalInput,
): Promise<{ profile: UserProfile; created: boolean }> {
  return withProfileLock(async () => {
    const existing = await readProfileFile(userId);
    const now = new Date().toISOString();

    const profile: UserProfile = {
      userId,
      targetRole: input.targetRole,
      location: input.location,
      ...(input.salaryMin !== undefined ? { salaryMin: input.salaryMin } : {}),
      experienceLevel: input.experienceLevel,
      ...(input.jobType ? { jobType: input.jobType } : {}),
      createdAt: existing ? existing.createdAt : now,
      updatedAt: now,
    };

    const pool = getDbPool();
    if (pool) {
      await pool.query(
        `INSERT INTO profiles (user_id, target_role, location, salary_min, experience_level, job_type, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           target_role = VALUES(target_role),
           location = VALUES(location),
           salary_min = VALUES(salary_min),
           experience_level = VALUES(experience_level),
           job_type = VALUES(job_type),
           updated_at = VALUES(updated_at)`,
        [
          profile.userId,
          profile.targetRole,
          profile.location,
          profile.salaryMin ?? null,
          profile.experienceLevel,
          profile.jobType ?? null,
          profile.createdAt,
          profile.updatedAt,
        ],
      );
      return { profile, created: !existing };
    }

    const filePath = getProfilePath(userId);
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, JSON.stringify(profile, null, 2), 'utf8');

    return { profile, created: !existing };
  });
}

export async function getProfileByUserId(userId: string): Promise<UserProfile> {
  const profile = await readProfileFile(userId);
  if (!profile) {
    throw createServiceError(
      'Profile goal not found',
      404,
      'PROFILE_NOT_FOUND',
    );
  }
  return profile;
}

export async function deleteProfileByUserId(userId: string): Promise<void> {
  const pool = getDbPool();
  if (pool) {
    await pool.query('DELETE FROM profiles WHERE user_id = ?', [userId]);
    return;
  }
  await rm(getProfilePath(userId), { force: true });
}
