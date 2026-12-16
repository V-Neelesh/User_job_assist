import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { inflateRawSync, inflateSync } from 'node:zlib';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type {} from 'multer';

export interface AuthenticatedUser {
  id: string;
  email: string;
}

export interface AuthenticatedRequest extends Request {
  user?: AuthenticatedUser;
}

export interface ParsedResume {
  name: string;
  skills: string[];
  experience: string[];
  education: string[];
  projects: string[];
}

export interface ResumeQuestion {
  id: string;
  question: string;
}

export interface ResumeAnalysis {
  fitScore: number;
  strengths: string[];
  gaps: string[];
}

type ResumeSource = 'upload' | 'rewrite';
type DownloadFormat = 'pdf' | 'docx';

interface StoredResumeMetadata {
  resumeId: string;
  rootId: string;
  parentId: string | null;
  userId: string;
  version: number;
  source: ResumeSource;
  originalName: string;
  mimeType: string;
  size: number;
  storedFile: string | null;
  rawText: string;
  parsed: ParsedResume;
  fitScore: number | null;
  questions: ResumeQuestion[];
  answers: Record<string, string>;
  createdAt: string;
}

interface HttpError extends Error {
  status?: number;
  code?: string;
}

const MIME_TO_EXT: ReadonlyMap<string, DownloadFormat> = new Map([
  ['application/pdf', 'pdf'],
  [
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'docx',
  ],
]);

const FORMAT_TO_MIME: Readonly<Record<DownloadFormat, string>> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const UPLOAD_DIR = path.resolve(process.cwd(), 'uploads', 'resumes');

type AsyncRouteHandler = (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
) => Promise<void> | void;

function asyncHandler(handler: AsyncRouteHandler): RequestHandler {
  return (req, res, next) => {
    Promise.resolve(handler(req as AuthenticatedRequest, res, next)).catch(next);
  };
}

function createHttpError(
  message: string,
  status: number,
  code = 'REQUEST_ERROR',
): HttpError {
  const err: HttpError = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

function sendSuccess<T>(res: Response, data: T, status = 200): void {
  res.status(status).json({ success: true, data });
}

function sendError(
  res: Response,
  message: string,
  status: number,
  details: Array<Record<string, unknown>> = [],
): void {
  res.status(status).json({
    success: false,
    error: { message, details },
  });
}

function requireUserId(req: AuthenticatedRequest, res: Response): string | null {
  const userId = req.user?.id;
  if (!userId) {
    sendError(res, 'Authentication required', 401);
    return null;
  }
  return userId;
}

function getParamId(req: Request): string | null {
  const raw = req.params.id;
  const id = Array.isArray(raw) ? raw[0] : raw;
  if (!id || !UUID_REGEX.test(id)) {
    return null;
  }
  return id;
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, code) => String.fromCharCode(Number(code)));
}

function extractDocxText(buffer: Buffer): string {
  // Locate ZIP End of Central Directory (signature 0x06054b50)
  const minOffset = Math.max(0, buffer.length - 65557);
  let eocdOffset = -1;
  for (let i = buffer.length - 22; i >= minOffset; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) return '';

  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);
  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  let cursor = cdOffset;

  for (let idx = 0; idx < totalEntries && cursor + 46 <= buffer.length; idx += 1) {
    if (buffer.readUInt32LE(cursor) !== 0x02014b50) break;

    const method = buffer.readUInt16LE(cursor + 10);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const nameLen = buffer.readUInt16LE(cursor + 28);
    const extraLen = buffer.readUInt16LE(cursor + 30);
    const commentLen = buffer.readUInt16LE(cursor + 32);
    const localHeaderOffset = buffer.readUInt32LE(cursor + 42);
    const entryName = buffer
      .subarray(cursor + 46, cursor + 46 + nameLen)
      .toString('utf8');

    cursor += 46 + nameLen + extraLen + commentLen;

    if (entryName !== 'word/document.xml') continue;
    if (localHeaderOffset + 30 > buffer.length) return '';
    if (buffer.readUInt32LE(localHeaderOffset) !== 0x04034b50) return '';

    const localNameLen = buffer.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const compressed = buffer.subarray(dataStart, dataStart + compressedSize);

    const xmlBuf =
      method === 0
        ? compressed
        : method === 8
          ? inflateRawSync(compressed)
          : null;
    if (!xmlBuf) return '';

    const xml = xmlBuf.toString('utf8');
    return decodeXmlEntities(
      xml
        .replace(/<\/w:p>/g, '\n')
        .replace(/<w:tab\/>/g, ' ')
        .replace(/<w:br[^>]*\/>/g, '\n')
        .replace(/<[^>]+>/g, ''),
    )
      .replace(/[ \t]+\n/g, '\n')
      .trim();
  }

  return '';
}

function unescapePdfLiteral(value: string): string {
  return value
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
    .replace(/\\\(/g, '(')
    .replace(/\\\)/g, ')')
    .replace(/\\\\/g, '\\');
}

function extractPdfOperatorsText(content: string): string[] {
  const lines: string[] = [];
  const textBlockRegex = /BT([\s\S]*?)ET/g;
  let blockMatch: RegExpExecArray | null;

  while ((blockMatch = textBlockRegex.exec(content)) !== null) {
    const block = blockMatch[1];
    const tokenRegex = /\(([^()\\]*(?:\\.[^()\\]*)*)\)|(\bT\*|\bTd\b|\bTD\b)/g;
    let tokenMatch: RegExpExecArray | null;
    let currentLine: string[] = [];

    while ((tokenMatch = tokenRegex.exec(block)) !== null) {
      if (tokenMatch[1] !== undefined) {
        const cleaned = unescapePdfLiteral(tokenMatch[1]).trim();
        if (cleaned) currentLine.push(cleaned);
      } else if (currentLine.length > 0) {
        lines.push(currentLine.join(' '));
        currentLine = [];
      }
    }

    if (currentLine.length > 0) {
      lines.push(currentLine.join(' '));
    }
  }
  return lines;
}

function extractPdfText(buffer: Buffer): string {
  const raw = buffer.toString('latin1');
  const collected: string[] = [];
  const streamRegex = /stream\r?\n([\s\S]*?)endstream/g;
  let match: RegExpExecArray | null;

  while ((match = streamRegex.exec(raw)) !== null) {
    const streamRaw = match[1].replace(/\r?\n$/, '');
    const streamBytes = Buffer.from(streamRaw, 'latin1');
    let decoded = '';
    try {
      decoded = inflateSync(streamBytes).toString('latin1');
    } catch {
      decoded = streamRaw;
    }
    collected.push(...extractPdfOperatorsText(decoded));
  }

  if (collected.length === 0) {
    collected.push(...extractPdfOperatorsText(raw));
  }

  return collected.join('\n').trim();
}

function extractResumeText(buffer: Buffer, mimeType: string): string {
  try {
    if (mimeType === FORMAT_TO_MIME.docx) {
      return extractDocxText(buffer);
    }
    if (mimeType === FORMAT_TO_MIME.pdf) {
      return extractPdfText(buffer);
    }
  } catch {
    return '';
  }
  return '';
}

function detectSection(
  line: string,
): 'skills' | 'experience' | 'education' | 'projects' | null {
  const normalized = line.toLowerCase().replace(/[:\-_]+$/g, '').trim();
  if (/^(technical\s+)?skills?(\s*&\s*tools)?$/.test(normalized)) {
    return 'skills';
  }
  if (/^(work\s+|professional\s+)?experience$/.test(normalized)) {
    return 'experience';
  }
  if (/^(education|academic(\s+background)?)$/.test(normalized)) {
    return 'education';
  }
  if (/^(key\s+|personal\s+)?projects?$/.test(normalized)) {
    return 'projects';
  }
  return null;
}

function uniqueItems(items: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    const trimmed = item.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

function parseResumeText(text: string): ParsedResume {
  const parsed: ParsedResume = {
    name: '',
    skills: [],
    experience: [],
    education: [],
    projects: [],
  };

  if (!text.trim()) return parsed;

  const lines = text
    .split(/\r?\n/)
    .map((l) => l.replace(/^[\s•\-\*]+/, '').trim())
    .filter(Boolean);

  let currentSection: 'skills' | 'experience' | 'education' | 'projects' | null =
    null;

  for (const line of lines) {
    const section = detectSection(line);
    if (section) {
      currentSection = section;
      continue;
    }

    if (!currentSection) {
      const looksLikeContact =
        /@|https?:\/\/|linkedin\.com|github\.com|\+?\d[\d\s\-()]{6,}/i.test(
          line,
        );
      if (!parsed.name && !looksLikeContact && line.split(/\s+/).length <= 5) {
        parsed.name = line;
      }
      continue;
    }

    if (currentSection === 'skills') {
      const splitSkills = line
        .split(/[,;|]/)
        .map((s) => s.trim())
        .filter(Boolean);
      parsed.skills.push(...splitSkills);
    } else {
      parsed[currentSection].push(line);
    }
  }

  parsed.skills = uniqueItems(parsed.skills);
  parsed.experience = uniqueItems(parsed.experience);
  parsed.education = uniqueItems(parsed.education);
  parsed.projects = uniqueItems(parsed.projects);
  return parsed;
}

async function saveMetadata(metadata: StoredResumeMetadata): Promise<void> {
  await mkdir(UPLOAD_DIR, { recursive: true });
  const metadataPath = path.join(UPLOAD_DIR, `${metadata.resumeId}.json`);
  await writeFile(metadataPath, JSON.stringify(metadata, null, 2), 'utf8');
}

async function loadOwnedResume(
  resumeId: string,
  userId: string,
): Promise<StoredResumeMetadata> {
  const metadataPath = path.join(UPLOAD_DIR, `${resumeId}.json`);
  let raw: string;
  try {
    raw = await readFile(metadataPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw createHttpError('Resume not found', 404, 'RESUME_NOT_FOUND');
    }
    throw error;
  }

  const metadata = JSON.parse(raw) as StoredResumeMetadata;
  if (metadata.userId !== userId) {
    throw createHttpError('Resume not found', 404, 'RESUME_NOT_FOUND');
  }
  return metadata;
}

async function listRootResumes(
  rootId: string,
  userId: string,
): Promise<StoredResumeMetadata[]> {
  let files: string[];
  try {
    files = await readdir(UPLOAD_DIR);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return [];
    }
    throw error;
  }

  const versions: StoredResumeMetadata[] = [];
  for (const file of files) {
    if (!file.endsWith('.json')) continue;
    const raw = await readFile(path.join(UPLOAD_DIR, file), 'utf8');
    const item = JSON.parse(raw) as StoredResumeMetadata;
    if (item.userId === userId && item.rootId === rootId) {
      versions.push(item);
    }
  }

  versions.sort((a, b) => a.version - b.version);
  return versions;
}

function analyzeParsedResume(
  parsed: ParsedResume,
  rawText: string,
): ResumeAnalysis {
  let score = 0;
  const strengths: string[] = [];
  const gaps: string[] = [];

  if (parsed.name.trim()) {
    score += 15;
    strengths.push('Candidate name is clearly identified.');
  } else {
    gaps.push('Missing candidate name in the resume header.');
  }

  if (parsed.skills.length >= 5) {
    score += 25;
    strengths.push(`Lists ${parsed.skills.length} relevant skills.`);
  } else if (parsed.skills.length > 0) {
    score += 12;
    gaps.push('Skills section is brief; consider adding more core tools/skills.');
  } else {
    gaps.push('No skills section detected.');
  }

  if (parsed.experience.length >= 2) {
    score += 25;
    strengths.push('Includes structured work experience details.');
  } else if (parsed.experience.length === 1) {
    score += 12;
    gaps.push('Work experience needs more role details and bullet points.');
  } else {
    gaps.push('No work experience section detected.');
  }

  if (parsed.education.length > 0) {
    score += 15;
    strengths.push('Education background is included.');
  } else {
    gaps.push('No education details detected.');
  }

  if (parsed.projects.length > 0) {
    score += 10;
    strengths.push('Includes project highlights.');
  } else {
    gaps.push('No projects section detected.');
  }

  const hasMetrics =
    /\b\d+%|\b\d+\+|\$\d+/i.test(rawText) ||
    parsed.experience.some((e) => /\b\d+%|\b\d+\+|\$\d+/i.test(e)) ||
    parsed.projects.some((p) => /\b\d+%|\b\d+\+|\$\d+/i.test(p));

  if (hasMetrics) {
    score += 10;
    strengths.push('Contains measurable metrics or quantified outcomes.');
  } else {
    gaps.push('Missing quantified metrics (e.g., %, latency, scale, revenue).');
  }

  return {
    fitScore: Math.min(100, score),
    strengths,
    gaps,
  };
}

function buildClarificationQuestions(parsed: ParsedResume): ResumeQuestion[] {
  const questions: ResumeQuestion[] = [];

  if (!parsed.name.trim()) {
    questions.push({
      id: 'candidate_name',
      question: 'What full name should appear at the top of your resume?',
    });
  }

  if (parsed.skills.length < 5) {
    questions.push({
      id: 'additional_skills',
      question:
        'Which verified technical skills, tools, or frameworks would you like added (comma-separated)?',
    });
  }

  if (parsed.experience.length === 0) {
    questions.push({
      id: 'work_experience',
      question:
        'Describe your relevant work experience or internships (role, company, and what you delivered).',
    });
  } else {
    questions.push({
      id: 'experience_metrics',
      question:
        'What measurable impact or outcomes did you achieve in your past roles (only share real numbers/facts)?',
    });
  }

  if (parsed.education.length === 0) {
    questions.push({
      id: 'education_details',
      question:
        'What degree, institution, and graduation year should be listed under Education?',
    });
  }

  if (parsed.projects.length === 0) {
    questions.push({
      id: 'project_highlights',
      question:
        'Share any real projects you built (project name, tech stack, and outcome).',
    });
  }

  return questions;
}

function splitNonEmptyLines(value: string): string[] {
  return value
    .split(/\r?\n|;/)
    .map((part) => part.trim())
    .filter(Boolean);
}

// Rewrites use ONLY the original parsed resume plus user-provided answers; never invent facts.
function applyGroundedAnswers(
  original: ParsedResume,
  answers: Record<string, string>,
): { updated: ParsedResume; changesSummary: string[] } {
  const updated: ParsedResume = {
    name: original.name.trim(),
    skills: uniqueItems(original.skills),
    experience: uniqueItems(original.experience),
    education: uniqueItems(original.education),
    projects: uniqueItems(original.projects),
  };
  const changesSummary: string[] = [];

  const candidateName = answers.candidate_name?.trim();
  if (candidateName && candidateName !== updated.name) {
    updated.name = candidateName;
    changesSummary.push('Updated candidate name from user-provided answer.');
  }

  const additionalSkills = answers.additional_skills?.trim();
  if (additionalSkills) {
    const incoming = additionalSkills
      .split(/[,;|]/)
      .map((s) => s.trim())
      .filter(Boolean);
    const beforeCount = updated.skills.length;
    updated.skills = uniqueItems([...updated.skills, ...incoming]);
    const added = updated.skills.length - beforeCount;
    if (added > 0) {
      changesSummary.push(`Added ${added} user-confirmed skill(s).`);
    }
  }

  for (const key of ['work_experience', 'experience_metrics'] as const) {
    const value = answers[key]?.trim();
    if (!value) continue;
    const beforeCount = updated.experience.length;
    updated.experience = uniqueItems([
      ...updated.experience,
      ...splitNonEmptyLines(value),
    ]);
    const added = updated.experience.length - beforeCount;
    if (added > 0) {
      changesSummary.push(
        `Added ${added} experience entry/detail(s) from your answers.`,
      );
    }
  }

  const educationDetails = answers.education_details?.trim();
  if (educationDetails) {
    const beforeCount = updated.education.length;
    updated.education = uniqueItems([
      ...updated.education,
      ...splitNonEmptyLines(educationDetails),
    ]);
    if (updated.education.length > beforeCount) {
      changesSummary.push('Added education details from your answers.');
    }
  }

  const projectHighlights = answers.project_highlights?.trim();
  if (projectHighlights) {
    const beforeCount = updated.projects.length;
    updated.projects = uniqueItems([
      ...updated.projects,
      ...splitNonEmptyLines(projectHighlights),
    ]);
    if (updated.projects.length > beforeCount) {
      changesSummary.push('Added project highlights from your answers.');
    }
  }

  if (changesSummary.length === 0) {
    changesSummary.push(
      'Normalized formatting across existing resume sections with no new external facts.',
    );
  }

  return { updated, changesSummary };
}

function formatResumeLines(metadata: StoredResumeMetadata): string[] {
  const { parsed, rawText } = metadata;
  const lines: string[] = [];

  if (parsed.name) lines.push(parsed.name, '');
  if (parsed.skills.length > 0) {
    lines.push('SKILLS', parsed.skills.join(', '), '');
  }
  if (parsed.experience.length > 0) {
    lines.push('EXPERIENCE', ...parsed.experience.map((e) => `- ${e}`), '');
  }
  if (parsed.education.length > 0) {
    lines.push('EDUCATION', ...parsed.education.map((e) => `- ${e}`), '');
  }
  if (parsed.projects.length > 0) {
    lines.push('PROJECTS', ...parsed.projects.map((p) => `- ${p}`), '');
  }

  if (lines.length === 0 && rawText.trim()) {
    return rawText.split(/\r?\n/);
  }
  if (lines.length === 0) {
    return [`Resume ID: ${metadata.resumeId}`, `Version: ${metadata.version}`];
  }
  return lines;
}

function sanitizeAsciiForPdf(line: string): string {
  return line
    .replace(/[•–—]/g, '-')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function wrapTextLine(line: string, maxChars = 86): string[] {
  if (line.length <= maxChars) return [line];
  const words = line.split(/\s+/);
  const wrapped: string[] = [];
  let current = '';
  for (const word of words) {
    if (!current) {
      current = word;
    } else if (current.length + 1 + word.length <= maxChars) {
      current = `${current} ${word}`;
    } else {
      wrapped.push(current);
      current = word;
    }
  }
  if (current) wrapped.push(current);
  return wrapped;
}

function buildMinimalPdf(rawLines: string[]): Buffer {
  const wrappedLines = rawLines
    .flatMap((line) => (line ? wrapTextLine(line) : ['']))
    .slice(0, 48);

  const ops: string[] = ['BT', '/F1 11 Tf', '50 750 Td', '14 TL'];
  for (const line of wrappedLines) {
    ops.push(`(${sanitizeAsciiForPdf(line)}) Tj`, 'T*');
  }
  ops.push('ET');
  const stream = ops.join('\n');

  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n',
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    `5 0 obj\n<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream\nendobj\n`,
  ];

  const chunks: string[] = ['%PDF-1.4\n'];
  const offsets: number[] = [0];
  let byteOffset = Buffer.byteLength(chunks[0], 'latin1');

  for (const obj of objects) {
    offsets.push(byteOffset);
    chunks.push(obj);
    byteOffset += Buffer.byteLength(obj, 'latin1');
  }

  const xrefStart = byteOffset;
  chunks.push(`xref\n0 ${objects.length + 1}\n`);
  chunks.push('0000000000 65535 f \n');
  for (let i = 1; i < offsets.length; i += 1) {
    chunks.push(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  }
  chunks.push(
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`,
  );

  return Buffer.from(chunks.join(''), 'latin1');
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function crc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i += 1) {
    crc ^= data[i];
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 1) !== 0 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildZipArchive(
  files: Array<{ name: string; content: Buffer }>,
): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBuf = Buffer.from(file.name, 'utf8');
    const fileCrc = crc32(file.content);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(0, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(fileCrc, 14);
    localHeader.writeUInt32LE(file.content.length, 18);
    localHeader.writeUInt32LE(file.content.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, file.content);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(0, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(fileCrc, 16);
    centralHeader.writeUInt32LE(file.content.length, 20);
    centralHeader.writeUInt32LE(file.content.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + file.content.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

function buildMinimalDocx(lines: string[]): Buffer {
  const paragraphs = lines
    .map((line) => `<w:p><w:r><w:t>${escapeXml(line)}</w:t></w:r></w:p>`)
    .join('');

  const contentTypes =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
    '</Types>';

  const rels =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
    '</Relationships>';

  const documentXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
    `<w:body>${paragraphs}</w:body>` +
    '</w:document>';

  return buildZipArchive([
    { name: '[Content_Types].xml', content: Buffer.from(contentTypes, 'utf8') },
    { name: '_rels/.rels', content: Buffer.from(rels, 'utf8') },
    { name: 'word/document.xml', content: Buffer.from(documentXml, 'utf8') },
  ]);
}

// ROUTE: POST /resume/upload
// INPUT: multipart field resume (PDF or DOCX, max 5 MB)
// OUTPUT: { resumeId, parsed: { name, skills, experience, education, projects } }
export const upload = asyncHandler(async (req, res) => {
  const userId = requireUserId(req, res);
  if (!userId) return;

  const file = req.file;
  if (!file) {
    sendError(res, 'A resume file is required', 400);
    return;
  }

  const format = MIME_TO_EXT.get(file.mimetype);
  if (!format) {
    sendError(res, 'Only PDF and DOCX resumes are allowed', 400);
    return;
  }

  const resumeId = randomUUID();
  const storedFile = `${resumeId}.${format}`;
  const rawText = extractResumeText(file.buffer, file.mimetype);
  const parsed = parseResumeText(rawText);

  const metadata: StoredResumeMetadata = {
    resumeId,
    rootId: resumeId,
    parentId: null,
    userId,
    version: 1,
    source: 'upload',
    originalName: file.originalname,
    mimeType: file.mimetype,
    size: file.size,
    storedFile,
    rawText,
    parsed,
    fitScore: null,
    questions: [],
    answers: {},
    createdAt: new Date().toISOString(),
  };

  await mkdir(UPLOAD_DIR, { recursive: true });
  await writeFile(path.join(UPLOAD_DIR, storedFile), file.buffer);
  await saveMetadata(metadata);

  sendSuccess(
    res,
    {
      resumeId: metadata.resumeId,
      parsed: metadata.parsed,
    },
    201,
  );
});

// ROUTE: GET /resume/:id
// OUTPUT: { resumeId, version, source, parsed }
export const getResume = asyncHandler(async (req, res) => {
  const userId = requireUserId(req, res);
  if (!userId) return;

  const resumeId = getParamId(req);
  if (!resumeId) {
    sendError(res, 'Valid resume id (UUID) is required', 400);
    return;
  }

  const metadata = await loadOwnedResume(resumeId, userId);
  sendSuccess(res, {
    resumeId: metadata.resumeId,
    version: metadata.version,
    source: metadata.source,
    parsed: metadata.parsed,
  });
});

// ROUTE: POST /resume/:id/analyze
// OUTPUT: { fitScore, strengths, gaps }
export const analyze = asyncHandler(async (req, res) => {
  const userId = requireUserId(req, res);
  if (!userId) return;

  const resumeId = getParamId(req);
  if (!resumeId) {
    sendError(res, 'Valid resume id (UUID) is required', 400);
    return;
  }

  const metadata = await loadOwnedResume(resumeId, userId);
  const analysis = analyzeParsedResume(metadata.parsed, metadata.rawText);

  metadata.fitScore = analysis.fitScore;
  await saveMetadata(metadata);

  sendSuccess(res, analysis);
});

// ROUTE: GET /resume/:id/questions
// OUTPUT: { questions: [{ id, question }] }
export const getQuestions = asyncHandler(async (req, res) => {
  const userId = requireUserId(req, res);
  if (!userId) return;

  const resumeId = getParamId(req);
  if (!resumeId) {
    sendError(res, 'Valid resume id (UUID) is required', 400);
    return;
  }

  const metadata = await loadOwnedResume(resumeId, userId);
  const questions = buildClarificationQuestions(metadata.parsed);

  metadata.questions = questions;
  await saveMetadata(metadata);

  sendSuccess(res, { questions });
});

// ROUTE: POST /resume/:id/answers
// INPUT: body { answers: [{ id, answer }] }
// OUTPUT: { saved: true }
export const saveAnswers = asyncHandler(async (req, res) => {
  const userId = requireUserId(req, res);
  if (!userId) return;

  const resumeId = getParamId(req);
  if (!resumeId) {
    sendError(res, 'Valid resume id (UUID) is required', 400);
    return;
  }

  const body = req.body as { answers?: unknown } | undefined;
  if (!Array.isArray(body?.answers) || body.answers.length === 0) {
    sendError(res, 'A non-empty answers array is required', 400);
    return;
  }

  const metadata = await loadOwnedResume(resumeId, userId);
  for (const item of body.answers) {
    if (
      typeof item !== 'object' ||
      item === null ||
      typeof (item as { id?: unknown }).id !== 'string' ||
      !(item as { id: string }).id.trim() ||
      typeof (item as { answer?: unknown }).answer !== 'string'
    ) {
      sendError(
        res,
        'Each answer must include a non-empty string id and string answer',
        400,
      );
      return;
    }

    const entry = item as { id: string; answer: string };
    metadata.answers[entry.id.trim()] = entry.answer.trim();
  }

  await saveMetadata(metadata);
  sendSuccess(res, { saved: true });
});

// ROUTE: POST /resume/:id/rewrite
// OUTPUT: { newResumeId, changesSummary }
export const rewrite = asyncHandler(async (req, res) => {
  const userId = requireUserId(req, res);
  if (!userId) return;

  const resumeId = getParamId(req);
  if (!resumeId) {
    sendError(res, 'Valid resume id (UUID) is required', 400);
    return;
  }

  const base = await loadOwnedResume(resumeId, userId);
  const existingVersions = await listRootResumes(base.rootId, userId);
  const maxVersion = existingVersions.reduce(
    (max, item) => Math.max(max, item.version),
    base.version,
  );

  const { updated, changesSummary } = applyGroundedAnswers(
    base.parsed,
    base.answers,
  );
  const newResumeId = randomUUID();

  const rewritten: StoredResumeMetadata = {
    resumeId: newResumeId,
    rootId: base.rootId,
    parentId: base.resumeId,
    userId,
    version: maxVersion + 1,
    source: 'rewrite',
    originalName: base.originalName,
    mimeType: base.mimeType,
    size: base.size,
    storedFile: null,
    rawText: formatResumeLines({ ...base, parsed: updated }).join('\n'),
    parsed: updated,
    fitScore: null,
    questions: [],
    answers: { ...base.answers },
    createdAt: new Date().toISOString(),
  };

  await saveMetadata(rewritten);

  sendSuccess(
    res,
    {
      newResumeId,
      changesSummary,
    },
    201,
  );
});

// ROUTE: GET /resume/:id/versions
// OUTPUT: { versions: [{ resumeId, version, source, fitScore, createdAt }] }
export const getVersions = asyncHandler(async (req, res) => {
  const userId = requireUserId(req, res);
  if (!userId) return;

  const resumeId = getParamId(req);
  if (!resumeId) {
    sendError(res, 'Valid resume id (UUID) is required', 400);
    return;
  }

  const metadata = await loadOwnedResume(resumeId, userId);
  const records = await listRootResumes(metadata.rootId, userId);

  sendSuccess(res, {
    versions: records.map((item) => ({
      resumeId: item.resumeId,
      version: item.version,
      source: item.source,
      fitScore: item.fitScore,
      createdAt: item.createdAt,
    })),
  });
});

// ROUTE: GET /resume/:id/download
// INPUT: params { id: uuid }, query { format?: 'pdf' | 'docx' }
// OUTPUT: binary file download
export const download = asyncHandler(async (req, res) => {
  const userId = requireUserId(req, res);
  if (!userId) return;

  const resumeId = getParamId(req);
  if (!resumeId) {
    sendError(res, 'Valid resume id (UUID) is required', 400);
    return;
  }

  const rawFormat = req.query.format;
  const requested = Array.isArray(rawFormat) ? rawFormat[0] : rawFormat;
  const format: DownloadFormat =
    requested === undefined ? 'pdf' : (String(requested) as DownloadFormat);

  if (format !== 'pdf' && format !== 'docx') {
    sendError(res, 'Download format must be pdf or docx', 400);
    return;
  }

  const metadata = await loadOwnedResume(resumeId, userId);
  const contentType = FORMAT_TO_MIME[format];
  const fileName = `resume-v${metadata.version}.${format}`;

  let fileBuffer: Buffer | null = null;
  if (
    metadata.source === 'upload' &&
    metadata.storedFile &&
    MIME_TO_EXT.get(metadata.mimeType) === format
  ) {
    try {
      fileBuffer = await readFile(path.join(UPLOAD_DIR, metadata.storedFile));
    } catch {
      fileBuffer = null;
    }
  }

  if (!fileBuffer) {
    const lines = formatResumeLines(metadata);
    fileBuffer =
      format === 'pdf' ? buildMinimalPdf(lines) : buildMinimalDocx(lines);
  }

  res.setHeader('Content-Type', contentType);
  res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
  res.status(200).send(fileBuffer);
});
