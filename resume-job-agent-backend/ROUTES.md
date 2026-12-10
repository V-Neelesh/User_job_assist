# API Routes

Base path: `/api/v1`. All responses use the standard success/error envelopes, except the download endpoint, which will return a file stream when implemented.

| Method | Path | Auth | Middleware | Controller file | Owner |
|---|---|---|---|---|---|
| GET | `/health` | No | — | — | |
| POST | `/auth/register` | No | validate body | [auth.controller.ts](./src/controllers/auth.controller.ts) | |
| POST | `/auth/login` | No | validate body | [auth.controller.ts](./src/controllers/auth.controller.ts) | |
| POST | `/profile/goal` | Yes | auth, validate body | [profile.controller.ts](./src/controllers/profile.controller.ts) | |
| GET | `/profile` | Yes | auth | [profile.controller.ts](./src/controllers/profile.controller.ts) | |
| POST | `/resume/upload` | Yes | auth, upload (PDF/DOCX, max 5 MB) | [resume.controller.ts](./src/controllers/resume.controller.ts) | |
| GET | `/resume/:id` | Yes | auth, validate params (UUID) | [resume.controller.ts](./src/controllers/resume.controller.ts) | |
| POST | `/resume/:id/analyze` | Yes | auth, validate params (UUID) | [resume.controller.ts](./src/controllers/resume.controller.ts) | |
| GET | `/resume/:id/questions` | Yes | auth, validate params (UUID) | [resume.controller.ts](./src/controllers/resume.controller.ts) | |
| POST | `/resume/:id/answers` | Yes | auth, validate params and body | [resume.controller.ts](./src/controllers/resume.controller.ts) | |
| POST | `/resume/:id/rewrite` | Yes | auth, validate params (UUID) | [resume.controller.ts](./src/controllers/resume.controller.ts) | |
| GET | `/resume/:id/versions` | Yes | auth, validate params (UUID) | [resume.controller.ts](./src/controllers/resume.controller.ts) | |
| GET | `/resume/:id/download` | Yes | auth, validate params and query | [resume.controller.ts](./src/controllers/resume.controller.ts) | |
| POST | `/consent/job-search` | Yes | auth, validate body | [consent.controller.ts](./src/controllers/consent.controller.ts) | |
| POST | `/consent/auto-apply` | Yes | auth, validate body | [consent.controller.ts](./src/controllers/consent.controller.ts) | |
| POST | `/jobs/search` | Yes | auth, require job_search consent (TODO), validate body | [jobs.controller.ts](./src/controllers/jobs.controller.ts) | |
| GET | `/jobs/matches` | Yes | auth, validate query | [jobs.controller.ts](./src/controllers/jobs.controller.ts) | |
| GET | `/jobs/:jobId` | Yes | auth, validate params | [jobs.controller.ts](./src/controllers/jobs.controller.ts) | |
| POST | `/jobs/:jobId/tailor` | Yes | auth, validate params and body | [jobs.controller.ts](./src/controllers/jobs.controller.ts) | |
| POST | `/applications/prepare` | Yes | auth, require auto_apply consent (TODO), validate body | [applications.controller.ts](./src/controllers/applications.controller.ts) | |
| POST | `/applications/:id/approve` | Yes | auth, validate params and body | [applications.controller.ts](./src/controllers/applications.controller.ts) | |
| POST | `/applications/:id/submit` | Yes | auth, require approved status (TODO), validate params | [applications.controller.ts](./src/controllers/applications.controller.ts) | |
| GET | `/applications` | Yes | auth, validate query | [applications.controller.ts](./src/controllers/applications.controller.ts) | |
| PATCH | `/applications/:id/status` | Yes | auth, validate params and body | [applications.controller.ts](./src/controllers/applications.controller.ts) | |
| POST | `/agent/chat` | Yes | auth, validate body | [agent.controller.ts](./src/controllers/agent.controller.ts) | |
| GET | `/agent/runs/:runId` | Yes | auth, validate params (UUID) | [agent.controller.ts](./src/controllers/agent.controller.ts) | |

Security and implementation notes:
- Never store LinkedIn, Naukri, or other third-party job-site passwords. Applying is through an apply link or Gmail OAuth only.
- Job search requires `job_search` consent; preparing applications requires `auto_apply` consent.
- Application submission must occur only after approval.
- Resume rewrites may use only the original resume and the user's answers; never invent facts.
