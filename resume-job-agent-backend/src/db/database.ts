import mysql, { type Pool } from 'mysql2/promise';
import { env } from '../config/env.ts';

export interface DatabaseStatus {
  mode: 'mysql' | 'json-fallback';
  host: string;
  port: number;
  database: string;
  lastError: string | null;
}

const SCHEMA_TABLES: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS users (
    id VARCHAR(36) PRIMARY KEY,
    name VARCHAR(255) NOT NULL,
    email VARCHAR(255) NOT NULL UNIQUE,
    password_hash VARCHAR(255) NOT NULL,
    created_at VARCHAR(40) NOT NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  `CREATE TABLE IF NOT EXISTS profiles (
    user_id VARCHAR(36) PRIMARY KEY,
    target_role VARCHAR(255) NOT NULL,
    location VARCHAR(255) NOT NULL,
    salary_min DOUBLE NULL,
    experience_level VARCHAR(100) NOT NULL,
    job_type VARCHAR(100) NULL,
    created_at VARCHAR(40) NOT NULL,
    updated_at VARCHAR(40) NOT NULL,
    CONSTRAINT fk_profiles_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  `CREATE TABLE IF NOT EXISTS resumes (
    id VARCHAR(36) PRIMARY KEY,
    root_id VARCHAR(36) NOT NULL,
    parent_id VARCHAR(36) NULL,
    user_id VARCHAR(36) NOT NULL,
    version INT NOT NULL,
    source VARCHAR(20) NOT NULL,
    original_name VARCHAR(255) NOT NULL,
    mime_type VARCHAR(255) NOT NULL,
    size_bytes INT NOT NULL,
    stored_file VARCHAR(255) NULL,
    raw_text LONGTEXT NOT NULL,
    parsed_json JSON NOT NULL,
    fit_score INT NULL,
    created_at VARCHAR(40) NOT NULL,
    INDEX idx_resumes_user_root (user_id, root_id),
    CONSTRAINT fk_resumes_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  `CREATE TABLE IF NOT EXISTS qa_items (
    resume_id VARCHAR(36) NOT NULL,
    question_id VARCHAR(120) NOT NULL,
    question TEXT NOT NULL,
    answer TEXT NULL,
    status VARCHAR(30) NOT NULL,
    updated_at VARCHAR(40) NOT NULL,
    PRIMARY KEY (resume_id, question_id),
    CONSTRAINT fk_qa_resume FOREIGN KEY (resume_id) REFERENCES resumes(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  `CREATE TABLE IF NOT EXISTS consents (
    user_id VARCHAR(36) NOT NULL,
    type VARCHAR(30) NOT NULL,
    granted TINYINT(1) NOT NULL,
    mode VARCHAR(20) NULL,
    timestamp VARCHAR(40) NOT NULL,
    PRIMARY KEY (user_id, type),
    CONSTRAINT fk_consents_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  `CREATE TABLE IF NOT EXISTS jobs (
    user_id VARCHAR(36) NOT NULL,
    job_id VARCHAR(120) NOT NULL,
    source VARCHAR(50) NOT NULL,
    title VARCHAR(255) NOT NULL,
    company VARCHAR(255) NOT NULL,
    location VARCHAR(255) NOT NULL,
    remote TINYINT(1) NOT NULL,
    job_type VARCHAR(80) NOT NULL,
    experience_level VARCHAR(80) NOT NULL,
    salary_min DOUBLE NULL,
    skills_json JSON NOT NULL,
    description TEXT NOT NULL,
    apply_url VARCHAR(512) NOT NULL,
    match_score INT NOT NULL,
    matched_skills_json JSON NOT NULL,
    reasons_json JSON NOT NULL,
    posted_at VARCHAR(40) NOT NULL,
    PRIMARY KEY (user_id, job_id),
    CONSTRAINT fk_jobs_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  `CREATE TABLE IF NOT EXISTS applications (
    id VARCHAR(36) PRIMARY KEY,
    user_id VARCHAR(36) NOT NULL,
    job_id VARCHAR(120) NOT NULL,
    job_title VARCHAR(255) NOT NULL,
    company VARCHAR(255) NOT NULL,
    resume_id VARCHAR(36) NOT NULL,
    mode VARCHAR(20) NOT NULL,
    apply_url VARCHAR(512) NOT NULL,
    cover_letter LONGTEXT NOT NULL,
    status VARCHAR(30) NOT NULL,
    approved_at VARCHAR(40) NULL,
    submitted_at VARCHAR(40) NULL,
    created_at VARCHAR(40) NOT NULL,
    updated_at VARCHAR(40) NOT NULL,
    INDEX idx_apps_user (user_id),
    CONSTRAINT fk_apps_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  `CREATE TABLE IF NOT EXISTS agent_sessions (
    id VARCHAR(36) PRIMARY KEY,
    user_id VARCHAR(36) NOT NULL,
    title VARCHAR(255) NOT NULL,
    resume_id VARCHAR(36) NULL,
    last_interaction_id VARCHAR(255) NULL,
    messages_json JSON NOT NULL,
    created_at VARCHAR(40) NOT NULL,
    updated_at VARCHAR(40) NOT NULL,
    INDEX idx_sessions_user (user_id),
    CONSTRAINT fk_sessions_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  `CREATE TABLE IF NOT EXISTS agent_runs (
    id VARCHAR(36) PRIMARY KEY,
    session_id VARCHAR(36) NOT NULL,
    user_id VARCHAR(36) NOT NULL,
    status VARCHAR(30) NOT NULL,
    message TEXT NOT NULL,
    next_action VARCHAR(50) NOT NULL,
    reply LONGTEXT NOT NULL,
    steps_json JSON NOT NULL,
    created_at VARCHAR(40) NOT NULL,
    updated_at VARCHAR(40) NOT NULL,
    INDEX idx_runs_session (session_id),
    CONSTRAINT fk_runs_session FOREIGN KEY (session_id) REFERENCES agent_sessions(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
];

let pool: Pool | null = null;
let initPromise: Promise<boolean> | null = null;
let lastError: string | null = null;

function sanitizeDbName(name: string): string {
  return /^[a-zA-Z0-9_]+$/.test(name) ? name : 'resume_job_agent';
}

function getSslOptions() {
  if (process.env.DB_SSL === 'false') return undefined;
  if (env.dbSsl || env.dbHost.includes('rds.amazonaws.com')) {
    return { rejectUnauthorized: false };
  }
  return undefined;
}

export async function initDatabase(): Promise<boolean> {
  if (pool) return true;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    if (!env.dbHost || !env.dbUser) {
      lastError = 'DB_HOST or DB_USER not set';
      return false;
    }

    const dbName = sanitizeDbName(env.dbName);
    const ssl = getSslOptions();

    try {
      const bootstrap = await mysql.createConnection({
        host: env.dbHost,
        port: env.dbPort,
        user: env.dbUser,
        password: env.dbPassword,
        connectTimeout: 4000,
        ...(ssl ? { ssl } : {}),
      });

      try {
        await bootstrap.query(
          `CREATE DATABASE IF NOT EXISTS \`${dbName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
        );
      } finally {
        await bootstrap.end();
      }

      const candidatePool = mysql.createPool({
        host: env.dbHost,
        port: env.dbPort,
        user: env.dbUser,
        password: env.dbPassword,
        database: dbName,
        waitForConnections: true,
        connectionLimit: 10,
        connectTimeout: 4000,
        ...(ssl ? { ssl } : {}),
      });

      for (const ddl of SCHEMA_TABLES) {
        await candidatePool.query(ddl);
      }

      pool = candidatePool;
      lastError = null;
      return true;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
      pool = null;
      return false;
    } finally {
      initPromise = null;
    }
  })();

  return initPromise;
}

export function getDbPool(): Pool | null {
  return pool;
}

export function parseJsonColumn<T>(value: unknown): T {
  return (typeof value === 'string' ? JSON.parse(value) : value) as T;
}

export function getDatabaseStatus(): DatabaseStatus {
  return {
    mode: pool ? 'mysql' : 'json-fallback',
    host: env.dbHost || '(none)',
    port: env.dbPort,
    database: sanitizeDbName(env.dbName),
    lastError,
  };
}

export async function closeDatabase(): Promise<void> {
  if (pool) {
    await pool.end();
    pool = null;
  }
}
