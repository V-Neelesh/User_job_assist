import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import jwt from 'jsonwebtoken';
import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { getDbPool } from '../db/database.ts';
import type { LoginInput, RegisterInput } from '../schema/auth.shema.ts';
import { deleteUserAgentData } from '../services/agent.service.ts';
import { deleteUserApplications } from '../services/applications.service.ts';
import { deleteUserConsents } from '../services/consent.service.ts';
import { deleteUserJobs } from '../services/jobs.service.ts';
import { deleteProfileByUserId } from '../services/profile.service.ts';
import { deleteUserResumes } from '../services/resume.service.ts';

interface StoredUser {
  id: string;
  name: string;
  email: string;
  passwordHash: string;
  createdAt: string;
}

const SALT_ROUNDS = 10;

let storeQueue: Promise<unknown> = Promise.resolve();
let dummyHashPromise: Promise<string> | null = null;

function withStoreLock<T>(task: () => Promise<T>): Promise<T> {
  const next = storeQueue.then(task, task);
  storeQueue = next.catch(() => undefined);
  return next;
}

function getDummyHash(): Promise<string> {
  if (!dummyHashPromise) {
    dummyHashPromise = bcrypt.hash('dummy-timing-guard', SALT_ROUNDS);
  }
  return dummyHashPromise;
}

type AsyncRouteHandler = (
  req: Request,
  res: Response,
  next: NextFunction,
) => Promise<void> | void;

function asyncHandler(handler: AsyncRouteHandler): RequestHandler {
  return (req, res, next) => {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
}

function toPublicUser(user: StoredUser) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    createdAt: user.createdAt,
  };
}

function getUsersFile(): string {
  return path.resolve(process.cwd(), 'data', 'users.json');
}

async function readUsers(): Promise<StoredUser[]> {
  try {
    const raw = await readFile(getUsersFile(), 'utf8');
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as StoredUser[]) : [];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return [];
    }
    throw error;
  }
}

async function writeUsers(users: StoredUser[]): Promise<void> {
  const filePath = getUsersFile();
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, JSON.stringify(users, null, 2), 'utf8');
}

async function findUserByEmail(email: string): Promise<StoredUser | null> {
  const pool = getDbPool();
  if (pool) {
    const [rows] = await pool.query<RowDataPacket[]>(
      'SELECT id, name, email, password_hash AS passwordHash, created_at AS createdAt FROM users WHERE email = ? LIMIT 1',
      [email],
    );
    return (rows[0] as StoredUser | undefined) ?? null;
  }
  const users = await withStoreLock(() => readUsers());
  return users.find((u) => u.email === email) ?? null;
}

async function findUserById(userId: string): Promise<StoredUser | null> {
  const pool = getDbPool();
  if (pool) {
    const [rows] = await pool.query<RowDataPacket[]>(
      'SELECT id, name, email, password_hash AS passwordHash, created_at AS createdAt FROM users WHERE id = ? LIMIT 1',
      [userId],
    );
    return (rows[0] as StoredUser | undefined) ?? null;
  }
  const users = await withStoreLock(() => readUsers());
  return users.find((u) => u.id === userId) ?? null;
}

async function insertUser(user: StoredUser): Promise<boolean> {
  const pool = getDbPool();
  if (pool) {
    try {
      await pool.query(
        'INSERT INTO users (id, name, email, password_hash, created_at) VALUES (?, ?, ?, ?, ?)',
        [user.id, user.name, user.email, user.passwordHash, user.createdAt],
      );
      return true;
    } catch (error) {
      if ((error as { code?: string }).code === 'ER_DUP_ENTRY') {
        return false;
      }
      throw error;
    }
  }

  return withStoreLock(async () => {
    const users = await readUsers();
    if (users.some((u) => u.email === user.email)) {
      return false;
    }
    users.push(user);
    await writeUsers(users);
    return true;
  });
}

async function deleteUserRecord(userId: string): Promise<boolean> {
  const pool = getDbPool();
  if (pool) {
    const [res] = await pool.query<ResultSetHeader>(
      'DELETE FROM users WHERE id = ?',
      [userId],
    );
    return res.affectedRows > 0;
  }

  return withStoreLock(async () => {
    const users = await readUsers();
    const remaining = users.filter((u) => u.id !== userId);
    if (remaining.length === users.length) return false;
    await writeUsers(remaining);
    return true;
  });
}

export const register = asyncHandler(async (req, res) => {
  const { name, email, password } = req.body as RegisterInput;
  const normalizedEmail = email.trim().toLowerCase();
  const trimmedName = name.trim();
  const passwordHash = await bcrypt.hash(password, SALT_ROUNDS);

  const user: StoredUser = {
    id: randomUUID(),
    name: trimmedName,
    email: normalizedEmail,
    passwordHash,
    createdAt: new Date().toISOString(),
  };

  const inserted = await insertUser(user);
  if (!inserted) {
    res.status(409).json({
      success: false,
      error: { message: 'Email is already registered', details: [] },
    });
    return;
  }

  res.status(201).json({
    success: true,
    data: { user: toPublicUser(user) },
  });
});

export const login = asyncHandler(async (req, res) => {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error('JWT_SECRET is not configured');
  }

  const { email, password } = req.body as LoginInput;
  const normalizedEmail = email.trim().toLowerCase();

  const user = await findUserByEmail(normalizedEmail);
  const hashToCheck = user ? user.passwordHash : await getDummyHash();
  const matches = await bcrypt.compare(password, hashToCheck);

  if (!user || !matches) {
    res.status(401).json({
      success: false,
      error: { message: 'Invalid email or password', details: [] },
    });
    return;
  }

  const expiresIn = (process.env.JWT_EXPIRES_IN ||
    '1h') as jwt.SignOptions['expiresIn'];
  const accessToken = jwt.sign({ id: user.id, email: user.email }, secret, {
    expiresIn,
  });

  res.status(200).json({
    success: true,
    data: {
      accessToken,
      expiresIn,
      user: toPublicUser(user),
    },
  });
});

export const getMe = asyncHandler(async (req, res) => {
  const userId = req.user?.id;
  if (!userId) {
    res.status(401).json({
      success: false,
      error: { message: 'Authentication required', details: [] },
    });
    return;
  }

  const user = await findUserById(userId);
  if (!user) {
    res.status(404).json({
      success: false,
      error: { message: 'User not found', details: [] },
    });
    return;
  }

  res.status(200).json({
    success: true,
    data: { user: toPublicUser(user) },
  });
});

export const deleteMe = asyncHandler(async (req, res) => {
  const userId = req.user?.id;
  if (!userId) {
    res.status(401).json({
      success: false,
      error: { message: 'Authentication required', details: [] },
    });
    return;
  }

  await deleteUserResumes(userId);
  const removed = await deleteUserRecord(userId);

  if (!removed) {
    res.status(404).json({
      success: false,
      error: { message: 'User not found', details: [] },
    });
    return;
  }

  await Promise.all([
    deleteProfileByUserId(userId),
    deleteUserConsents(userId),
    deleteUserJobs(userId),
    deleteUserApplications(userId),
    deleteUserAgentData(userId),
  ]);

  res.status(200).json({
    success: true,
    data: { deleted: true },
  });
});
