import { timingSafeEqual } from 'node:crypto';
import express, { Router } from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { pinoHttp } from 'pino-http';
import { z } from 'zod';
import { AppError, usageQuerySchema } from '../shared';
import type { TgUpdate } from '../core';
import { mongoPing } from '../database';
import { checkReadiness, type Runtime } from '../infra';
import { authenticate, authRouter, csrfGuard, readOnlyUnlessAdmin } from './auth';
import { errorMiddleware, h, ok, parse } from './http';
import { aiRouter } from './routes/ai';
import { botRouter, limitsRouter, usersRouter } from './routes/bot';
import { registrationRouter } from './routes/registrations';
import { settingsRouter } from './routes/settings';
import { conceptsRouter } from './routes/concepts';
import { generationsRouter } from './routes/generations';
import { usageFilterOptions, usageSummary } from './services/usage';

const updateSchema = z.object({ update_id: z.number().int().nonnegative() }).passthrough();

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function createApp(rt: Runtime): express.Express {
  const app = express();
  app.disable('x-powered-by');
  if (rt.config.TRUST_PROXY) app.set('trust proxy', 1);
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          imgSrc: ["'self'", 'data:', 'blob:'],
          styleSrc: ["'self'", "'unsafe-inline'", 'https://api.fontshare.com'],
          fontSrc: ["'self'", 'https://cdn.fontshare.com', 'data:'],
          connectSrc: ["'self'"],
          frameAncestors: ["'none'"],
        },
      },
    }),
  );
  app.use(pinoHttp({ logger: rt.log, autoLogging: { ignore: (req) => req.url === '/api/v1/health' || req.url === '/api/v1/ready' }, customProps: () => ({}), serializers: { req: (req) => ({ method: req.method, url: req.url }), res: (res) => ({ statusCode: res.statusCode }) } }));
  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser());

  const api = Router();

  // ------------------------------------------------------------ public
  api.get(
    '/health',
    h(async (_req, res) => {
      const [mongo, redis, storage, telegramConfigured] = await Promise.all([
        mongoPing(), rt.redis.ping().then(() => true).catch(() => false), rt.storage.ping().catch(() => false),
        rt.integrations.read('telegram').then((entry) => !!entry.value).catch(() => false),
      ]);
      const healthy = mongo && redis && storage;
      res.status(healthy ? 200 : 503).json({ ok: healthy, data: { mongo, redis, storage, telegramConfigured, time: new Date().toISOString() } });
    }),
  );

  api.get('/ready', h(async (_req, res) => {
    const status = await checkReadiness(rt.redis);
    res.status(status.ok ? 200 : 503).set('Cache-Control', 'no-store').json(status);
  }));

  api.post(
    '/telegram/webhook',
    h(async (req, res) => {
      const telegram = await rt.integrations.telegram();
      if (!telegram?.secret) throw new AppError('SERVICE_UNAVAILABLE', 'Telegram bot is not configured');
      const header = req.get('x-telegram-bot-api-secret-token') ?? '';
      if (!safeEqual(header, telegram.secret)) throw new AppError('FORBIDDEN', 'Invalid webhook secret');
      const update = parse(updateSchema, req.body) as unknown as TgUpdate;
      // Throws only on infrastructure failure -> non-2xx -> Telegram retries the update later.
      await rt.bot(telegram.client, telegram.namespace).handleUpdate(update);
      res.json({ ok: true });
    }),
  );

  // ------------------------------------------------------------ admin (cookie session + CSRF header + roles)
  api.use(csrfGuard());
  api.use('/auth', authRouter(rt));
  const admin = Router();
  admin.use(authenticate(), readOnlyUnlessAdmin());
  admin.get('/usage', h(async (req, res) => ok(res, await usageSummary(parse(usageQuerySchema, req.query)))));
  admin.get('/usage/filters', h(async (_req, res) => ok(res, await usageFilterOptions())));
  admin.use('/ai', aiRouter(rt));
  admin.use('/concepts', conceptsRouter(rt));
  admin.use('/generations', generationsRouter(rt));
  admin.use('/bot', botRouter(rt));
  admin.use('/users', usersRouter(rt));
  admin.use('/settings', settingsRouter(rt));
  admin.use('/registrations', registrationRouter(rt));
  admin.use('/limits', limitsRouter(rt));
  api.use(admin);
  api.use((_req, _res, next) => next(new AppError('NOT_FOUND', 'Route not found')));

  app.use('/api/v1', api);

  // API only: the admin web app (client workspace) is served by its own static host / reverse proxy.
  app.use(errorMiddleware(rt.log));
  return app;
}
