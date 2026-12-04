import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { AppError, botConfigSchema, dailyLimit, limitsSchema, paginationSchema, userSettingsSchema } from '../../shared';
import { BOT_COMMANDS, type SessionRec, type TelegramUserRec } from '../../core';
import { GeneratedImage, norm, Session, TelegramUser, UsageEvent, UserRegistration } from '../../database';
import type { Runtime } from '../../infra';
import { escapeSearch } from './registrations';
import { requireRole } from '../auth';
import { h, ok, okPage, param, parse } from '../http';

const oid = (s: string) => new mongoose.Types.ObjectId(s);
const utcDay = () => { const day = new Date(); day.setUTCHours(0, 0, 0, 0); return day; };
const COST = { $ifNull: ['$costActual', { $ifNull: ['$costEstimated', 0] }] };

async function userStats(ids: mongoose.Types.ObjectId[]) {
  const [sessions, images, costs] = await Promise.all([
    Session.aggregate<{ _id: string; n: number }>([{ $match: { telegramUserId: { $in: ids }, status: { $ne: 'COLLECTING' } } }, { $group: { _id: '$telegramUserId', n: { $sum: 1 } } }]),
    GeneratedImage.aggregate<{ _id: string; n: number }>([{ $match: { telegramUserId: { $in: ids }, isTest: false } }, { $group: { _id: '$telegramUserId', n: { $sum: 1 } } }]),
    UsageEvent.aggregate<{ _id: string; cost: number }>([{ $match: { telegramUserId: { $in: ids } } }, { $group: { _id: '$telegramUserId', cost: { $sum: COST } } }]),
  ]);
  const get = <T extends { _id: string }>(arr: T[], id: string) => arr.find((x) => String(x._id) === id);
  return (id: string) => ({ sessions: get(sessions, id)?.n ?? 0, images: get(images, id)?.n ?? 0, cost: get(costs, id)?.cost ?? 0 });
}

export function botRouter(rt: Runtime): Router {
  const r = Router();
  const webhookUrl = () => (rt.config.PUBLIC_BASE_URL ? `${rt.config.PUBLIC_BASE_URL.replace(/\/+$/, '')}/api/v1/telegram/webhook` : null);

  r.get(
    '/',
    h(async (_req, res) => {
      const settings = await rt.store.getBotSettings();
      let me: unknown = null;
      let webhook: unknown = null;
      let error: string | null = null;
      const connection = await rt.integrations.telegram();
      if (connection) {
        try {
          me = await connection.client.getMe();
          webhook = await connection.client.getWebhookInfo();
        } catch (e) {
          error = (e as Error).message.replace(/bot\d+:[\w-]+/g, 'bot[redacted]');
        }
      }
      const expected = webhookUrl();
      ok(res, {
        configured: !!connection,
        connected: !!me,
        error,
        me,
        webhook,
        expectedWebhookUrl: expected,
        webhookMatches: !!expected && (webhook as { url?: string } | null)?.url === expected,
        lastUpdateAt: settings.lastUpdateAt,
        recentDeliveryFailures: settings.recentDeliveryFailures,
        commands: BOT_COMMANDS,
        config: settings.config,
      });
    }),
  );

  r.put(
    '/config',
    requireRole('admin'),
    h(async (req, res) => {
      const config = parse(botConfigSchema, req.body);
      const saved = await rt.store.saveBotSettings({ config: { ...(await rt.store.getBotSettings()).config, ...config } });
      await rt.store.audit({ actorId: req.admin!.id, action: 'bot.config.update', targetType: 'bot_settings', targetId: null }, new Date());
      ok(res, saved.config);
    }),
  );

  r.post(
    '/webhook',
    requireRole('admin'),
    h(async (req, res) => {
      const connection = await rt.integrations.telegram();
      if (!connection?.secret) throw new AppError('PROVIDER_NOT_CONFIGURED', 'Set TELEGRAM_BOT_TOKEN and TELEGRAM_WEBHOOK_SECRET first');
      const url = webhookUrl();
      if (!url || !url.startsWith('https://')) throw new AppError('VALIDATION_ERROR', 'PUBLIC_BASE_URL must be an https URL reachable by Telegram');
      await connection.client.setWebhook(url, connection?.secret);
      await connection.client.setMyCommands(BOT_COMMANDS);
      await rt.store.audit({ actorId: req.admin!.id, action: 'bot.webhook.set', targetType: 'bot_settings', targetId: null, details: { url } }, new Date());
      ok(res, { url, info: await connection.client.getWebhookInfo() });
    }),
  );

  r.post(
    '/webhook/validate',
    h(async (_req, res) => {
      const connection = await rt.integrations.telegram();
      const checks: Array<{ name: string; ok: boolean; detail: string }> = [];
      const expected = webhookUrl();
      checks.push({ name: 'Bot token configured', ok: !!connection, detail: connection ? 'TELEGRAM_BOT_TOKEN is set' : 'TELEGRAM_BOT_TOKEN is missing' });
      checks.push({ name: 'Webhook secret configured', ok: !!connection?.secret, detail: connection?.secret ? 'Set' : 'Missing' });
      checks.push({ name: 'Public HTTPS URL', ok: !!expected?.startsWith('https://'), detail: expected ?? 'PUBLIC_BASE_URL is not set' });
      if (connection) {
        try {
          const me = await connection.client.getMe();
          checks.push({ name: 'Token valid', ok: true, detail: `@${me.username}` });
          const info = await connection.client.getWebhookInfo();
          checks.push({ name: 'Webhook registered', ok: info.url === expected, detail: info.url ? `Registered: ${info.url}` : 'No webhook registered (polling mode or not set up)' });
          checks.push({
            name: 'Recent webhook errors',
            ok: !info.last_error_date || Date.now() / 1000 - info.last_error_date > 3600,
            detail: info.last_error_message ? `${info.last_error_message} (${new Date(info.last_error_date! * 1000).toISOString()})` : 'None reported by Telegram',
          });
          checks.push({ name: 'Pending updates', ok: info.pending_update_count < 100, detail: String(info.pending_update_count) });
        } catch (e) {
          checks.push({ name: 'Token valid', ok: false, detail: (e as Error).message.replace(/bot\d+:[\w-]+/g, 'bot[redacted]') });
        }
      }
      ok(res, { checks, ok: checks.every((c) => c.ok) });
    }),
  );

  return r;
}

export function usersRouter(rt: Runtime): Router {
  const r = Router();

  r.get(
    '/',
    h(async (req, res) => {
      const q = parse(paginationSchema.extend({ status: z.enum(['active', 'pending', 'blocked']).optional(), search: z.string().trim().max(80).optional() }), req.query);
      const filter: Record<string, unknown> = {};
      if (q.status) filter.status = q.status;
      if (q.search) {
        const rx = new RegExp(escapeSearch(q.search.replace(/^@/, '')), 'i');
        filter.$or = [{ username: rx }, { displayName: rx }, { adminDisplayName: rx }, ...(/^\d+$/.test(q.search) ? [{ telegramId: Number(q.search) }] : [])];
      }
      const [docs, total] = await Promise.all([TelegramUser.find(filter).sort({ lastActivityAt: -1 }).skip((q.page - 1) * q.pageSize).limit(q.pageSize).lean(), TelegramUser.countDocuments(filter)]);
      const users = norm<TelegramUserRec[]>(docs);
      const stats = await userStats(users.map((u) => oid(u.id)));
      const day = utcDay();
      const { limits } = await rt.store.getBotSettings();
      const rows = await Promise.all(users.map(async (u) => ({
        ...u, displayName: u.adminDisplayName ?? u.displayName, stats: stats(u.id),
        dailyUsage: await rt.store.countUserJobs(u.id, { createdSince: day }),
        dailyLimit: dailyLimit(u.limitOverride, limits.dailyGenerationQuota),
      })));
      okPage(res, rows, q.page, q.pageSize, total);
    }),
  );

  r.get('/summary', h(async (_req, res) => {
    const [users, authorized, awaiting] = await Promise.all([
      TelegramUser.countDocuments(), TelegramUser.countDocuments({ status: 'active' }), UserRegistration.countDocuments({ status: 'pending' }),
    ]);
    ok(res, { total: users + awaiting, authorized });
  }));
  r.patch('/:id', requireRole('admin'), h(async (req, res) => {
    const id = param(req, 'id');
    const { displayName, limitOverride } = parse(userSettingsSchema, req.body);
    const user = await rt.store.withUserQuota(id, () => TelegramUser.findByIdAndUpdate(id, { $set: { adminDisplayName: displayName, limitOverride } }));
    if (!user) throw new AppError('NOT_FOUND', 'User not found');
    await rt.store.audit({ actorId: req.admin!.id, action: 'user.edit', targetType: 'telegram_user', targetId: id }, new Date());
    ok(res, { saved: true });
  }));
  r.get(
    '/:id',
    h(async (req, res) => {
      const id = param(req, 'id');
      const user = await rt.store.getTelegramUser(id);
      if (!user) throw new AppError('NOT_FOUND', 'User not found');
      const stats = await userStats([oid(id)]);
      const sessions = norm<SessionRec[]>(await Session.find({ telegramUserId: id, status: { $nin: ['COLLECTING', 'CANCELLED'] } }).sort({ createdAt: -1 }).limit(25).select('-analysis').lean());
      const { limits } = await rt.store.getBotSettings();
      const day = utcDay();
      const [dailyUsage, todayImages] = await Promise.all([
        rt.store.countUserJobs(id, { createdSince: day }),
        GeneratedImage.countDocuments({ telegramUserId: id, isTest: false, createdAt: { $gte: day } }),
      ]);
      const quota = dailyLimit(user.limitOverride, limits.dailyGenerationQuota);
      ok(res, { user: { ...user, displayName: user.adminDisplayName ?? user.displayName }, stats: { ...stats(id), dailyUsage, todayImages, remaining: quota ? Math.max(0, quota - dailyUsage) : null }, sessions });
    }),
  );

  r.post(
    '/:id/status',
    requireRole('admin'),
    h(async (req, res) => {
      const id = param(req, 'id');
      const { status } = parse(z.object({ status: z.enum(['active', 'blocked']) }), req.body);
      const user = await rt.store.withUserQuota(id, () => rt.store.setTelegramUserStatus(id, status));
      if (!user) throw new AppError('NOT_FOUND', 'User not found');
      await rt.store.audit({ actorId: req.admin!.id, action: status === 'blocked' ? 'user.block' : 'user.enable', targetType: 'telegram_user', targetId: id }, new Date());
      ok(res, user);
    }),
  );
  return r;
}

export function limitsRouter(rt: Runtime): Router {
  const r = Router();
  r.get('/', h(async (_req, res) => ok(res, (await rt.store.getBotSettings()).limits)));
  r.put(
    '/',
    requireRole('admin'),
    h(async (req, res) => {
      const limits = parse(limitsSchema, req.body);
      const saved = await rt.store.saveBotSettings({ limits });
      await rt.store.audit({ actorId: req.admin!.id, action: 'limits.update', targetType: 'bot_settings', targetId: null, details: limits as unknown as Record<string, unknown> }, new Date());
      ok(res, saved.limits);
    }),
  );
  return r;
}
