import type { ErrorRequestHandler } from 'express';
import { fail } from '../utils/response.ts';

interface HttpError extends Error {
  status?: number;
  code?: string;
}

const errorHandler: ErrorRequestHandler = (error, _req, res, next) => {
  if (res.headersSent) {
    next(error);
    return;
  }

  const knownError = (
    error instanceof Error ? error : new Error('Unknown error')
  ) as HttpError;

  const status =
    knownError.status || (knownError.code === 'LIMIT_FILE_SIZE' ? 413 : 500);
  const details =
    status === 500 ? [] : [{ code: knownError.code || 'REQUEST_ERROR' }];

  fail(
    res,
    status === 500 ? 'Internal server error' : knownError.message,
    status,
    details,
  );
};

export default errorHandler;
