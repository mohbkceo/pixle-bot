import { Redis, type RedisOptions } from 'ioredis';
import type pino from 'pino';
import { loadConfig, type AppConfig } from '../config';
import { AiRuntime, ConceptService, Orchestrator, TelegramBot, systemClock } from '../core';
import { createProviderFactory } from '../ai';
import { connectMongo, disconnectMongo, MongoStore, SecretBox } from '../database';
import { coreLogger, createLogger } from './logger';
import { BullJobQueue } from './queue';
import { RedisRateLimiter } from './rate-limiter';
import { IntegrationSettings } from './integration-settings';
import { TelegramHttpClient } from './telegram-client';

export interface Runtime {
  config: AppConfig;
  log: pino.Logger;
  redis: Redis;
  /** BullMQ needs its own connection settings (maxRetriesPerRequest: null). */
  bullConnection: RedisOptions & { url: string };
  queue: BullJobQueue;
  storage: ReturnType<IntegrationSettings['storage']>;
  integrations: IntegrationSettings;
  store: MongoStore;
  secrets: SecretBox;

  ai: AiRuntime;
  orchestrator: Orchestrator;
  bot(client: TelegramHttpClient, namespace?: string): TelegramBot;
  concepts: ConceptService;
  rateLimiter: RedisRateLimiter;
  close(): Promise<void>;
}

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

  const secrets = new SecretBox(config.CREDENTIALS_ENCRYPTION_KEY);
  const store = new MongoStore(secrets);
  const integrations = new IntegrationSettings(config, secrets);
  const storage = integrations.storage();

  const logger = coreLogger(log);
  const ai = new AiRuntime(store, createProviderFactory(), systemClock);
  const rateLimiter = new RedisRateLimiter(redis);
  const deps = { store, storage, queue, ai, logger, clock: systemClock };
  const orchestrator = new Orchestrator({ ...deps, telegram: (namespace) => integrations.sessionTelegram(namespace) });
  const bot = (client: TelegramHttpClient, namespace?: string) => new TelegramBot({ ...deps, telegram: client, rateLimiter, namespace });
  const concepts = new ConceptService(store, systemClock);

  return {
    config, log, redis, bullConnection, queue, storage, store, secrets, integrations, ai, orchestrator, bot, concepts, rateLimiter,
    async close() {
      await queue.close().catch(() => undefined);
      await redis.quit().catch(() => undefined);
      await disconnectMongo().catch(() => undefined);
    },
  };
}
