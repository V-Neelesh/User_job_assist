import type { InteractionToolDeclaration } from '../services/llm.service.ts';
import {
  listApplications,
  prepareApplication,
  submitApplication,
} from '../services/applications.service.ts';
import { getUserConsents, hasConsent } from '../services/consent.service.ts';
import {
  getMatchedJobs,
  searchAndSaveJobs,
  tailorResumeForJob,
} from '../services/jobs.service.ts';
import {
  getProfileByUserId,
  upsertProfileGoal,
} from '../services/profile.service.ts';
import {
  analyzeResumeById,
  getQuestionsForResume,
  getResumeById,
  listUserResumes,
  rewriteResumeById,
  saveAnswersForResume,
} from '../services/resume.service.ts';

export const AGENT_TOOLS: InteractionToolDeclaration[] = [
  {
    type: 'function',
    name: 'get_user_context',
    description:
      'Load the user career goal profile, uploaded resumes, consent permissions, matched jobs count, and application summaries.',
    parameters: {
      type: 'object',
      properties: {},
    },
  },
  {
    type: 'function',
    name: 'save_profile_goal',
    description:
      'Save or update the user career goal when they tell you their target role, location, experience level, salary, or job type.',
    parameters: {
      type: 'object',
      properties: {
        targetRole: { type: 'string', description: 'Desired job title' },
        location: { type: 'string', description: 'Preferred city or Remote' },
        experienceLevel: {
          type: 'string',
          description: 'Experience level, e.g. intern, junior, mid, senior',
        },
        salaryMin: {
          type: 'number',
          description: 'Optional minimum annual salary',
        },
        jobType: {
          type: 'string',
          description: 'Optional job type, e.g. full-time, internship, contract',
        },
      },
      required: ['targetRole', 'location', 'experienceLevel'],
    },
  },
  {
    type: 'function',
    name: 'analyze_resume',
    description:
      'Analyze a resume against the user career goal to compute fitScore (0-100), strengths, and gaps.',
    parameters: {
      type: 'object',
      properties: {
        resumeId: { type: 'string', description: 'UUID of the resume' },
      },
      required: ['resumeId'],
    },
  },
  {
    type: 'function',
    name: 'get_resume_questions',
    description:
      'Generate clarification questions for missing details or gaps in the resume.',
    parameters: {
      type: 'object',
      properties: {
        resumeId: { type: 'string', description: 'UUID of the resume' },
      },
      required: ['resumeId'],
    },
  },
  {
    type: 'function',
    name: 'save_resume_answers',
    description:
      'Save factual answers the user provided in chat for their resume clarification questions.',
    parameters: {
      type: 'object',
      properties: {
        resumeId: { type: 'string', description: 'UUID of the resume' },
        answers: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              answer: { type: 'string' },
            },
            required: ['id', 'answer'],
          },
        },
      },
      required: ['resumeId', 'answers'],
    },
  },
  {
    type: 'function',
    name: 'rewrite_resume',
    description:
      'Create a new grounded resume version using ONLY the original resume and user-provided answers (never invent facts).',
    parameters: {
      type: 'object',
      properties: {
        resumeId: { type: 'string', description: 'UUID of the base resume' },
      },
      required: ['resumeId'],
    },
  },
  {
    type: 'function',
    name: 'search_jobs',
    description:
      'Search and rank jobs matching the user profile and resume. Blocked unless job_search consent is already granted.',
    parameters: {
      type: 'object',
      properties: {
        keywords: {
          type: 'array',
          items: { type: 'string' },
          description: 'Role or skill keywords',
        },
        location: { type: 'string', description: 'Preferred city or Remote' },
        remoteOnly: { type: 'boolean' },
        limit: { type: 'number' },
      },
    },
  },
  {
    type: 'function',
    name: 'get_matched_jobs',
    description: 'Fetch saved ranked job matches with match reasons.',
    parameters: {
      type: 'object',
      properties: {
        minScore: { type: 'number' },
        limit: { type: 'number' },
      },
    },
  },
  {
    type: 'function',
    name: 'tailor_and_prepare_application',
    description:
      'Tailor cover letter and prepare an application draft (status=prepared) for a job. Blocked unless auto_apply consent is granted.',
    parameters: {
      type: 'object',
      properties: {
        jobId: { type: 'string' },
        resumeId: { type: 'string' },
      },
      required: ['jobId'],
    },
  },
  {
    type: 'function',
    name: 'submit_application',
    description:
      'Submit an application ONLY after the user has explicitly approved it.',
    parameters: {
      type: 'object',
      properties: {
        applicationId: { type: 'string' },
      },
      required: ['applicationId'],
    },
  },
];

export interface ToolExecutionOutcome {
  result: Record<string, unknown>;
  detail: string;
  updatedResumeId?: string;
}

export async function executeAgentTool(
  userId: string,
  name: string,
  args: Record<string, unknown>,
  fallbackResumeId: string | null,
): Promise<ToolExecutionOutcome> {
  const targetResumeId =
    typeof args.resumeId === 'string' && args.resumeId.trim()
      ? args.resumeId.trim()
      : fallbackResumeId;

  switch (name) {
    case 'get_user_context': {
      let profile = null;
      try {
        profile = await getProfileByUserId(userId);
      } catch {
        profile = null;
      }
      const resumes = await listUserResumes(userId);
      const latestResume =
        resumes.length > 0
          ? await getResumeById(resumes[0].resumeId, userId)
          : null;
      const consents = await getUserConsents(userId);
      const matches = await getMatchedJobs(userId, { page: 1, limit: 5 });
      const apps = await listApplications(userId, { page: 1, limit: 10 });

      return {
        result: {
          hasProfile: Boolean(profile),
          profile,
          resumeCount: resumes.length,
          latestResume,
          consents: {
            job_search: consents.job_search.granted,
            auto_apply: consents.auto_apply.granted,
            auto_apply_mode: consents.auto_apply.mode,
          },
          matchedJobsCount: matches.total,
          topMatches: matches.jobs.slice(0, 3).map((j) => ({
            jobId: j.jobId,
            title: j.title,
            company: j.company,
            matchScore: j.matchScore,
            reasons: j.reasons,
          })),
          applicationsCount: apps.total,
        },
        detail: `Loaded user context (${resumes.length} resume(s), ${matches.total} matched job(s), ${apps.total} application(s)).`,
        updatedResumeId: latestResume?.resumeId,
      };
    }

    case 'save_profile_goal': {
      const targetRole = String(args.targetRole || '').trim();
      const location = String(args.location || '').trim();
      const experienceLevel = String(args.experienceLevel || '').trim();
      if (!targetRole || !location || !experienceLevel) {
        return {
          result: {
            error: 'targetRole, location, and experienceLevel are required.',
          },
          detail: 'Missing required profile goal fields.',
        };
      }
      const { profile } = await upsertProfileGoal(userId, {
        targetRole,
        location,
        experienceLevel,
        ...(typeof args.salaryMin === 'number'
          ? { salaryMin: args.salaryMin }
          : {}),
        ...(typeof args.jobType === 'string' && args.jobType.trim()
          ? { jobType: args.jobType.trim() }
          : {}),
      });
      return {
        result: { saved: true, profile },
        detail: `Saved career goal (${profile.targetRole} in ${profile.location}).`,
      };
    }

    case 'analyze_resume': {
      if (!targetResumeId) {
        return {
          result: { error: 'NO_RESUME_UPLOADED' },
          detail: 'Cannot analyze: user has not uploaded a resume yet.',
        };
      }
      const analysis = await analyzeResumeById(targetResumeId, userId);
      return {
        result: { resumeId: targetResumeId, ...analysis },
        detail: `Analyzed resume ${targetResumeId} (fitScore: ${analysis.fitScore}/100).`,
      };
    }

    case 'get_resume_questions': {
      if (!targetResumeId) {
        return {
          result: { error: 'NO_RESUME_UPLOADED' },
          detail: 'Cannot generate questions: no resume uploaded yet.',
        };
      }
      const questions = await getQuestionsForResume(targetResumeId, userId);
      return {
        result: { resumeId: targetResumeId, questions },
        detail: `Generated ${questions.length} clarification question(s) for ${targetResumeId}.`,
      };
    }

    case 'save_resume_answers': {
      if (!targetResumeId) {
        return {
          result: { error: 'NO_RESUME_UPLOADED' },
          detail: 'Cannot save answers: no resume uploaded yet.',
        };
      }
      const rawAnswers = Array.isArray(args.answers) ? args.answers : [];
      const answers = rawAnswers
        .filter(
          (a): a is { id: string; answer: string } =>
            typeof a === 'object' &&
            a !== null &&
            typeof (a as { id?: unknown }).id === 'string' &&
            typeof (a as { answer?: unknown }).answer === 'string',
        )
        .map((a) => ({ id: a.id.trim(), answer: a.answer.trim() }))
        .filter((a) => a.id && a.answer);

      if (answers.length === 0) {
        return {
          result: { error: 'Provide at least one { id, answer } item.' },
          detail: 'No valid answers supplied.',
        };
      }

      await saveAnswersForResume(targetResumeId, userId, answers);
      return {
        result: { saved: true, count: answers.length, resumeId: targetResumeId },
        detail: `Saved ${answers.length} user answer(s) to resume ${targetResumeId}.`,
      };
    }

    case 'rewrite_resume': {
      if (!targetResumeId) {
        return {
          result: { error: 'NO_RESUME_UPLOADED' },
          detail: 'Cannot rewrite: no resume uploaded yet.',
        };
      }
      const rewritten = await rewriteResumeById(targetResumeId, userId);
      return {
        result: { baseResumeId: targetResumeId, ...rewritten },
        detail: `Created grounded rewrite ${rewritten.newResumeId}.`,
        updatedResumeId: rewritten.newResumeId,
      };
    }

    case 'search_jobs': {
      const granted = await hasConsent(userId, 'job_search');
      if (!granted) {
        return {
          result: {
            blocked: true,
            reason: 'CONSENT_REQUIRED',
            consentType: 'job_search',
            endpoint: 'POST /api/v1/consent/job-search',
          },
          detail: 'Blocked job search: job_search consent not granted yet.',
        };
      }

      const keywords = Array.isArray(args.keywords)
        ? args.keywords.filter((k): k is string => typeof k === 'string')
        : undefined;
      const limit =
        typeof args.limit === 'number'
          ? Math.max(1, Math.min(20, Math.round(args.limit)))
          : 10;

      const found = await searchAndSaveJobs(userId, {
        keywords,
        location:
          typeof args.location === 'string' ? args.location : undefined,
        remoteOnly:
          typeof args.remoteOnly === 'boolean' ? args.remoteOnly : undefined,
        limit,
      });

      return {
        result: {
          found: found.found,
          saved: found.saved,
          topJobs: found.jobs.slice(0, 5).map((j) => ({
            jobId: j.jobId,
            title: j.title,
            company: j.company,
            location: j.location,
            matchScore: j.matchScore,
            reasons: j.reasons,
          })),
        },
        detail: `Searched jobs: found ${found.found}, saved ${found.saved}.`,
      };
    }

    case 'get_matched_jobs': {
      const limit =
        typeof args.limit === 'number'
          ? Math.max(1, Math.min(20, Math.round(args.limit)))
          : 10;
      const minScore =
        typeof args.minScore === 'number' ? args.minScore : undefined;
      const matches = await getMatchedJobs(userId, {
        page: 1,
        limit,
        minScore,
      });
      return {
        result: {
          total: matches.total,
          jobs: matches.jobs.map((j) => ({
            jobId: j.jobId,
            title: j.title,
            company: j.company,
            location: j.location,
            matchScore: j.matchScore,
            reasons: j.reasons,
          })),
        },
        detail: `Loaded ${matches.jobs.length} of ${matches.total} matched job(s).`,
      };
    }

    case 'tailor_and_prepare_application': {
      const granted = await hasConsent(userId, 'auto_apply');
      if (!granted) {
        return {
          result: {
            blocked: true,
            reason: 'CONSENT_REQUIRED',
            consentType: 'auto_apply',
            endpoint: 'POST /api/v1/consent/auto-apply',
          },
          detail:
            'Blocked application preparation: auto_apply consent not granted yet.',
        };
      }
      const jobId = String(args.jobId || '').trim();
      if (!jobId) {
        return {
          result: { error: 'jobId is required' },
          detail: 'Missing jobId for application preparation.',
        };
      }
      const tailored = await tailorResumeForJob(
        userId,
        jobId,
        targetResumeId || undefined,
      );
      const prepared = await prepareApplication(userId, {
        jobId,
        resumeId: tailored.tailoredResumeId,
        coverLetter: tailored.coverLetter,
      });
      return {
        result: {
          applicationId: prepared.applicationId,
          status: prepared.status,
          jobId,
          matchedSkills: tailored.matchedSkills,
          missingSkills: tailored.missingSkills,
          approvalEndpoint: `POST /api/v1/applications/${prepared.applicationId}/approve`,
        },
        detail: `Prepared application ${prepared.applicationId} for ${jobId} (awaiting user approval).`,
      };
    }

    case 'submit_application': {
      const applicationId = String(args.applicationId || '').trim();
      if (!applicationId) {
        return {
          result: { error: 'applicationId is required' },
          detail: 'Missing applicationId for submission.',
        };
      }
      const submitted = await submitApplication(userId, applicationId);
      return {
        result: { ...submitted },
        detail: `Submitted approved application ${applicationId} via ${submitted.mode}.`,
      };
    }

    default:
      return {
        result: { error: `Unknown tool: ${name}` },
        detail: `Ignored unknown tool ${name}.`,
      };
  }
}
