import { randomBytes } from 'node:crypto';
import type { AppConfig } from '../config';
import { TelegramApiError, type ObjectStorage } from '../core';
import { IntegrationSetting, type SecretBox } from '../database';
import { AppError } from '../shared';
import { CloudinaryStorage, type CloudinaryStorageOptions } from './storage';
import { TelegramHttpClient } from './telegram-client';

type TelegramCredentials = { token: string; secret?: string; botId?: number; namespace?: string };
type Integrations = { telegram: TelegramCredentials; cloudinary: CloudinaryStorageOptions };

export class IntegrationSettings {
  private storageCache?: { revision: number; storage: CloudinaryStorage };

  constructor(private readonly config: AppConfig, private readonly secrets: SecretBox) {}

  async read<K extends keyof Integrations>(service: K): Promise<{ revision: number; value: Integrations[K] | null }> {
    const row = await IntegrationSetting.findOne({ service }).select('+encrypted').lean();
    if (row) return { revision: row.revision, value: JSON.parse(this.secrets.decrypt(row.encrypted)) as Integrations[K] };
    const c = this.config;
    const defaults: { [P in keyof Integrations]: Integrations[P] | null } = {
      telegram: c.TELEGRAM_BOT_TOKEN ? { token: c.TELEGRAM_BOT_TOKEN, secret: c.TELEGRAM_WEBHOOK_SECRET } : null,
      cloudinary: c.CLOUDINARY_CLOUD_NAME && c.CLOUDINARY_API_KEY && c.CLOUDINARY_API_SECRET
        ? { cloudName: c.CLOUDINARY_CLOUD_NAME, apiKey: c.CLOUDINARY_API_KEY, apiSecret: c.CLOUDINARY_API_SECRET } : null,
    };
    return { revision: 0, value: defaults[service] };
  }

  async write<K extends keyof Integrations>(service: K, revision: number, value: Integrations[K]) {
    const encrypted = this.secrets.encrypt(JSON.stringify(value));
    const result = await IntegrationSetting.updateOne({ service, revision }, { $set: { encrypted, revision: revision + 1 } }, { upsert: revision === 0 }).catch((error: unknown) => {
      if ((error as { code?: number }).code === 11000) return null;
      throw error;
    });
    if (!result || !(result.matchedCount || result.upsertedCount)) throw new AppError('CONFLICT', 'These settings changed. Reload and try again.');
    return revision + 1;
  }

  telegramClient(token: string) {
    return new TelegramHttpClient(token, this.config.TELEGRAM_API_BASE);
  }

  async telegram() {
    const { value, revision } = await this.read('telegram');
    return value ? { ...value, revision, client: this.telegramClient(value.token) } : null;
  }

  webhookUrl() {
    const base = this.config.PUBLIC_BASE_URL;
    return base?.startsWith('https://') ? base.replace(/\/+$/, '') + '/api/v1/telegram/webhook' : null;
  }

  static webhookSecret() { return randomBytes(32).toString('base64url'); }

  private async activeStorage() {
    const { value, revision } = await this.read('cloudinary');
    if (!value) throw new AppError('PROVIDER_NOT_CONFIGURED', 'Cloudinary configuration is required');
    if (this.storageCache?.revision !== revision) this.storageCache = {
      revision, storage: new CloudinaryStorage({ ...value, maxImageBytes: this.config.CLOUDINARY_MAX_IMAGE_BYTES }),
    };
    return this.storageCache.storage;
  }

  storage(): ObjectStorage & Pick<CloudinaryStorage, 'ping' | 'stat'> {
    return {
      maxImageBytes: this.config.CLOUDINARY_MAX_IMAGE_BYTES,
      put: async (...args) => (await this.activeStorage()).put(...args),
      get: async (...args) => (await this.activeStorage()).get(...args),
      delete: async (...args) => (await this.activeStorage()).delete(...args),
      stat: async (...args) => (await this.activeStorage()).stat(...args),
      ping: async () => (await this.activeStorage()).ping().catch(() => false),
    };
  }

  async sessionTelegram(namespace?: string) {
    const telegram = await this.telegram();
    if (!telegram || telegram.namespace !== namespace) throw new TelegramApiError(403, 'The Telegram bot for this conversation is no longer active');
    return telegram.client;
  }
}
