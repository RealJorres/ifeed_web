import type { ErrorRequestHandler, RequestHandler } from 'express';
import { z } from 'zod';
import mongoose from 'mongoose';
import { HttpError } from '../lib/http.ts';

export const apiNotFound: RequestHandler = (_req, res) => {
  res.status(404).json({ error: 'Not found' });
};

export const errorHandler: ErrorRequestHandler = (err: unknown, req, res, _next) => {
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: err.message, ...(err.code ? { code: err.code } : {}) });
    return;
  }
  if (err instanceof z.ZodError) {
    res.status(400).json({
      error: 'Invalid request',
      details: err.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
    });
    return;
  }
  if (err instanceof mongoose.Error.CastError) {
    res.status(400).json({ error: 'Invalid request' });
    return;
  }
  // body-parser errors (malformed JSON, payload too large) carry a safe status.
  if (isClientError(err)) {
    res.status(err.status).json({ error: err.status === 413 ? 'Request too large' : 'Malformed request body' });
    return;
  }
  req.log.error({ err }, 'unhandled error');
  if (!res.headersSent) res.status(500).json({ error: 'Something went wrong. Please try again.' });
};

function isClientError(err: unknown): err is { status: number } {
  return (
    typeof err === 'object' &&
    err !== null &&
    'status' in err &&
    typeof err.status === 'number' &&
    err.status >= 400 &&
    err.status < 500 &&
    'expose' in err &&
    err.expose === true
  );
}
