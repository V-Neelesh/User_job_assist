import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { RowDataPacket } from 'mysql2/promise';
import { env } from '../config/env.ts';
import { getDbPool, parseJsonColumn } from '../db/database.ts';
import type { MatchesQuery, SearchJobsInput } from '../schema/jobs.schema.ts';
import { generateStructuredJson } from './llm.service.ts';
import { getProfileByUserId, type UserProfile } from './profile.service.ts';
import {
  getResumeById,
  listUserResumes,
  type ParsedResume,
} from './resume.service.ts';

export interface JobListing {
  jobId: string;
  title: string;
  company: string;
  location: string;
  remote: boolean;
  jobType: string;
  experienceLevel: string;
  salaryMin?: number;
  skills: string[];
  description: string;
  applyUrl: string;
  source: string;
  postedAt: string;
}

export interface MatchedJob extends JobListing {
  matchScore: number;
  matchedSkills: string[];
  reasons: string[];
}

interface ServiceError extends Error {
  status?: number;
  code?: string;
}

const JOB_CATALOG: readonly JobListing[] = [
  {
    jobId: 'job-backend-ts-bengaluru',
    title: 'Backend Engineer (Node.js / TypeScript)',
    company: 'Acme Cloud Labs',
    location: 'Bengaluru, India',
    remote: false,
    jobType: 'full-time',
    experienceLevel: 'mid',
    salaryMin: 1400000,
    skills: ['TypeScript', 'Node.js', 'Express', 'REST APIs', 'SQL'],
    description:
      'Build scalable TypeScript/Node.js backend APIs, authentication pipelines, and SQL data layers.',
    applyUrl: 'https://jobs.example.com/acme-backend-ts',
    source: 'catalog',
    postedAt: '2026-12-24T10:00:00.000Z',
  },
  {
    jobId: 'job-senior-backend-remote',
    title: 'Senior Backend Engineer - API Platform',
    company: 'Nimbus Systems',
    location: 'Remote',
    remote: true,
    jobType: 'full-time',
    experienceLevel: 'senior',
    salaryMin: 2400000,
    skills: ['TypeScript', 'Node.js', 'Express', 'PostgreSQL', 'Docker'],
    description:
      'Lead API architecture, security hardening, and high-throughput microservice development.',
    applyUrl: 'https://jobs.example.com/nimbus-senior-backend',
    source: 'catalog',
    postedAt: '2026-12-23T09:00:00.000Z',
  },
  {
    jobId: 'job-fullstack-hyderabad',
    title: 'Full Stack Developer (React & Node.js)',
    company: 'Orbit FinTech',
    location: 'Hyderabad, India',
    remote: false,
    jobType: 'full-time',
    experienceLevel: 'mid',
    salaryMin: 1200000,
    skills: ['TypeScript', 'React', 'Node.js', 'Express', 'MongoDB'],
    description:
      'Develop customer-facing React interfaces backed by Express and TypeScript services.',
    applyUrl: 'https://jobs.example.com/orbit-fullstack',
    source: 'catalog',
    postedAt: '2026-12-22T08:00:00.000Z',
  },
  {
    jobId: 'job-junior-node-remote',
    title: 'Junior Node.js Engineer',
    company: 'LaunchPad Tech',
    location: 'Remote (India)',
    remote: true,
    jobType: 'full-time',
    experienceLevel: 'junior',
    salaryMin: 700000,
    skills: ['JavaScript', 'TypeScript', 'Node.js', 'Express', 'Git'],
    description:
      'Join our platform team to ship REST endpoints, tests, and internal automation tooling.',
    applyUrl: 'https://jobs.example.com/launchpad-junior-node',
    source: 'catalog',
    postedAt: '2026-12-21T11:30:00.000Z',
  },
  {
    jobId: 'job-ai-backend-pune',
    title: 'AI Agent Backend Engineer',
    company: 'PromptFlow AI',
    location: 'Pune, India',
    remote: true,
    jobType: 'full-time',
    experienceLevel: 'mid',
    salaryMin: 1600000,
    skills: ['TypeScript', 'Node.js', 'Python', 'LLMs', 'REST APIs'],
    description:
      'Build agent orchestration APIs, tool-calling workflows, and document parsing pipelines.',
    applyUrl: 'https://jobs.example.com/promptflow-ai-backend',
    source: 'catalog',
    postedAt: '2026-12-24T14:00:00.000Z',
  },
  {
    jobId: 'job-backend-intern-bengaluru',
    title: 'Software Engineering Intern (Backend)',
    company: 'StackCraft',
    location: 'Bengaluru, India',
    remote: false,
    jobType: 'internship',
    experienceLevel: 'intern',
    salaryMin: 300000,
    skills: ['TypeScript', 'Node.js', 'JavaScript', 'SQL'],
    description:
      'Six-month engineering internship building APIs and automated backend workflows.',
    applyUrl: 'https://jobs.example.com/stackcraft-intern',
    source: 'catalog',
    postedAt: '2026-12-20T09:00:00.000Z',
  },
  {
    jobId: 'job-python-data-remote',
    title: 'Data & Automation Engineer',
    company: 'MetricWave',
    location: 'Remote',
    remote: true,
    jobType: 'contract',
    experienceLevel: 'mid',
    salaryMin: 1100000,
    skills: ['Python', 'SQL', 'ETL', 'APIs', 'Docker'],
    description:
      'Design data extraction pipelines, job-feed normalizers, and analytics backends.',
    applyUrl: 'https://jobs.example.com/metricwave-data',
    source: 'catalog',
    postedAt: '2026-12-19T12:00:00.000Z',
  },
  {
    jobId: 'job-frontend-react-remote',
    title: 'Frontend Engineer (React / TypeScript)',
    company: 'PixelForge',
    location: 'Remote',
    remote: true,
    jobType: 'full-time',
    experienceLevel: 'mid',
    salaryMin: 1300000,
    skills: ['React', 'TypeScript', 'CSS', 'Vite', 'REST APIs'],
    description:
      'Craft responsive TypeScript and React applications with accessible UI components.',
    applyUrl: 'https://jobs.example.com/pixelforge-frontend',
    source: 'catalog',
    postedAt: '2026-12-18T15:00:00.000Z',
  },
];

let jobsQueue: Promise<unknown> = Promise.resolve();

function withJobsLock<T>(task: () => Promise<T>): Promise<T> {
  const next = jobsQueue.then(task, task);
  jobsQueue = next.catch(() => undefined);
  return next;
}

function getJobsPath(userId: string): string {
  return path.resolve(process.cwd(), 'data', 'jobs', `${userId}.json`);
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

async function readSavedJobs(userId: string): Promise<MatchedJob[]> {
  const pool = getDbPool();
  if (pool) {
    const [rows] = await pool.query<RowDataPacket[]>(
      'SELECT * FROM jobs WHERE user_id = ? ORDER BY match_score DESC',
      [userId],
    );
    return rows.map((row) => ({
      jobId: String(row.job_id),
      source: String(row.source),
      title: String(row.title),
      company: String(row.company),
      location: String(row.location),
      remote: Boolean(row.remote),
      jobType: String(row.job_type),
      experienceLevel: String(row.experience_level),
      ...(row.salary_min !== null && row.salary_min !== undefined
        ? { salaryMin: Number(row.salary_min) }
        : {}),
      skills: parseJsonColumn<string[]>(row.skills_json),
      description: String(row.description),
      applyUrl: String(row.apply_url),
      matchScore: Number(row.match_score),
      matchedSkills: parseJsonColumn<string[]>(row.matched_skills_json),
      reasons: parseJsonColumn<string[]>(row.reasons_json),
      postedAt: String(row.posted_at),
    }));
  }

  try {
    const raw = await readFile(getJobsPath(userId), 'utf8');
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as MatchedJob[]) : [];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

async function writeSavedJobs(
  userId: string,
  jobs: MatchedJob[],
): Promise<void> {
  const pool = getDbPool();
  if (pool) {
    for (const job of jobs) {
      await pool.query(
        `INSERT INTO jobs
         (user_id, job_id, source, title, company, location, remote, job_type, experience_level, salary_min, skills_json, description, apply_url, match_score, matched_skills_json, reasons_json, posted_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           match_score = VALUES(match_score),
           matched_skills_json = VALUES(matched_skills_json),
           reasons_json = VALUES(reasons_json)`,
        [
          userId,
          job.jobId,
          job.source,
          job.title,
          job.company,
          job.location,
          job.remote ? 1 : 0,
          job.jobType,
          job.experienceLevel,
          job.salaryMin ?? null,
          JSON.stringify(job.skills),
          job.description,
          job.applyUrl,
          job.matchScore,
          JSON.stringify(job.matchedSkills),
          JSON.stringify(job.reasons),
          job.postedAt,
        ],
      );
    }
    return;
  }

  const filePath = getJobsPath(userId);
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, JSON.stringify(jobs, null, 2), 'utf8');
}

async function loadOptionalUserContext(userId: string): Promise<{
  profile: UserProfile | null;
  resumeId: string | null;
  parsedResume: ParsedResume | null;
}> {
  let profile: UserProfile | null = null;
  try {
    profile = await getProfileByUserId(userId);
  } catch {
    profile = null;
  }

  const resumes = await listUserResumes(userId);
  if (resumes.length === 0) {
    return { profile, resumeId: null, parsedResume: null };
  }

  const latest = await getResumeById(resumes[0].resumeId, userId);
  return {
    profile,
    resumeId: latest.resumeId,
    parsedResume: latest.parsed,
  };
}

interface RemotiveJob {
  id: number;
  title: string;
  company_name: string;
  candidate_required_location?: string;
  job_type?: string;
  tags?: string[];
  description?: string;
  url: string;
  publication_date?: string;
}

async function fetchLiveJobs(keywords: string[]): Promise<JobListing[]> {
  if (!env.enableLiveJobSearch) {
    return [];
  }

  const searchTerm = keywords.join(' ').trim();
  const url = searchTerm
    ? `https://remotive.com/api/remote-jobs?search=${encodeURIComponent(searchTerm)}&limit=15`
    : 'https://remotive.com/api/remote-jobs?limit=15';

  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(3000),
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) return [];
    const payload = (await response.json()) as { jobs?: RemotiveJob[] };
    if (!Array.isArray(payload.jobs)) return [];

    return payload.jobs.map((item) => ({
      jobId: `remotive-${item.id}`,
      title: item.title,
      company: item.company_name,
      location: item.candidate_required_location || 'Remote',
      remote: true,
      jobType: (item.job_type || 'full-time').replace(/_/g, '-'),
      experienceLevel: 'mid',
      skills: Array.isArray(item.tags) ? item.tags.slice(0, 8) : [],
      description: (item.description || '')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 400),
      applyUrl: item.url,
      source: 'remotive',
      postedAt: item.publication_date || new Date().toISOString(),
    }));
  } catch {
    return [];
  }
}

function normalizeTokens(values: string[]): string[] {
  return values
    .flatMap((v) => v.toLowerCase().split(/[\s,;/()]+/))
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);
}

function scoreJobListing(
  job: JobListing,
  input: SearchJobsInput,
  profile: UserProfile | null,
  parsedResume: ParsedResume | null,
): MatchedJob {
  const resumeSkills = parsedResume?.skills ?? [];
  const requestedKeywords = input.keywords ?? [];
  const skillCandidates = new Set(
    [...resumeSkills, ...requestedKeywords].map((s) => s.toLowerCase()),
  );

  const jobSkillLower = job.skills.map((s) => s.toLowerCase());
  const jobSearchBlob =
    `${job.title} ${job.description} ${job.skills.join(' ')}`.toLowerCase();

  const matchedSkills: string[] = [];
  for (const jobSkill of job.skills) {
    const lower = jobSkill.toLowerCase();
    if (
      skillCandidates.has(lower) ||
      [...skillCandidates].some(
        (cand) => lower.includes(cand) || cand.includes(lower),
      )
    ) {
      matchedSkills.push(jobSkill);
    }
  }

  let score = 0;

  // 1. Skills & keyword overlap (up to 45 pts)
  if (skillCandidates.size > 0) {
    const hitCount = [...skillCandidates].filter(
      (cand) =>
        jobSkillLower.some((s) => s.includes(cand) || cand.includes(s)) ||
        jobSearchBlob.includes(cand),
    ).length;
    const ratio = hitCount / Math.min(skillCandidates.size, 5);
    score += Math.round(Math.min(1, ratio) * 45);
  } else {
    score += 20;
  }

  // 2. Role title alignment with profile targetRole or keywords (up to 25 pts)
  const roleTokens = normalizeTokens([
    ...(profile?.targetRole ? [profile.targetRole] : []),
    ...requestedKeywords,
  ]);
  if (roleTokens.length > 0) {
    const titleLower = job.title.toLowerCase();
    const roleHits = roleTokens.filter((t) => titleLower.includes(t)).length;
    score += Math.round(
      Math.min(1, roleHits / Math.min(roleTokens.length, 3)) * 25,
    );
  } else {
    score += 12;
  }

  // 3. Location / remote match (up to 15 pts)
  const targetLocation = (input.location || profile?.location || '').toLowerCase();
  if (input.remoteOnly) {
    score += job.remote ? 15 : 0;
  } else if (targetLocation) {
    if (
      job.location.toLowerCase().includes(targetLocation) ||
      (targetLocation.includes('remote') && job.remote)
    ) {
      score += 15;
    } else if (job.remote) {
      score += 10;
    }
  } else {
    score += 10;
  }

  // 4. Experience & salary alignment (up to 15 pts)
  if (profile?.experienceLevel) {
    const expMatch =
      job.experienceLevel.toLowerCase() ===
      profile.experienceLevel.toLowerCase();
    score += expMatch ? 8 : 3;
  } else {
    score += 5;
  }

  if (profile?.salaryMin !== undefined && job.salaryMin !== undefined) {
    score += job.salaryMin >= profile.salaryMin ? 7 : 2;
  } else {
    score += 5;
  }

  const missingSkills = job.skills.filter((s) => !matchedSkills.includes(s));
  const reasons: string[] = [];
  if (matchedSkills.length > 0) {
    reasons.push(`Matches ${matchedSkills.join(', ')}`);
  }
  if (missingSkills.length > 0) {
    reasons.push(`Missing: ${missingSkills.join(', ')}`);
  }
  if (targetLocation && job.location.toLowerCase().includes(targetLocation)) {
    reasons.push(`Location matches ${job.location}`);
  } else if (job.remote) {
    reasons.push('Remote friendly');
  }

  return {
    ...job,
    matchScore: Math.max(0, Math.min(100, score)),
    matchedSkills,
    reasons,
  };
}

function matchesFilters(job: JobListing, input: SearchJobsInput): boolean {
  if (input.remoteOnly && !job.remote) {
    return false;
  }

  if (input.location) {
    const loc = input.location.toLowerCase();
    const jobLoc = job.location.toLowerCase();
    if (!jobLoc.includes(loc) && !(loc === 'remote' && job.remote)) {
      return false;
    }
  }

  if (input.keywords && input.keywords.length > 0) {
    const blob =
      `${job.title} ${job.company} ${job.description} ${job.skills.join(' ')}`.toLowerCase();
    const hasAnyKeyword = input.keywords.some((kw) =>
      blob.includes(kw.toLowerCase()),
    );
    if (!hasAnyKeyword) return false;
  }

  return true;
}

export async function searchAndSaveJobs(
  userId: string,
  input: SearchJobsInput,
): Promise<{ found: number; saved: number; jobs: MatchedJob[] }> {
  const { profile, parsedResume } = await loadOptionalUserContext(userId);
  const queryKeywords =
    input.keywords && input.keywords.length > 0
      ? input.keywords
      : profile?.targetRole
        ? [profile.targetRole]
        : [];

  const liveJobs = await fetchLiveJobs(queryKeywords);
  const combinedMap = new Map<string, JobListing>();
  for (const job of [...liveJobs, ...JOB_CATALOG]) {
    if (!combinedMap.has(job.jobId)) {
      combinedMap.set(job.jobId, job);
    }
  }

  const filtered = [...combinedMap.values()].filter((job) =>
    matchesFilters(job, input),
  );
  const scored = filtered
    .map((job) => scoreJobListing(job, input, profile, parsedResume))
    .sort((a, b) => b.matchScore - a.matchScore)
    .slice(0, input.limit);

  const savedCount = await withJobsLock(async () => {
    const existing = await readSavedJobs(userId);
    const merged = new Map<string, MatchedJob>();
    for (const item of existing) merged.set(item.jobId, item);
    let newlySaved = 0;
    for (const job of scored) {
      if (!merged.has(job.jobId)) newlySaved += 1;
      merged.set(job.jobId, job);
    }
    const allJobs = [...merged.values()].sort(
      (a, b) => b.matchScore - a.matchScore,
    );
    await writeSavedJobs(userId, allJobs);
    return newlySaved > 0 ? newlySaved : scored.length;
  });

  return {
    found: scored.length,
    saved: savedCount,
    jobs: scored,
  };
}

export async function getMatchedJobs(
  userId: string,
  query: MatchesQuery,
): Promise<{
  jobs: MatchedJob[];
  page: number;
  limit: number;
  total: number;
}> {
  const saved = await readSavedJobs(userId);
  const filtered =
    query.minScore !== undefined
      ? saved.filter((job) => job.matchScore >= query.minScore!)
      : saved;

  const sorted = [...filtered].sort((a, b) => b.matchScore - a.matchScore);
  const offset = (query.page - 1) * query.limit;
  const pageJobs = sorted.slice(offset, offset + query.limit);

  return {
    jobs: pageJobs,
    page: query.page,
    limit: query.limit,
    total: sorted.length,
  };
}

export async function getJobByIdForUser(
  userId: string,
  jobId: string,
): Promise<MatchedJob> {
  const saved = await readSavedJobs(userId);
  const existing = saved.find((j) => j.jobId === jobId);
  if (existing) return existing;

  const catalogMatch = JOB_CATALOG.find((j) => j.jobId === jobId);
  if (!catalogMatch) {
    throw createServiceError('Job not found', 404, 'JOB_NOT_FOUND');
  }

  const { profile, parsedResume } = await loadOptionalUserContext(userId);
  return scoreJobListing(catalogMatch, { limit: 20 }, profile, parsedResume);
}

export async function tailorResumeForJob(
  userId: string,
  jobId: string,
  requestedResumeId?: string,
): Promise<{
  tailoredResumeId: string;
  coverLetter: string;
  matchedSkills: string[];
  missingSkills: string[];
}> {
  const job = await getJobByIdForUser(userId, jobId);

  let targetResumeId = requestedResumeId;
  if (!targetResumeId) {
    const resumes = await listUserResumes(userId);
    if (resumes.length === 0) {
      throw createServiceError(
        'Upload a resume before tailoring to a job',
        400,
        'RESUME_REQUIRED',
      );
    }
    targetResumeId = resumes[0].resumeId;
  }

  const resume = await getResumeById(targetResumeId, userId);
  const userSkillsLower = new Set(
    resume.parsed.skills.map((s) => s.toLowerCase()),
  );

  const matchedSkills = job.skills.filter(
    (skill) =>
      userSkillsLower.has(skill.toLowerCase()) ||
      [...userSkillsLower].some(
        (us) =>
          us.includes(skill.toLowerCase()) || skill.toLowerCase().includes(us),
      ),
  );
  const missingSkills = job.skills.filter((s) => !matchedSkills.includes(s));

  const candidateName = resume.parsed.name || 'Candidate';
  const skillsLine =
    matchedSkills.length > 0
      ? `My verified background includes ${matchedSkills.join(', ')}.`
      : resume.parsed.skills.length > 0
        ? `My verified background includes ${resume.parsed.skills.join(', ')}.`
        : 'I have enclosed my resume detailing my technical background.';

  const experienceLine =
    resume.parsed.experience.length > 0
      ? `Relevant experience from my resume: ${resume.parsed.experience[0]}.`
      : resume.parsed.projects.length > 0
        ? `Relevant project work from my resume: ${resume.parsed.projects[0]}.`
        : '';

  const fallbackCoverLetter = [
    `Dear ${job.company} Hiring Team,`,
    '',
    `I am applying for the ${job.title} role (${job.location}). ${skillsLine}`,
    ...(experienceLine ? [experienceLine] : []),
    '',
    'Thank you for reviewing my application.',
    '',
    'Sincerely,',
    candidateName,
  ].join('\n');

  let coverLetter = fallbackCoverLetter;
  const aiTailor = await generateStructuredJson<{ coverLetter?: unknown }>(
    'Write a concise, genuine cover letter tailored to the job using ONLY facts present in the candidate resume. Never invent skills, experience, or metrics. Return JSON {"coverLetter": string}.',
    JSON.stringify({
      candidate: resume.parsed,
      job: {
        title: job.title,
        company: job.company,
        location: job.location,
        skills: job.skills,
        description: job.description,
      },
      matchedSkills,
    }),
  );
  if (
    aiTailor &&
    typeof aiTailor.coverLetter === 'string' &&
    aiTailor.coverLetter.trim()
  ) {
    coverLetter = aiTailor.coverLetter.trim();
  }

  return {
    tailoredResumeId: resume.resumeId,
    coverLetter,
    matchedSkills,
    missingSkills,
  };
}

export async function deleteUserJobs(userId: string): Promise<void> {
  const pool = getDbPool();
  if (pool) {
    await pool.query('DELETE FROM jobs WHERE user_id = ?', [userId]);
    return;
  }
  await rm(getJobsPath(userId), { force: true });
}
