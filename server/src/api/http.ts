import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { ZodSchema, ZodTypeDef } from 'zod';
import { AppError, isAppError, pageMeta, type ApiFailure, type ApiSuccess } from '../shared';
import type pino from 'pino';

/** Wraps async route handlers so rejected promises reach the error middleware. */
export const h =
  (fn: (req: Request, res: Response) => Promise<unknown>): RequestHandler =>
  (req, res, next) => {
    fn(req, res).catch(next);
  };

export function ok<T>(res: Response, data: T, status = 200): void {
  const body: ApiSuccess<T> = { ok: true, data };
  res.status(status).json(body);
}

export function okPage<T>(res: Response, data: T[], page: number, pageSize: number, total: number): void {
  const body: ApiSuccess<T[]> = { ok: true, data, meta: pageMeta(page, pageSize, total) };
  res.json(body);
}

export function parse<T>(schema: ZodSchema<T, ZodTypeDef, unknown>, value: unknown): T {
  const r = schema.safeParse(value);
  if (!r.success) {
    throw new AppError('VALIDATION_ERROR', 'Request validation failed', {
      details: r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
  }
  return r.data;
}

export function param(req: Request, name: string): string {
  const v = req.params[name];
  if (!v || !/^[a-f0-9]{24}$/i.test(v)) throw new AppError('NOT_FOUND', 'Not found');
  return v;
}

export function errorMiddleware(log: pino.Logger) {
  return (err: unknown, req: Request, res: Response, _next: NextFunction): void => {
    let e: AppError;
    if (isAppError(err)) e = err;
    else if ((err as { type?: string })?.type === 'entity.too.large') e = new AppError('PAYLOAD_TOO_LARGE', 'Request body is too large');
    else if ((err as { type?: string })?.type === 'entity.parse.failed') e = new AppError('BAD_REQUEST', 'Malformed JSON body');
    else if ((err as { code?: string })?.code === 'LIMIT_FILE_SIZE') e = new AppError('PAYLOAD_TOO_LARGE', 'Uploaded file is too large');
    else {
      log.error({ err: err instanceof Error ? { message: err.message, stack: err.stack } : err, path: req.path }, 'unhandled error');
      e = new AppError('INTERNAL_ERROR', 'Internal server error');
    }
    if (e.status >= 500 && isAppError(err)) log.warn({ code: e.code, msg: e.message, path: req.path }, 'request failed');
    const body: ApiFailure = { ok: false, error: { code: e.code, message: e.message, ...(e.details ? { details: e.details } : {}) } };
    res.status(e.status).json(body);
  };
}
