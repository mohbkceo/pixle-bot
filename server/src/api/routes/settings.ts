import { Router } from 'express';
import { z } from 'zod';
import { BOT_COMMANDS } from '../../core';
import { BotSettings, GeneratedImage, GenerationJob, ImageConcept, Session, SessionInput } from '../../database';
import { IntegrationSettings } from '../../infra/integration-settings';
import { CloudinaryStorage } from '../../infra/storage';
import type { Runtime } from '../../infra';
import { AppError, botConfigSchema, DEFAULT_GENERATION, DEFAULT_ONBOARDING, DEFAULT_ROUTING, generationSettingsSchema, ACTIVE_SESSION_STATUSES } from '../../shared';
import { h, ok, parse } from '../http';
import { openAiSettingsRouter } from './openai-settings';

const secret = z.string().trim().max(512).optional();
const telegramInput = z.object({ token: secret, confirmBotId: z.number().int().positive().optional() });
const cloudInput = z.object({ cloudName: z.string().trim().regex(/^[a-zA-Z0-9_-]+$/).max(100).optional(), apiKey: secret, apiSecret: secret });
const general = botConfigSchema.pick({ acceptRequests: true, language: true, welcomeMessage: true, supportContact: true, maintenanceMessage: true, newUserPolicy: true }).partial();

export function settingsRouter(rt: Runtime) {
  const r = Router();
  const audit = (actorId: string, action: string) => rt.store.audit({ actorId, action, targetType: 'settings', targetId: null }, new Date());
  r.use('/openai', openAiSettingsRouter(rt));
  r.get('/general', h(async (_req, res) => {
    const { config } = await rt.store.getBotSettings();
    ok(res, { ...DEFAULT_ONBOARDING, ...config });
  }));
  r.patch('/general', h(async (req, res) => {
    const patch = parse(general, req.body);
    await rt.store.getBotSettings();
    await BotSettings.updateOne({ key: 'global' }, { $set: Object.fromEntries(Object.entries(patch).map(([key, value]) => ['config.' + key, value])) });
    await audit(req.admin!.id, 'settings.general');
    ok(res, (await rt.store.getBotSettings()).config);
  }));
  r.get('/generation', h(async (_req, res) => {
    const [bot, ai] = await Promise.all([rt.store.getBotSettings(), rt.store.getAiSettings()]);
    ok(res, { ...DEFAULT_GENERATION, designsPerRequest: Math.min(4, (ai.routing ?? DEFAULT_ROUTING).defaultCount), ...bot.generation, dailyGenerationQuota: bot.limits.dailyGenerationQuota });
  }));
  r.patch('/generation', h(async (req, res) => {
    const input = parse(generationSettingsSchema, req.body);
    const { dailyGenerationQuota, ...generation } = input;
    await rt.store.getBotSettings();
    await BotSettings.updateOne({ key: 'global' }, { $set: { generation, 'limits.dailyGenerationQuota': dailyGenerationQuota } });
    await audit(req.admin!.id, 'settings.generation');
    ok(res, input);
  }));

  r.patch('/generation/budget', h(async (req, res) => {
    const budget = parse(z.object({ dailyCostBudgetUsd: z.number().min(0).max(100000).nullable() }), req.body);
    await rt.store.getBotSettings();
    await BotSettings.updateOne({ key: 'global' }, { $set: { 'limits.dailyCostBudgetUsd': budget.dailyCostBudgetUsd } });
    await audit(req.admin!.id, 'settings.generation.budget');
    ok(res, budget);
  }));

  r.get('/telegram', h(async (_req, res) => {
    const current = await rt.integrations.telegram();
    const me = current ? await current.client.getMe().catch(() => null) : null;
    ok(res, { configured: !!current, connected: !!me, me, revision: current?.revision ?? 0 });
  }));

  async function validateTelegram(input: z.infer<typeof telegramInput>) {
    const current = await rt.integrations.telegram();
    const token = input.token || current?.token;
    if (!token || !/^\d+:[A-Za-z0-9_-]+$/.test(token)) throw new AppError('VALIDATION_ERROR', 'Enter a valid Telegram bot token');
    const client = rt.integrations.telegramClient(token);
    const me = await client.getMe().catch(() => null);
    if (!me?.username) throw new AppError('VALIDATION_ERROR', 'Telegram could not validate this bot token');
    const currentId = current?.botId ?? (current ? Number(current.token.split(':')[0]) : null);
    return { current, token, client, me, differentBot: currentId !== null && currentId !== me.id };
  }

  r.post('/telegram/test', h(async (req, res) => {
    const { me, differentBot } = await validateTelegram(parse(telegramInput, req.body));
    ok(res, { me, differentBot });
  }));
  r.patch('/telegram', h(async (req, res) => {
    const input = parse(telegramInput, req.body);
    const result = await rt.store.withUserQuota('integration-telegram', async () => {
      const { current, token, client, me, differentBot } = await validateTelegram(input);
      if (differentBot) {
        if (input.confirmBotId !== me.id) throw new AppError('CONFLICT', 'Test and confirm the different bot before saving');
        const { config } = await rt.store.getBotSettings();
        if (config.acceptRequests !== false || await Session.exists({ status: { $in: ACTIVE_SESSION_STATUSES } }) ||
            await GenerationJob.exists({ isTest: false, status: { $in: ['PENDING', 'PROCESSING', 'RETRYING'] } }) ||
            await GeneratedImage.exists({ 'delivery.status': { $in: ['PENDING', 'SENDING'] } })) {
          throw new AppError('CONFLICT', 'Pause new requests in General and let existing requests and deliveries finish before switching bots');
        }
      }
      const url = rt.integrations.webhookUrl();
      if (!url && rt.config.NODE_ENV === 'production') throw new AppError('VALIDATION_ERROR', 'Configure the public HTTPS URL before connecting Telegram');
      const webhookSecret = (!differentBot && current?.secret) || rt.config.TELEGRAM_WEBHOOK_SECRET && !current && rt.config.TELEGRAM_WEBHOOK_SECRET || IntegrationSettings.webhookSecret();
      const namespace = differentBot ? String(me.id) : current?.namespace;
      try {
        if (url && !await client.setWebhook(url, webhookSecret)) throw new Error('Webhook was not registered');
      } catch {
        throw new AppError('VALIDATION_ERROR', 'Telegram rejected the webhook. The current configuration is still active.');
      }
      let revision;
      try {
        revision = await rt.integrations.write('telegram', current?.revision ?? 0, { token, secret: webhookSecret, botId: me.id, namespace });
      } catch (error) {
        if (url && (!current || differentBot)) await client.deleteWebhook().catch(() => undefined);
        throw error;
      }
      await client.setMyCommands(BOT_COMMANDS).catch(() => undefined);
      if (differentBot && current) await current.client.deleteWebhook().catch(() => undefined);
      return { me, revision, differentBot };
    });
    await audit(req.admin!.id, 'settings.telegram');
    ok(res, result);
  }));

  r.get('/cloudinary', h(async (_req, res) => {
    const { value, revision } = await rt.integrations.read('cloudinary');
    ok(res, { cloudName: value?.cloudName ?? rt.config.CLOUDINARY_CLOUD_NAME ?? '', configured: !!value, connected: !!value && await rt.storage.ping(), revision });
  }));
  async function validateCloud(input: z.infer<typeof cloudInput>) {
    const current = await rt.integrations.read('cloudinary');
    const cloudName = input.cloudName || current.value?.cloudName || rt.config.CLOUDINARY_CLOUD_NAME;
    const apiKey = input.apiKey || current.value?.apiKey;
    const apiSecret = input.apiSecret || current.value?.apiSecret;
    if (!cloudName || !apiKey || !apiSecret) throw new AppError('VALIDATION_ERROR', 'Enter the Cloudinary cloud name, API key and secret');
    const value = { cloudName, apiKey, apiSecret };
    if (!await new CloudinaryStorage(value).ping()) throw new AppError('VALIDATION_ERROR', 'Cloudinary could not validate these credentials');
    return { current, value };
  }
  r.post('/cloudinary/test', h(async (req, res) => {
    const { value } = await validateCloud(parse(cloudInput, req.body));
    ok(res, { connected: true, cloudName: value.cloudName });
  }));
  r.patch('/cloudinary', h(async (req, res) => {
    const input = parse(cloudInput, req.body);
    const { current, value } = await validateCloud(input);
    const previousCloud = current.value?.cloudName ?? rt.config.CLOUDINARY_CLOUD_NAME;
    if (previousCloud && previousCloud !== value.cloudName ||
        !previousCloud && (await GeneratedImage.exists({}) || await SessionInput.exists({ 'file.storageKey': { $exists: true } }) || await ImageConcept.exists({ $or: [{ 'preview.storageKey': { $exists: true } }, { 'gallery.storageKey': { $exists: true } }] }))) {
      throw new AppError('CONFLICT', 'Configure credentials for the original Cloudinary environment to preserve access to stored assets');
    }
    const revision = await rt.integrations.write('cloudinary', current.revision, value);
    await audit(req.admin!.id, 'settings.cloudinary');
    ok(res, { cloudName: value.cloudName, configured: true, connected: true, revision });
  }));
  return r;
}
