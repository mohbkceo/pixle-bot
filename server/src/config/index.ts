import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config as loadDotenv } from 'dotenv';
import { z } from 'zod';

const bool = (def: boolean) =>
  z
    .enum(['true', 'false', '1', '0', 'yes', 'no'])
    .optional()
    .transform((v) => (v === undefined ? def : ['true', '1', 'yes'].includes(v)));

const port = z.coerce.number().int().min(1).max(65535);

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
    PORT: port.default(4000),
    WORKER_HEALTH_PORT: port.default(4001),
    PUBLIC_BASE_URL: z.string().url().optional(),
    MONGODB_URI: z.string().min(1).default('mongodb://localhost:27017/nessrin?replicaSet=rs0&directConnection=true'),
    REDIS_URL: z.string().min(1).default('redis://localhost:6379'),
    CREDENTIALS_ENCRYPTION_KEY: z
      .string()
      .refine((v) => Buffer.from(v, 'base64').length === 32, 'CREDENTIALS_ENCRYPTION_KEY must be 32 bytes, base64 encoded (openssl rand -base64 32)'),
    COOKIE_SECURE: bool(true),
    SESSION_TTL_HOURS: z.coerce.number().int().min(1).max(720).default(12),
    TELEGRAM_BOT_TOKEN: z.string().optional().transform((v) => v || undefined),
    TELEGRAM_WEBHOOK_SECRET: z.string().optional().transform((v) => v || undefined),
    TELEGRAM_API_BASE: z.string().url().default('https://api.telegram.org'),
    // Cloudinary media storage (server-side only; the API secret never reaches the browser).
    CLOUDINARY_CLOUD_NAME: z.string({ required_error: 'Required (Cloudinary dashboard > Product environment)' }).trim().min(1, 'Required (Cloudinary dashboard > Product environment)'),
    CLOUDINARY_API_KEY: z.string({ required_error: 'Required (Cloudinary dashboard > API Keys)' }).trim().min(1, 'Required (Cloudinary dashboard > API Keys)'),
    CLOUDINARY_API_SECRET: z.string({ required_error: 'Required (Cloudinary dashboard > API Keys)' }).trim().min(1, 'Required (Cloudinary dashboard > API Keys)'),
    // Largest image Cloudinary accepts on this plan (Free: 10 MB). Larger generated images are re-encoded to fit before upload.
    CLOUDINARY_MAX_IMAGE_BYTES: z.coerce.number().int().min(1024 * 1024).default(10 * 1024 * 1024),
    TRUST_PROXY: bool(false),
  })
  .superRefine((v, ctx) => {
    if (v.TELEGRAM_BOT_TOKEN && !v.TELEGRAM_WEBHOOK_SECRET) {
      ctx.addIssue({ code: 'custom', path: ['TELEGRAM_WEBHOOK_SECRET'], message: 'Required when TELEGRAM_BOT_TOKEN is set (openssl rand -hex 32)' });
    }
    if (v.TELEGRAM_WEBHOOK_SECRET && !/^[A-Za-z0-9_-]{16,256}$/.test(v.TELEGRAM_WEBHOOK_SECRET)) {
      ctx.addIssue({ code: 'custom', path: ['TELEGRAM_WEBHOOK_SECRET'], message: 'Use 16-256 characters: A-Z, a-z, 0-9, _ and -' });
    }
  });

export type AppConfig = z.infer<typeof schema>;

let cached: AppConfig | null = null;

/** Loads and validates environment configuration once. Reads the repository-root .env if present. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  if (cached && env === process.env) return cached;
  const here = dirname(fileURLToPath(import.meta.url));
  for (const candidate of [resolve(process.cwd(), '.env'), resolve(here, '../../../.env')]) {
    if (existsSync(candidate)) {
      loadDotenv({ path: candidate });
      break;
    }
  }
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid configuration:\n${lines}`);
  }
  if (env === process.env) cached = parsed.data;
  return parsed.data;
}
