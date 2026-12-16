import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { asyncHandler } from '../utils/asyncHandler.ts';
import { fail, ok } from '../utils/response.ts';

interface StoredUser {
  id: string;
  email: string;
  name?: string;
  passwordHash: string;
  createdAt: string;
}

interface RegisterBody {
  email: string;
  password: string;
  name?: string;
}

interface LoginBody {
  email: string;
  password: string;
}

const SALT_ROUNDS = 10;
const USERS_DIR = path.resolve(process.cwd(), 'data');
const USERS_FILE = path.join(USERS_DIR, 'users.json');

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

async function readUsers(): Promise<StoredUser[]> {
  try {
    const raw = await readFile(USERS_FILE, 'utf8');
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
  await mkdir(USERS_DIR, { recursive: true });
  await writeFile(USERS_FILE, JSON.stringify(users, null, 2), 'utf8');
}

// ROUTE: POST /auth/register
// INPUT: body { email, password, name? }
// OUTPUT: { userId, email }
export const register = asyncHandler(async (req, res) => {
  const { email, password, name } = req.body as RegisterBody;
  const normalizedEmail = email.trim().toLowerCase();
  const trimmedName = name?.trim();
  const passwordHash = await bcrypt.hash(password, SALT_ROUNDS);

  const created = await withStoreLock(async () => {
    const users = await readUsers();
    if (users.some((u) => u.email === normalizedEmail)) {
      return null;
    }

    const user: StoredUser = {
      id: randomUUID(),
      email: normalizedEmail,
      ...(trimmedName ? { name: trimmedName } : {}),
      passwordHash,
      createdAt: new Date().toISOString(),
    };

    users.push(user);
    await writeUsers(users);
    return user;
  });

  if (!created) {
    fail(res, 'Email is already registered', 409);
    return;
  }

  ok(res, { userId: created.id, email: created.email }, 201);
});

// ROUTE: POST /auth/login
// INPUT: body { email, password }
// OUTPUT: { accessToken, expiresIn }
export const login = asyncHandler(async (req, res) => {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error('JWT_SECRET is not configured');
  }

  const { email, password } = req.body as LoginBody;
  const normalizedEmail = email.trim().toLowerCase();

  const users = await withStoreLock(() => readUsers());
  const user = users.find((u) => u.email === normalizedEmail);
  const hashToCheck = user ? user.passwordHash : await getDummyHash();
  const matches = await bcrypt.compare(password, hashToCheck);

  if (!user || !matches) {
    fail(res, 'Invalid email or password', 401);
    return;
  }

  const expiresIn = (process.env.JWT_EXPIRES_IN || '1h') as jwt.SignOptions['expiresIn'];
  const accessToken = jwt.sign({ id: user.id, email: user.email }, secret, {
    expiresIn,
  });

  ok(res, { accessToken, expiresIn });
});
