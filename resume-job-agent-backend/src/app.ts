import './config/env.ts';
import express, { type ErrorRequestHandler } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import rateLimit from 'express-rate-limit';
import routes from './routes/index.ts';

const app = express();
const allowedOrigins = process.env.CORS_ORIGIN
  ? process.env.CORS_ORIGIN.split(',').map((origin) => origin.trim())
  : '*';

const errorHandler: ErrorRequestHandler = (error, _req, res, next) => {
  if (res.headersSent) {
    next(error);
    return;
  }

  const known: Error & { status?: number; code?: string } =
    error instanceof Error ? error : new Error('Unknown error');
  const status = known.status || 500;
  res.status(status).json({
    success: false,
    error: {
      message: status === 500 ? 'Internal server error' : known.message,
      details: status === 500 ? [] : [{ code: known.code || 'REQUEST_ERROR' }],
    },
  });
};

app.use(helmet());
app.use(cors({ origin: allowedOrigins }));
app.use(morgan('dev'));
app.use(express.json());
app.use(rateLimit({ windowMs: 15 * 60 * 1000, limit: 100 }));
app.use('/api/v1', routes);
app.use((_req, res) =>
  res.status(404).json({
    success: false,
    error: { message: 'Route not found', details: [] },
  }),
);
app.use(errorHandler);

export default app;
