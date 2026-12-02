import { Redis, type RedisOptions } from 'ioredis';
import type pino from 'pino';
import { loadConfig, type AppConfig } from '../config';
import { AiRuntime, ConceptService, Orchestrator, TelegramBot, systemClock, type TelegramApi } from '../core';
import { createProviderFactory } from '../ai';
import { connectMongo, disconnectMongo, MongoStore, SecretBox } from '../database';
import { coreLogger, createLogger } from './logger';
import { BullJobQueue } from './queue';
import { RedisRateLimiter } from './rate-limiter';
import { CloudinaryStorage } from './storage';
import { TelegramHttpClient } from './telegram-client';

export interface Runtime {
  config: AppConfig;
  log: pino.Logger;
  redis: Redis;
  /** BullMQ needs its own connection settings (maxRetriesPerRequest: null). */
  bullConnection: RedisOptions & { url: string };
  queue: BullJobQueue;
  storage: CloudinaryStorage;
  store: MongoStore;
  telegram: TelegramHttpClient | null;
  ai: AiRuntime;
  orchestrator: Orchestrator;
  bot: TelegramBot | null;
  concepts: ConceptService;
  rateLimiter: RedisRateLimiter;
  close(): Promise<void>;
}

/** A Telegram stand-in used when no bot token is configured: every call fails clearly. */
const disabledTelegram: TelegramApi = new Proxy({} as TelegramApi, {
  get: () => async () => {
    throw new Error('Telegram is not configured (TELEGRAM_BOT_TOKEN is missing)');
  },
});

export async function createRuntime(name: string): Promise<Runtime> {
  const config = loadConfig();
  const log = createLogger(config.LOG_LEVEL, name);

  await connectMongo(config.MONGODB_URI);
  log.info('mongodb connected');

  // The same URL works in dual-stack and legacy IPv6-only Railway environments.
  const redis = new Redis(config.REDIS_URL, { family: 0, commandTimeout: 3000, enableOfflineQueue: false });
  redis.on('error', (e) => log.error({ err: e.message }, 'redis error'));
  const bullConnection = { url: config.REDIS_URL, family: 0, maxRetriesPerRequest: null };
  const queue = new BullJobQueue(bullConnection);
  for (const instance of [queue.analysis, queue.generation, queue.delivery, queue.maintenance]) {
    instance.on('error', (e: Error) => log.error({ queue: instance.name, err: e.message }, 'queue connection error'));
  }

  const storage = new CloudinaryStorage({
    cloudName: config.CLOUDINARY_CLOUD_NAME,
    apiKey: config.CLOUDINARY_API_KEY,
    apiSecret: config.CLOUDINARY_API_SECRET,
    maxImageBytes: config.CLOUDINARY_MAX_IMAGE_BYTES,
  });
  // Reported, not awaited: startup must not hang on the network. Uploads fail clearly (and retry) while it is down.
  void storage.ping().then((ok) => {
    if (!ok) log.warn('Cloudinary is not reachable or the credentials are invalid: media uploads will fail until it is');
  });

  const store = new MongoStore(new SecretBox(config.CREDENTIALS_ENCRYPTION_KEY));
  const telegram = config.TELEGRAM_BOT_TOKEN ? new TelegramHttpClient(config.TELEGRAM_BOT_TOKEN, config.TELEGRAM_API_BASE) : null;
  if (!telegram) log.warn('TELEGRAM_BOT_TOKEN is not set: the Telegram bot is disabled');

  const logger = coreLogger(log);
  const ai = new AiRuntime(store, createProviderFactory(), systemClock);
  const rateLimiter = new RedisRateLimiter(redis);
  const deps = { store, storage, queue, telegram: telegram ?? disabledTelegram, ai, logger, clock: systemClock };
  const orchestrator = new Orchestrator(deps);
  const bot = telegram ? new TelegramBot({ ...deps, telegram, rateLimiter }) : null;
  const concepts = new ConceptService(store, systemClock);

  return {
    config, log, redis, bullConnection, queue, storage, store, telegram, ai, orchestrator, bot, concepts, rateLimiter,
    async close() {
      await queue.close().catch(() => undefined);
      await redis.quit().catch(() => undefined);
      await disconnectMongo().catch(() => undefined);
    },
  };
}
