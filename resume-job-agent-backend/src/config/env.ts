import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

// Resolve relative to this module so startup from any working directory finds backend .env.
const backendRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
);
dotenv.config({ path: path.join(backendRoot, '.env') });

const rawDbName = (process.env.DB_NAME || '').trim();

export const env = {
  port: Number(process.env.PORT) || 3000,
  jwtSecret: (process.env.JWT_SECRET || '').trim(),
  jwtExpiresIn: (process.env.JWT_EXPIRES_IN || '1h').trim(),
  dbHost: (process.env.DB_HOST || '').trim(),
  dbPort: Number(process.env.DB_PORT) || 3306,
  dbUser: (process.env.DB_USER || '').trim(),
  dbPassword: process.env.DB_PASSWORD || '',
  // Avoid writing application tables directly into MySQL's system 'mysql' schema.
  dbName:
    !rawDbName || rawDbName.toLowerCase() === 'mysql'
      ? 'resume_job_agent'
      : rawDbName,
  dbSsl: process.env.DB_SSL === 'true',
  geminiApiKey: (
    process.env.GEMINI_API_KEY ||
    process.env.gemini_api ||
    ''
  ).trim(),
  geminiModel: (process.env.GEMINI_MODEL || 'gemini-3-flash-preview').trim(),
  geminiFallbackModel: 'gemini-3-flash-preview',
  maxDailyApplications: Number(process.env.MAX_DAILY_APPLICATIONS) || 20,
  enableLiveJobSearch: process.env.ENABLE_LIVE_JOB_SEARCH === 'true',
};
