import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { ZodType } from 'zod';
import { fail } from '../utils/response.ts';

type RequestPart = 'body' | 'params' | 'query';

type ValidationSchemas = Partial<Record<RequestPart, ZodType>>;

interface ValidationDetail {
  path: string;
  message: string;
  code: string;
}

export function validate(schemas: ValidationSchemas): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    const details: ValidationDetail[] = [];

    for (const part of ['body', 'params', 'query'] as const) {
      const schema = schemas[part];
      if (!schema) continue;

      const result = schema.safeParse(req[part]);
      if (!result.success) {
        details.push(
          ...result.error.issues.map((issue) => ({
            path: [part, ...issue.path].map(String).join('.'),
            message: issue.message,
            code: issue.code,
          })),
        );
        continue;
      }

      Object.defineProperty(req, part, {
        value: result.data,
        writable: true,
        configurable: true,
        enumerable: true,
      });
    }

    if (details.length > 0) {
      fail(res, 'Validation failed', 400, details);
      return;
    }

    next();
  };
}
