import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { RowDataPacket } from 'mysql2/promise';
import {
  type AgentNextAction,
  type AgentStep,
  runAgentLoop,
} from '../agent/loop.ts';
import { getDbPool, parseJsonColumn } from '../db/database.ts';
import type { ChatInput } from '../schema/agent.schema.ts';
import { getResumeById } from './resume.service.ts';

export type { AgentNextAction, AgentStep };

export interface AgentMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  runId?: string;
  nextAction?: AgentNextAction;
  createdAt: string;
}

export interface AgentSessionSummary {
  sessionId: string;
  title: string;
  resumeId: string | null;
  messageCount: number;
  lastMessageAt: string;
  createdAt: string;
}

export interface AgentRunDetails {
  runId: string;
  sessionId: string;
  status: 'completed' | 'failed';
  nextAction: AgentNextAction;
  reply: string;
  steps: AgentStep[];
  createdAt: string;
  updatedAt: string;
}

export interface AgentSessionDetails {
  sessionId: string;
  title: string;
  resumeId: string | null;
  messages: AgentMessage[];
  runs: AgentRunDetails[];
  createdAt: string;
  updatedAt: string;
}

interface StoredSession {
  sessionId: string;
  userId: string;
  title: string;
  resumeId: string | null;
  lastInteractionId?: string;
  messages: AgentMessage[];
  createdAt: string;
  updatedAt: string;
}

interface StoredRun {
  runId: string;
  sessionId: string;
  userId: string;
  status: 'completed' | 'failed';
  message: string;
  nextAction: AgentNextAction;
  reply: string;
  steps: AgentStep[];
  createdAt: string;
  updatedAt: string;
}

interface ServiceError extends Error {
  status?: number;
  code?: string;
}

let agentQueue: Promise<unknown> = Promise.resolve();

function withAgentLock<T>(task: () => Promise<T>): Promise<T> {
  const next = agentQueue.then(task, task);
  agentQueue = next.catch(() => undefined);
  return next;
}

function getAgentDirs() {
  const base = path.resolve(process.cwd(), 'data', 'agent');
  return {
    sessionsDir: path.join(base, 'sessions'),
    runsDir: path.join(base, 'runs'),
  };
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

function deriveTitle(message: string): string {
  const compact = message.replace(/\s+/g, ' ').trim();
  return compact.length <= 60 ? compact : `${compact.slice(0, 57)}...`;
}

async function readJsonFile<T>(filePath: string): Promise<T | null> {
  try {
    const raw = await readFile(filePath, 'utf8');
    return JSON.parse(raw) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

async function writeJsonFile(filePath: string, data: unknown): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, JSON.stringify(data, null, 2), 'utf8');
}

async function listJsonFiles<T>(dirPath: string): Promise<T[]> {
  let files: string[];
  try {
    files = await readdir(dirPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }

  const results: T[] = [];
  for (const file of files) {
    if (!file.endsWith('.json')) continue;
    const item = await readJsonFile<T>(path.join(dirPath, file));
    if (item) results.push(item);
  }
  return results;
}

function rowToSession(row: RowDataPacket): StoredSession {
  return {
    sessionId: String(row.id),
    userId: String(row.user_id),
    title: String(row.title),
    resumeId: row.resume_id ? String(row.resume_id) : null,
    ...(row.last_interaction_id
      ? { lastInteractionId: String(row.last_interaction_id) }
      : {}),
    messages: parseJsonColumn<AgentMessage[]>(row.messages_json),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function rowToRun(row: RowDataPacket): StoredRun {
  return {
    runId: String(row.id),
    sessionId: String(row.session_id),
    userId: String(row.user_id),
    status: row.status === 'failed' ? 'failed' : 'completed',
    message: String(row.message),
    nextAction: String(row.next_action) as AgentNextAction,
    reply: String(row.reply),
    steps: parseJsonColumn<AgentStep[]>(row.steps_json),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

async function saveSession(session: StoredSession): Promise<void> {
  const pool = getDbPool();
  if (pool) {
    await pool.query(
      `INSERT INTO agent_sessions
       (id, user_id, title, resume_id, last_interaction_id, messages_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         title = VALUES(title),
         resume_id = VALUES(resume_id),
         last_interaction_id = VALUES(last_interaction_id),
         messages_json = VALUES(messages_json),
         updated_at = VALUES(updated_at)`,
      [
        session.sessionId,
        session.userId,
        session.title,
        session.resumeId,
        session.lastInteractionId ?? null,
        JSON.stringify(session.messages),
        session.createdAt,
        session.updatedAt,
      ],
    );
    return;
  }

  const { sessionsDir } = getAgentDirs();
  await writeJsonFile(
    path.join(sessionsDir, `${session.sessionId}.json`),
    session,
  );
}

async function saveRun(run: StoredRun): Promise<void> {
  const pool = getDbPool();
  if (pool) {
    await pool.query(
      `INSERT INTO agent_runs
       (id, session_id, user_id, status, message, next_action, reply, steps_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        run.runId,
        run.sessionId,
        run.userId,
        run.status,
        run.message,
        run.nextAction,
        run.reply,
        JSON.stringify(run.steps),
        run.createdAt,
        run.updatedAt,
      ],
    );
    return;
  }

  const { runsDir } = getAgentDirs();
  await writeJsonFile(path.join(runsDir, `${run.runId}.json`), run);
}

async function loadOwnedSession(
  sessionId: string,
  userId: string,
): Promise<StoredSession> {
  const pool = getDbPool();
  if (pool) {
    const [rows] = await pool.query<RowDataPacket[]>(
      'SELECT * FROM agent_sessions WHERE id = ? AND user_id = ? LIMIT 1',
      [sessionId, userId],
    );
    if (rows.length === 0) {
      throw createServiceError('Chat session not found', 404, 'SESSION_NOT_FOUND');
    }
    return rowToSession(rows[0]);
  }

  const { sessionsDir } = getAgentDirs();
  const session = await readJsonFile<StoredSession>(
    path.join(sessionsDir, `${sessionId}.json`),
  );
  if (!session || session.userId !== userId) {
    throw createServiceError('Chat session not found', 404, 'SESSION_NOT_FOUND');
  }
  return session;
}

async function loadOwnedRun(runId: string, userId: string): Promise<StoredRun> {
  const pool = getDbPool();
  if (pool) {
    const [rows] = await pool.query<RowDataPacket[]>(
      'SELECT * FROM agent_runs WHERE id = ? AND user_id = ? LIMIT 1',
      [runId, userId],
    );
    if (rows.length === 0) {
      throw createServiceError('Agent run not found', 404, 'RUN_NOT_FOUND');
    }
    return rowToRun(rows[0]);
  }

  const { runsDir } = getAgentDirs();
  const run = await readJsonFile<StoredRun>(path.join(runsDir, `${runId}.json`));
  if (!run || run.userId !== userId) {
    throw createServiceError('Agent run not found', 404, 'RUN_NOT_FOUND');
  }
  return run;
}

function toRunDetails(run: StoredRun): AgentRunDetails {
  return {
    runId: run.runId,
    sessionId: run.sessionId,
    status: run.status,
    nextAction: run.nextAction,
    reply: run.reply,
    steps: run.steps,
    createdAt: run.createdAt,
    updatedAt: run.updatedAt,
  };
}

export async function handleAgentChat(
  userId: string,
  input: ChatInput,
): Promise<{
  reply: string;
  nextAction: AgentNextAction;
  runId: string;
  sessionId: string;
  steps: AgentStep[];
}> {
  return withAgentLock(async () => {
    const now = new Date().toISOString();
    const runId = randomUUID();

    let session: StoredSession;
    if (input.sessionId) {
      session = await loadOwnedSession(input.sessionId, userId);
    } else {
      session = {
        sessionId: randomUUID(),
        userId,
        title: deriveTitle(input.message),
        resumeId: null,
        messages: [],
        createdAt: now,
        updatedAt: now,
      };
    }

    let resumeId = input.resumeId ?? session.resumeId;
    if (resumeId) {
      await getResumeById(resumeId, userId);
    }

    const loopResult = await runAgentLoop({
      userId,
      message: input.message,
      resumeId,
      previousInteractionId: session.lastInteractionId,
    });

    session.resumeId = loopResult.resumeId;
    if (loopResult.interactionId) {
      session.lastInteractionId = loopResult.interactionId;
    }

    const finishedAt = new Date().toISOString();
    session.messages.push(
      {
        id: randomUUID(),
        role: 'user',
        content: input.message,
        createdAt: now,
      },
      {
        id: randomUUID(),
        role: 'assistant',
        content: loopResult.reply,
        runId,
        nextAction: loopResult.nextAction,
        createdAt: finishedAt,
      },
    );
    session.updatedAt = finishedAt;

    const run: StoredRun = {
      runId,
      sessionId: session.sessionId,
      userId,
      status: 'completed',
      message: input.message,
      nextAction: loopResult.nextAction,
      reply: loopResult.reply,
      steps: loopResult.steps,
      createdAt: now,
      updatedAt: finishedAt,
    };

    await saveSession(session);
    await saveRun(run);

    return {
      reply: loopResult.reply,
      nextAction: loopResult.nextAction,
      runId,
      sessionId: session.sessionId,
      steps: loopResult.steps,
    };
  });
}

export async function getAgentRunById(
  runId: string,
  userId: string,
): Promise<AgentRunDetails> {
  const run = await loadOwnedRun(runId, userId);
  return toRunDetails(run);
}

export async function listAgentSessions(
  userId: string,
): Promise<AgentSessionSummary[]> {
  const pool = getDbPool();
  const sessions = pool
    ? (
        await pool.query<RowDataPacket[]>(
          'SELECT * FROM agent_sessions WHERE user_id = ? ORDER BY updated_at DESC',
          [userId],
        )
      )[0].map(rowToSession)
    : await listJsonFiles<StoredSession>(getAgentDirs().sessionsDir);

  return sessions
    .filter((s) => s.userId === userId)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .map((s) => ({
      sessionId: s.sessionId,
      title: s.title,
      resumeId: s.resumeId,
      messageCount: s.messages.length,
      lastMessageAt: s.updatedAt,
      createdAt: s.createdAt,
    }));
}

export async function getAgentSessionById(
  sessionId: string,
  userId: string,
): Promise<AgentSessionDetails> {
  const session = await loadOwnedSession(sessionId, userId);
  const pool = getDbPool();
  const allRuns = pool
    ? (
        await pool.query<RowDataPacket[]>(
          'SELECT * FROM agent_runs WHERE user_id = ? AND session_id = ? ORDER BY created_at ASC',
          [userId, sessionId],
        )
      )[0].map(rowToRun)
    : await listJsonFiles<StoredRun>(getAgentDirs().runsDir);

  const sessionRuns = allRuns
    .filter((r) => r.userId === userId && r.sessionId === sessionId)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .map(toRunDetails);

  return {
    sessionId: session.sessionId,
    title: session.title,
    resumeId: session.resumeId,
    messages: session.messages,
    runs: sessionRuns,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
  };
}

export async function deleteAgentSessionById(
  sessionId: string,
  userId: string,
): Promise<{ deleted: true; sessionId: string }> {
  return withAgentLock(async () => {
    await loadOwnedSession(sessionId, userId);
    const pool = getDbPool();
    if (pool) {
      await pool.query(
        'DELETE FROM agent_sessions WHERE id = ? AND user_id = ?',
        [sessionId, userId],
      );
      return { deleted: true, sessionId };
    }

    const { sessionsDir, runsDir } = getAgentDirs();
    await rm(path.join(sessionsDir, `${sessionId}.json`), { force: true });
    const allRuns = await listJsonFiles<StoredRun>(runsDir);
    for (const run of allRuns) {
      if (run.userId === userId && run.sessionId === sessionId) {
        await rm(path.join(runsDir, `${run.runId}.json`), { force: true });
      }
    }

    return { deleted: true, sessionId };
  });
}

export async function deleteUserAgentData(userId: string): Promise<void> {
  return withAgentLock(async () => {
    const pool = getDbPool();
    if (pool) {
      await pool.query('DELETE FROM agent_sessions WHERE user_id = ?', [
        userId,
      ]);
      return;
    }

    const { sessionsDir, runsDir } = getAgentDirs();
    const sessions = await listJsonFiles<StoredSession>(sessionsDir);
    for (const s of sessions) {
      if (s.userId === userId) {
        await rm(path.join(sessionsDir, `${s.sessionId}.json`), { force: true });
      }
    }
    const runs = await listJsonFiles<StoredRun>(runsDir);
    for (const r of runs) {
      if (r.userId === userId) {
        await rm(path.join(runsDir, `${r.runId}.json`), { force: true });
      }
    }
  });
}
