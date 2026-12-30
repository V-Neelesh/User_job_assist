import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { inflateRawSync, inflateSync } from 'node:zlib';
import type { RowDataPacket } from 'mysql2/promise';
import type {} from 'multer';
import { getDbPool, parseJsonColumn } from '../db/database.ts';
import { generateStructuredJson } from './llm.service.ts';
import { getProfileByUserId, type UserProfile } from './profile.service.ts';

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

export interface ResumeVersionItem {
  resumeId: string;
  version: number;
  source: ResumeSource;
  fitScore: number | null;
  createdAt: string;
}

export type ResumeSource = 'upload' | 'rewrite';
export type DownloadFormat = 'pdf' | 'docx';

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

interface ServiceError extends Error {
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

function getUploadDir(): string {
  return path.resolve(process.cwd(), 'uploads', 'resumes');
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

    return decodeXmlEntities(
      xmlBuf
        .toString('utf8')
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
    if (mimeType === FORMAT_TO_MIME.docx) return extractDocxText(buffer);
    if (mimeType === FORMAT_TO_MIME.pdf) return extractPdfText(buffer);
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
      parsed.skills.push(
        ...line
          .split(/[,;|]/)
          .map((s) => s.trim())
          .filter(Boolean),
      );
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

function rowToResumeMetadata(
  row: RowDataPacket,
  qaRows: RowDataPacket[],
): StoredResumeMetadata {
  const questions: ResumeQuestion[] = [];
  const answers: Record<string, string> = {};
  for (const qa of qaRows) {
    const qId = String(qa.question_id);
    if (typeof qa.question === 'string' && qa.question) {
      questions.push({ id: qId, question: qa.question });
    }
    if (typeof qa.answer === 'string' && qa.answer) {
      answers[qId] = qa.answer;
    }
  }

  return {
    resumeId: String(row.id),
    rootId: String(row.root_id),
    parentId: row.parent_id ? String(row.parent_id) : null,
    userId: String(row.user_id),
    version: Number(row.version),
    source: row.source === 'rewrite' ? 'rewrite' : 'upload',
    originalName: String(row.original_name),
    mimeType: String(row.mime_type),
    size: Number(row.size_bytes),
    storedFile: row.stored_file ? String(row.stored_file) : null,
    rawText: String(row.raw_text || ''),
    parsed: parseJsonColumn<ParsedResume>(row.parsed_json),
    fitScore:
      row.fit_score !== null && row.fit_score !== undefined
        ? Number(row.fit_score)
        : null,
    questions,
    answers,
    createdAt: String(row.created_at),
  };
}

async function saveMetadata(metadata: StoredResumeMetadata): Promise<void> {
  const pool = getDbPool();
  if (pool) {
    await pool.query(
      `INSERT INTO resumes
       (id, root_id, parent_id, user_id, version, source, original_name, mime_type, size_bytes, stored_file, raw_text, parsed_json, fit_score, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         parsed_json = VALUES(parsed_json),
         fit_score = VALUES(fit_score)`,
      [
        metadata.resumeId,
        metadata.rootId,
        metadata.parentId,
        metadata.userId,
        metadata.version,
        metadata.source,
        metadata.originalName,
        metadata.mimeType,
        metadata.size,
        metadata.storedFile,
        metadata.rawText,
        JSON.stringify(metadata.parsed),
        metadata.fitScore,
        metadata.createdAt,
      ],
    );

    const now = new Date().toISOString();
    const questionMap = new Map(metadata.questions.map((q) => [q.id, q.question]));
    const allIds = new Set([
      ...questionMap.keys(),
      ...Object.keys(metadata.answers),
    ]);
    for (const qId of allIds) {
      const qText = questionMap.get(qId) || qId;
      const answer = metadata.answers[qId] ?? null;
      const status = answer ? 'answered' : 'pending';
      await pool.query(
        `INSERT INTO qa_items (resume_id, question_id, question, answer, status, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           question = VALUES(question),
           answer = COALESCE(VALUES(answer), answer),
           status = VALUES(status),
           updated_at = VALUES(updated_at)`,
        [metadata.resumeId, qId, qText, answer, status, now],
      );
    }
    return;
  }

  const uploadDir = getUploadDir();
  await mkdir(uploadDir, { recursive: true });
  await writeFile(
    path.join(uploadDir, `${metadata.resumeId}.json`),
    JSON.stringify(metadata, null, 2),
    'utf8',
  );
}

async function loadOwnedResume(
  resumeId: string,
  userId: string,
): Promise<StoredResumeMetadata> {
  const pool = getDbPool();
  if (pool) {
    const [rows] = await pool.query<RowDataPacket[]>(
      'SELECT * FROM resumes WHERE id = ? AND user_id = ? LIMIT 1',
      [resumeId, userId],
    );
    if (rows.length === 0) {
      throw createServiceError('Resume not found', 404, 'RESUME_NOT_FOUND');
    }
    const [qaRows] = await pool.query<RowDataPacket[]>(
      'SELECT question_id, question, answer FROM qa_items WHERE resume_id = ?',
      [resumeId],
    );
    return rowToResumeMetadata(rows[0], qaRows);
  }

  const metadataPath = path.join(getUploadDir(), `${resumeId}.json`);
  let raw: string;
  try {
    raw = await readFile(metadataPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw createServiceError('Resume not found', 404, 'RESUME_NOT_FOUND');
    }
    throw error;
  }

  const metadata = JSON.parse(raw) as StoredResumeMetadata;
  if (metadata.userId !== userId) {
    throw createServiceError('Resume not found', 404, 'RESUME_NOT_FOUND');
  }
  return metadata;
}

async function listUserMetadata(userId: string): Promise<StoredResumeMetadata[]> {
  const pool = getDbPool();
  if (pool) {
    const [rows] = await pool.query<RowDataPacket[]>(
      'SELECT * FROM resumes WHERE user_id = ? ORDER BY created_at DESC',
      [userId],
    );
    return rows.map((row) => rowToResumeMetadata(row, []));
  }

  const uploadDir = getUploadDir();
  let files: string[];
  try {
    files = await readdir(uploadDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }

  const items: StoredResumeMetadata[] = [];
  for (const file of files) {
    if (!file.endsWith('.json')) continue;
    const raw = await readFile(path.join(uploadDir, file), 'utf8');
    const item = JSON.parse(raw) as StoredResumeMetadata;
    if (item.userId === userId) {
      items.push(item);
    }
  }
  return items;
}

async function listRootResumes(
  rootId: string,
  userId: string,
): Promise<StoredResumeMetadata[]> {
  const items = await listUserMetadata(userId);
  const versions = items.filter((item) => item.rootId === rootId);
  versions.sort((a, b) => a.version - b.version);
  return versions;
}

export async function listUserResumes(
  userId: string,
): Promise<ResumeVersionItem[]> {
  const items = await listUserMetadata(userId);
  items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return items.map((item) => ({
    resumeId: item.resumeId,
    version: item.version,
    source: item.source,
    fitScore: item.fitScore,
    createdAt: item.createdAt,
  }));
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
    const before = updated.skills.length;
    updated.skills = uniqueItems([...updated.skills, ...incoming]);
    const added = updated.skills.length - before;
    if (added > 0) {
      changesSummary.push(`Added ${added} user-confirmed skill(s).`);
    }
  }

  for (const key of ['work_experience', 'experience_metrics'] as const) {
    const value = answers[key]?.trim();
    if (!value) continue;
    const before = updated.experience.length;
    updated.experience = uniqueItems([
      ...updated.experience,
      ...splitNonEmptyLines(value),
    ]);
    const added = updated.experience.length - before;
    if (added > 0) {
      changesSummary.push(
        `Added ${added} experience entry/detail(s) from your answers.`,
      );
    }
  }

  const educationDetails = answers.education_details?.trim();
  if (educationDetails) {
    const before = updated.education.length;
    updated.education = uniqueItems([
      ...updated.education,
      ...splitNonEmptyLines(educationDetails),
    ]);
    if (updated.education.length > before) {
      changesSummary.push('Added education details from your answers.');
    }
  }

  const projectHighlights = answers.project_highlights?.trim();
  if (projectHighlights) {
    const before = updated.projects.length;
    updated.projects = uniqueItems([
      ...updated.projects,
      ...splitNonEmptyLines(projectHighlights),
    ]);
    if (updated.projects.length > before) {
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

  if (lines.length === 0 && rawText.trim()) return rawText.split(/\r?\n/);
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
    localHeader.writeUInt32LE(fileCrc, 14);
    localHeader.writeUInt32LE(file.content.length, 18);
    localHeader.writeUInt32LE(file.content.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);

    localParts.push(localHeader, nameBuf, file.content);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt32LE(fileCrc, 16);
    centralHeader.writeUInt32LE(file.content.length, 20);
    centralHeader.writeUInt32LE(file.content.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + file.content.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);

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

function normalizeParsedResume(
  candidate: Partial<ParsedResume> | null | undefined,
  fallback: ParsedResume,
): ParsedResume {
  if (!candidate) return fallback;
  const toList = (val: unknown, fb: string[]) =>
    Array.isArray(val)
      ? uniqueItems(val.filter((item): item is string => typeof item === 'string'))
      : fb;

  return {
    name:
      typeof candidate.name === 'string' && candidate.name.trim()
        ? candidate.name.trim()
        : fallback.name,
    skills: toList(candidate.skills, fallback.skills),
    experience: toList(candidate.experience, fallback.experience),
    education: toList(candidate.education, fallback.education),
    projects: toList(candidate.projects, fallback.projects),
  };
}

async function loadOptionalProfile(userId: string): Promise<UserProfile | null> {
  try {
    return await getProfileByUserId(userId);
  } catch {
    return null;
  }
}

export async function uploadResumeFile(
  userId: string,
  file: Express.Multer.File,
): Promise<{ resumeId: string; parsed: ParsedResume }> {
  const format = MIME_TO_EXT.get(file.mimetype);
  if (!format) {
    throw createServiceError(
      'Only PDF and DOCX resumes are allowed',
      400,
      'INVALID_FILE_TYPE',
    );
  }

  const uploadDir = getUploadDir();
  const resumeId = randomUUID();
  const storedFile = `${resumeId}.${format}`;
  const rawText = extractResumeText(file.buffer, file.mimetype);
  const heuristicParsed = parseResumeText(rawText);

  let parsed = heuristicParsed;
  if (rawText.trim()) {
    const aiParsed = await generateStructuredJson<Partial<ParsedResume>>(
      'Extract resume details strictly from the provided resume text. Return JSON matching {"name": string, "skills": string[], "experience": string[], "education": string[], "projects": string[]}. Never invent facts not present in the text.',
      rawText.slice(0, 12000),
    );
    parsed = normalizeParsedResume(aiParsed, heuristicParsed);
  }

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

  await mkdir(uploadDir, { recursive: true });
  await writeFile(path.join(uploadDir, storedFile), file.buffer);
  await saveMetadata(metadata);

  return { resumeId, parsed };
}

export async function getResumeById(
  resumeId: string,
  userId: string,
): Promise<{
  resumeId: string;
  version: number;
  source: ResumeSource;
  parsed: ParsedResume;
}> {
  const metadata = await loadOwnedResume(resumeId, userId);
  return {
    resumeId: metadata.resumeId,
    version: metadata.version,
    source: metadata.source,
    parsed: metadata.parsed,
  };
}

export async function analyzeResumeById(
  resumeId: string,
  userId: string,
): Promise<ResumeAnalysis> {
  const metadata = await loadOwnedResume(resumeId, userId);
  const { parsed, rawText } = metadata;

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
    gaps.push('Skills section is brief; consider adding more core skills.');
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

  let analysis: ResumeAnalysis = {
    fitScore: Math.min(100, score),
    strengths,
    gaps,
  };

  const profile = await loadOptionalProfile(userId);
  const aiAnalysis = await generateStructuredJson<Partial<ResumeAnalysis>>(
    'Evaluate resume fit against the user career goal (if provided). Return JSON matching {"fitScore": number (0-100), "strengths": string[], "gaps": string[]}. Be concise and factual.',
    JSON.stringify({ parsed, profile }),
  );
  if (
    aiAnalysis &&
    typeof aiAnalysis.fitScore === 'number' &&
    Array.isArray(aiAnalysis.strengths) &&
    Array.isArray(aiAnalysis.gaps)
  ) {
    analysis = {
      fitScore: Math.max(0, Math.min(100, Math.round(aiAnalysis.fitScore))),
      strengths: aiAnalysis.strengths.filter(
        (s): s is string => typeof s === 'string' && Boolean(s.trim()),
      ),
      gaps: aiAnalysis.gaps.filter(
        (g): g is string => typeof g === 'string' && Boolean(g.trim()),
      ),
    };
  }

  metadata.fitScore = analysis.fitScore;
  await saveMetadata(metadata);

  return analysis;
}

export async function getQuestionsForResume(
  resumeId: string,
  userId: string,
): Promise<ResumeQuestion[]> {
  const metadata = await loadOwnedResume(resumeId, userId);
  const { parsed } = metadata;
  const fallbackQuestions: ResumeQuestion[] = [];

  if (!parsed.name.trim()) {
    fallbackQuestions.push({
      id: 'candidate_name',
      question: 'What full name should appear at the top of your resume?',
    });
  }

  if (parsed.skills.length < 5) {
    fallbackQuestions.push({
      id: 'additional_skills',
      question:
        'Which verified technical skills, tools, or frameworks would you like added (comma-separated)?',
    });
  }

  if (parsed.experience.length === 0) {
    fallbackQuestions.push({
      id: 'work_experience',
      question:
        'Describe your relevant work experience or internships (role, company, and what you delivered).',
    });
  } else {
    fallbackQuestions.push({
      id: 'experience_metrics',
      question:
        'What measurable impact or outcomes did you achieve in your past roles (only share real numbers/facts)?',
    });
  }

  if (parsed.education.length === 0) {
    fallbackQuestions.push({
      id: 'education_details',
      question:
        'What degree, institution, and graduation year should be listed under Education?',
    });
  }

  if (parsed.projects.length === 0) {
    fallbackQuestions.push({
      id: 'project_highlights',
      question:
        'Share any real projects you built (project name, tech stack, and outcome).',
    });
  }

  let questions = fallbackQuestions;
  const profile = await loadOptionalProfile(userId);
  const aiQuestions = await generateStructuredJson<{
    questions?: Array<{ id?: unknown; question?: unknown }>;
  }>(
    'Generate 2-5 concise, practical clarification questions to fill missing gaps in the user resume for their career goal. Return JSON {"questions": [{"id": string, "question": string}]}.',
    JSON.stringify({ parsed, profile, suggestedIds: fallbackQuestions.map((q) => q.id) }),
  );
  if (aiQuestions && Array.isArray(aiQuestions.questions) && aiQuestions.questions.length > 0) {
    const valid = aiQuestions.questions.filter(
      (q): q is ResumeQuestion =>
        typeof q.id === 'string' &&
        Boolean(q.id.trim()) &&
        typeof q.question === 'string' &&
        Boolean(q.question.trim()),
    );
    if (valid.length > 0) questions = valid;
  }

  metadata.questions = questions;
  await saveMetadata(metadata);
  return questions;
}

export async function saveAnswersForResume(
  resumeId: string,
  userId: string,
  answers: Array<{ id: string; answer: string }>,
): Promise<void> {
  const metadata = await loadOwnedResume(resumeId, userId);
  for (const item of answers) {
    metadata.answers[item.id.trim()] = item.answer.trim();
  }
  await saveMetadata(metadata);
}

export async function rewriteResumeById(
  resumeId: string,
  userId: string,
): Promise<{ newResumeId: string; changesSummary: string[] }> {
  const base = await loadOwnedResume(resumeId, userId);
  const versions = await listRootResumes(base.rootId, userId);
  const maxVersion = versions.reduce(
    (max, item) => Math.max(max, item.version),
    base.version,
  );

  const fallbackRewrite = applyGroundedAnswers(base.parsed, base.answers);
  let updated = fallbackRewrite.updated;
  let changesSummary = fallbackRewrite.changesSummary;

  const profile = await loadOptionalProfile(userId);
  const aiRewrite = await generateStructuredJson<{
    parsed?: Partial<ParsedResume>;
    changesSummary?: unknown;
  }>(
    'Rewrite and polish the resume for the user career goal using ONLY facts from the original resume and the user-provided answers. STRICT SAFETY RULE: Never invent new skills, companies, jobs, degrees, or numbers. Return JSON {"parsed": {"name": string, "skills": string[], "experience": string[], "education": string[], "projects": string[]}, "changesSummary": string[]}.',
    JSON.stringify({
      originalParsed: base.parsed,
      userAnswers: base.answers,
      profile,
    }),
  );
  if (aiRewrite?.parsed) {
    updated = normalizeParsedResume(aiRewrite.parsed, fallbackRewrite.updated);
    if (Array.isArray(aiRewrite.changesSummary)) {
      const summary = aiRewrite.changesSummary.filter(
        (s): s is string => typeof s === 'string' && Boolean(s.trim()),
      );
      if (summary.length > 0) changesSummary = summary;
    }
  }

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
  return { newResumeId, changesSummary };
}

export async function getVersionsForResume(
  resumeId: string,
  userId: string,
): Promise<ResumeVersionItem[]> {
  const metadata = await loadOwnedResume(resumeId, userId);
  const records = await listRootResumes(metadata.rootId, userId);
  return records.map((item) => ({
    resumeId: item.resumeId,
    version: item.version,
    source: item.source,
    fitScore: item.fitScore,
    createdAt: item.createdAt,
  }));
}

export async function prepareResumeDownload(
  resumeId: string,
  userId: string,
  format: DownloadFormat,
): Promise<{ buffer: Buffer; contentType: string; fileName: string }> {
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
      fileBuffer = await readFile(
        path.join(getUploadDir(), metadata.storedFile),
      );
    } catch {
      fileBuffer = null;
    }
  }

  if (!fileBuffer) {
    const lines = formatResumeLines(metadata);
    fileBuffer =
      format === 'pdf' ? buildMinimalPdf(lines) : buildMinimalDocx(lines);
  }

  return { buffer: fileBuffer, contentType, fileName };
}

export async function deleteUserResumes(userId: string): Promise<void> {
  const uploadDir = getUploadDir();
  const records = await listUserMetadata(userId);
  for (const record of records) {
    await rm(path.join(uploadDir, `${record.resumeId}.json`), { force: true });
    if (record.storedFile) {
      await rm(path.join(uploadDir, record.storedFile), { force: true });
    }
  }
  const pool = getDbPool();
  if (pool) {
    await pool.query('DELETE FROM resumes WHERE user_id = ?', [userId]);
  }
}
