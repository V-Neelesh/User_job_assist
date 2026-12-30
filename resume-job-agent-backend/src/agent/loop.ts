import {
  createInteraction,
  extractFunctionCalls,
  extractInteractionText,
  type InteractionFunctionResultInput,
  type InteractionResponse,
  isLlmConfigured,
} from '../services/llm.service.ts';
import {
  analyzeResumeById,
  getQuestionsForResume,
  getResumeById,
  listUserResumes,
  rewriteResumeById,
} from '../services/resume.service.ts';
import { AGENT_TOOLS, executeAgentTool } from './tools.ts';

export type AgentNextAction =
  | 'upload_resume'
  | 'answer_questions'
  | 'review_rewrite'
  | 'grant_consent'
  | 'approve_application'
  | 'ready_for_job_search'
  | 'ask_user';

export interface AgentStep {
  name: string;
  status: 'completed' | 'skipped' | 'failed';
  detail: string;
  input?: Record<string, unknown>;
  output?: Record<string, unknown>;
  timestamp: string;
}

export interface AgentLoopInput {
  userId: string;
  message: string;
  resumeId: string | null;
  previousInteractionId?: string;
}

export interface AgentLoopResult {
  reply: string;
  nextAction: AgentNextAction;
  resumeId: string | null;
  interactionId?: string;
  steps: AgentStep[];
}

const MAX_LOOP_ITERATIONS = 6;

const AGENT_SYSTEM_INSTRUCTION = `You are the AI Resume & Job Assistant orchestrator.
You help users analyze resumes against their career goal, ask clarification questions, rewrite resumes truthfully, search matched jobs, and prepare job applications.

STRICT SAFETY & WORKFLOW RULES:
1. Always inspect current user context with get_user_context if you don't already know their goal, resumes, or consents.
2. Never invent skills, companies, job titles, degrees, or metrics when rewriting a resume or cover letter. Only use facts from the original resume and confirmed user answers.
3. Never ask for LinkedIn, Naukri, or third-party job-site passwords.
4. Job search requires explicit job_search consent. If search_jobs returns CONSENT_REQUIRED, ask the user for permission to search jobs (POST /api/v1/consent/job-search).
5. Application preparation requires auto_apply consent, and submission requires user approval (POST /api/v1/applications/:id/approve). Never try to bypass consent or approval guards.
6. Be concise, practical, and explicit about the next step for the user.`;

function buildStep(
  name: string,
  status: AgentStep['status'],
  detail: string,
  input?: Record<string, unknown>,
  output?: Record<string, unknown>,
): AgentStep {
  return {
    name,
    status,
    detail,
    ...(input !== undefined ? { input } : {}),
    ...(output !== undefined ? { output } : {}),
    timestamp: new Date().toISOString(),
  };
}

function inferNextAction(
  steps: AgentStep[],
  reply: string,
): AgentNextAction {
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    const step = steps[i];
    const out = step.output;
    if (out?.reason === 'CONSENT_REQUIRED') return 'grant_consent';
    if (out?.reason === 'APPROVAL_REQUIRED') return 'approve_application';
    if (step.name === 'tailor_and_prepare_application' && out?.applicationId) {
      return 'approve_application';
    }
    if (step.name === 'rewrite_resume' && out?.newResumeId) {
      return 'review_rewrite';
    }
    if (step.name === 'get_resume_questions') {
      const qs = Array.isArray(out?.questions) ? out.questions : [];
      return qs.length > 0 ? 'answer_questions' : 'ready_for_job_search';
    }
    if (step.name === 'analyze_resume') {
      const gaps = Array.isArray(out?.gaps) ? out.gaps : [];
      return gaps.length > 0 ? 'answer_questions' : 'ready_for_job_search';
    }
    if (out?.error === 'NO_RESUME_UPLOADED') {
      return 'upload_resume';
    }
    if (
      step.name === 'get_user_context' &&
      typeof out?.resumeCount === 'number' &&
      out.resumeCount === 0
    ) {
      return 'upload_resume';
    }
  }

  if (/upload.*resume/i.test(reply)) return 'upload_resume';
  if (/consent|permission/i.test(reply)) return 'grant_consent';
  if (/approve|approval/i.test(reply)) return 'approve_application';
  return 'ask_user';
}

async function runDeterministicFallback(
  input: AgentLoopInput,
  priorSteps: AgentStep[],
): Promise<AgentLoopResult> {
  const steps = [...priorSteps];
  let activeResumeId = input.resumeId;

  if (!activeResumeId) {
    const resumes = await listUserResumes(input.userId);
    if (resumes.length > 0) {
      activeResumeId = resumes[0].resumeId;
      steps.push(
        buildStep(
          'get_user_context',
          'completed',
          `Selected latest resume ${activeResumeId} (v${resumes[0].version}).`,
        ),
      );
    } else {
      steps.push(
        buildStep(
          'get_user_context',
          'skipped',
          'No uploaded resume found for this user.',
        ),
      );
    }
  }

  const lower = input.message.toLowerCase();
  if (/\b(job|jobs|search|apply|application|submit|password)\b/i.test(lower)) {
    const outcome = await executeAgentTool(
      input.userId,
      'search_jobs',
      { limit: 5 },
      activeResumeId,
    );
    steps.push(buildStep('search_jobs', 'completed', outcome.detail, {}, outcome.result));
    if (outcome.result.blocked) {
      return {
        reply:
          'Job search requires `job_search` consent (POST /api/v1/consent/job-search), and preparing applications requires `auto_apply` consent plus explicit approval before submission. I never store third-party job-site passwords.',
        nextAction: 'grant_consent',
        resumeId: activeResumeId,
        steps,
      };
    }
    return {
      reply: `Found ${outcome.result.found} matching job(s) and saved ${outcome.result.saved}. View ranked matches via GET /api/v1/jobs/matches.`,
      nextAction: 'ask_user',
      resumeId: activeResumeId,
      steps,
    };
  }

  if (!activeResumeId) {
    return {
      reply:
        'You have not uploaded a resume yet. Upload a PDF or DOCX resume to POST /api/v1/resume/upload, then ask me to analyze it, generate questions, or rewrite it.',
      nextAction: 'upload_resume',
      resumeId: null,
      steps,
    };
  }

  if (/\b(rewrite|revise|tailor|improve|update)\b/i.test(lower)) {
    const rewritten = await rewriteResumeById(activeResumeId, input.userId);
    steps.push(
      buildStep(
        'rewrite_resume',
        'completed',
        `Generated grounded rewrite ${rewritten.newResumeId}.`,
        { resumeId: activeResumeId },
        { ...rewritten },
      ),
    );
    return {
      reply: `Created grounded resume version ${rewritten.newResumeId}. Changes: ${rewritten.changesSummary.join(' ')}`,
      nextAction: 'review_rewrite',
      resumeId: rewritten.newResumeId,
      steps,
    };
  }

  if (/\b(question|questions|missing|clarify|gap|gaps)\b/i.test(lower)) {
    const questions = await getQuestionsForResume(activeResumeId, input.userId);
    steps.push(
      buildStep(
        'get_resume_questions',
        'completed',
        `Generated ${questions.length} question(s).`,
        { resumeId: activeResumeId },
        { questions },
      ),
    );
    const reply =
      questions.length > 0
        ? `Here are the clarification questions for resume ${activeResumeId}:\n${questions.map((q, i) => `${i + 1}. [${q.id}] ${q.question}`).join('\n')}`
        : `Resume ${activeResumeId} already covers all core sections.`;
    return {
      reply,
      nextAction:
        questions.length > 0 ? 'answer_questions' : 'ready_for_job_search',
      resumeId: activeResumeId,
      steps,
    };
  }

  if (/\b(analyze|analysis|score|fit|review|check)\b/i.test(lower)) {
    const analysis = await analyzeResumeById(activeResumeId, input.userId);
    steps.push(
      buildStep(
        'analyze_resume',
        'completed',
        `Scored resume ${activeResumeId} at ${analysis.fitScore}/100.`,
        { resumeId: activeResumeId },
        { ...analysis },
      ),
    );
    return {
      reply: `Resume ${activeResumeId} scored ${analysis.fitScore}/100. Strengths: ${analysis.strengths.join(' ') || 'None.'} Gaps: ${analysis.gaps.join(' ') || 'None.'}`,
      nextAction:
        analysis.gaps.length > 0 ? 'answer_questions' : 'ready_for_job_search',
      resumeId: activeResumeId,
      steps,
    };
  }

  const resume = await getResumeById(activeResumeId, input.userId);
  steps.push(
    buildStep(
      'get_user_context',
      'completed',
      `Summarized active resume ${resume.resumeId}.`,
    ),
  );
  return {
    reply: `Active resume ${resume.resumeId} (v${resume.version}, source: ${resume.source}) lists ${resume.parsed.skills.length} skill(s) and ${resume.parsed.experience.length} experience entry/entries. Ask me to analyze, list questions, rewrite, or search jobs.`,
    nextAction: 'ask_user',
    resumeId: activeResumeId,
    steps,
  };
}

export async function runAgentLoop(
  input: AgentLoopInput,
): Promise<AgentLoopResult> {
  const steps: AgentStep[] = [];
  let activeResumeId = input.resumeId;

  if (!isLlmConfigured()) {
    steps.push(
      buildStep(
        'llm_check',
        'skipped',
        'Gemini API key not configured; using deterministic fallback loop.',
      ),
    );
    return runDeterministicFallback(input, steps);
  }

  try {
    // THINK: Ask Gemini what tool to call or how to answer.
    let interaction: InteractionResponse;
    try {
      interaction = await createInteraction({
        systemInstruction: AGENT_SYSTEM_INSTRUCTION,
        input: input.message,
        tools: AGENT_TOOLS,
        previousInteractionId: input.previousInteractionId,
      });
    } catch (err) {
      if (input.previousInteractionId) {
        interaction = await createInteraction({
          systemInstruction: AGENT_SYSTEM_INSTRUCTION,
          input: input.message,
          tools: AGENT_TOOLS,
        });
      } else {
        throw err;
      }
    }

    steps.push(
      buildStep(
        'think',
        'completed',
        `Gemini interaction ${interaction.id} (${interaction.model}) status=${interaction.status}.`,
      ),
    );

    let iteration = 0;
    while (
      interaction.status === 'requires_action' &&
      iteration < MAX_LOOP_ITERATIONS
    ) {
      iteration += 1;
      const calls = extractFunctionCalls(interaction);
      if (calls.length === 0) break;

      const results: InteractionFunctionResultInput[] = [];
      for (const call of calls) {
        let toolOutput: Record<string, unknown>;
        try {
          // ACT: Execute tool with server-side consent/approval guards.
          const outcome = await executeAgentTool(
            input.userId,
            call.name,
            call.arguments || {},
            activeResumeId,
          );
          if (outcome.updatedResumeId) {
            activeResumeId = outcome.updatedResumeId;
          }
          toolOutput = outcome.result;
          steps.push(
            buildStep(
              call.name,
              'completed',
              outcome.detail,
              call.arguments || {},
              outcome.result,
            ),
          );
        } catch (err) {
          const known = err as Error & { status?: number; code?: string };
          toolOutput = {
            blocked: known.status === 403 || known.status === 429,
            reason: known.code || 'TOOL_ERROR',
            message: known.message,
          };
          steps.push(
            buildStep(
              call.name,
              'failed',
              known.message,
              call.arguments || {},
              toolOutput,
            ),
          );
        }

        results.push({
          type: 'function_result',
          call_id: call.id,
          name: call.name,
          result: JSON.stringify(toolOutput),
        });
      }

      // OBSERVE: Return tool results back to Gemini for the next THINK step.
      interaction = await createInteraction({
        previousInteractionId: interaction.id,
        input: results,
        tools: AGENT_TOOLS,
      });

      steps.push(
        buildStep(
          'observe_and_think',
          'completed',
          `Iteration ${iteration}: interaction ${interaction.id} status=${interaction.status}.`,
        ),
      );
    }

    const reply =
      extractInteractionText(interaction) ||
      'Completed your request. Check the run steps for details.';

    return {
      reply,
      nextAction: inferNextAction(steps, reply),
      resumeId: activeResumeId,
      interactionId: interaction.id,
      steps,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'LLM loop failed';
    steps.push(
      buildStep(
        'llm_fallback',
        'failed',
        `Gemini call failed (${message}); falling back to deterministic workflow.`,
      ),
    );
    return runDeterministicFallback({ ...input, resumeId: activeResumeId }, steps);
  }
}
