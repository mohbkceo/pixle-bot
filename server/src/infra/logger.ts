import pino from 'pino';
import type { Logger } from '../core';

export const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-telegram-bot-api-secret-token"]',
  'res.headers["set-cookie"]',
  '*.apiKey',
  '*.password',
  '*.passwordHash',
  '*.token',
  '*.secret',
  'apiKey',
  'password',
  'token',
];

export function createLogger(level: string, name: string): pino.Logger {
  return pino({
    name,
    level,
    redact: { paths: REDACT_PATHS, censor: '[redacted]' },
    // Strip bot tokens that may appear inside URLs in error messages.
    hooks: {
      logMethod(args, method) {
        const scrub = (v: unknown) => (typeof v === 'string' ? v.replace(/bot\d+:[A-Za-z0-9_-]+/g, 'bot[redacted]').replace(/sk-[A-Za-z0-9_-]{8,}/g, 'sk-[redacted]') : v);
        method.apply(this, args.map(scrub) as Parameters<typeof method>);
      },
    },
  });
}

/** Adapts pino to the core Logger port. */
export function coreLogger(p: pino.Logger): Logger {
  return {
    debug: (o, m) => p.debug(o, m),
    info: (o, m) => p.info(o, m),
    warn: (o, m) => p.warn(o, m),
    error: (o, m) => p.error(o, m),
  };
}
