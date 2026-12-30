import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { ZodType } from 'zod';

interface ValidationDetail {
  path: string;
  message: string;
  code: string;
}

interface ParsedRequestParts {
  body?: unknown;
  params?: unknown;
  query?: unknown;
}

export function validate(schema: ZodType): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    const result = schema.safeParse({
      body: req.body ?? {},
      params: req.params,
      query: req.query,
    });

    if (!result.success) {
      const details: ValidationDetail[] = result.error.issues.map((issue) => ({
        path: issue.path.map(String).join('.'),
        message: issue.message,
        code: issue.code,
      }));

      res.status(400).json({
        success: false,
        error: {
          message: 'Validation failed',
          details,
        },
      });
      return;
    }

    const parsed = result.data as ParsedRequestParts;
    for (const part of ['body', 'params', 'query'] as const) {
      if (parsed[part] !== undefined) {
        Object.defineProperty(req, part, {
          value: parsed[part],
          writable: true,
          configurable: true,
          enumerable: true,
        });
      }
    }

    next();
  };
}
