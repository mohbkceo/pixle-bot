import { Router } from 'express';
import { z } from 'zod';
import { issueRegistration, registrationLifetime, registrationLink } from '../../core/registration';
import { UserRegistration } from '../../database';
import type { Runtime } from '../../infra';
import { AppError, userSettingsSchema } from '../../shared';
import { requireRole } from '../auth';
import { h, ok, param, parse } from '../http';

export const escapeSearch = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function registrationRouter(rt: Runtime) {
  const r = Router();
  const currentBot = async () => {
    const connection = await rt.integrations.telegram();
    const me = await connection?.client.getMe().catch(() => null);
    if (!me?.username) throw new AppError('PROVIDER_NOT_CONFIGURED', 'Connect Telegram before creating or sharing registration links');
    return me.username;
  };
  const audit = (actorId: string, action: string, targetId: string) => rt.store.audit({ actorId, action, targetType: 'user_registration', targetId }, new Date());
  r.get('/', h(async (req, res) => {
    const { search } = parse(z.object({ search: z.string().trim().max(80).optional() }), req.query);
    const rows = await UserRegistration.find({ status: 'pending', ...(search ? { displayName: new RegExp(escapeSearch(search), 'i') } : {}) }).sort({ createdAt: -1 }).lean();
    ok(res, rows.map((row) => ({ id: String(row._id), displayName: row.displayName, limitOverride: row.limitOverride, expiresAt: row.expiresAt })));
  }));
  r.post('/', requireRole('admin'), h(async (req, res) => {
    const input = parse(userSettingsSchema, req.body);
    const username = await currentBot();
    const { token, key, tokenHash, keyHash } = issueRegistration();
    const row = await UserRegistration.create({ ...input, tokenHash, keyHash, tokenEnc: rt.secrets.encrypt(token), expiresAt: new Date(Date.now() + registrationLifetime) });
    await audit(req.admin!.id, 'registration.create', String(row._id));
    res.set('Cache-Control', 'no-store');
    ok(res, { link: registrationLink(username, token), key }, 201);
  }));
  r.post('/:id/link', requireRole('admin'), h(async (req, res) => {
    const row = await UserRegistration.findOne({ _id: param(req, 'id'), status: 'pending', expiresAt: { $gt: new Date() } }).select('+tokenEnc').lean();
    if (!row) throw new AppError('NOT_FOUND', 'This registration expired or is no longer pending. Replace the key for an expired invitation.');
    res.set('Cache-Control', 'no-store');
    ok(res, { link: registrationLink(await currentBot(), rt.secrets.decrypt(row.tokenEnc)) });
  }));
  r.post('/:id/replace-key', requireRole('admin'), h(async (req, res) => {
    const id = param(req, 'id');
    const username = await currentBot();
    const { token, key, tokenHash, keyHash } = issueRegistration();
    const result = await UserRegistration.updateOne({ _id: id, status: 'pending' }, { $set: { tokenHash, keyHash, tokenEnc: rt.secrets.encrypt(token), expiresAt: new Date(Date.now() + registrationLifetime) } });
    if (!result.matchedCount) throw new AppError('NOT_FOUND', 'Registration is no longer pending');
    await audit(req.admin!.id, 'registration.replace', id);
    res.set('Cache-Control', 'no-store');
    ok(res, { link: registrationLink(username, token), key });
  }));
  r.patch('/:id', requireRole('admin'), h(async (req, res) => {
    const id = param(req, 'id');
    const result = await UserRegistration.updateOne({ _id: id, status: 'pending' }, { $set: parse(userSettingsSchema, req.body) });
    if (!result.matchedCount) throw new AppError('NOT_FOUND', 'Registration is no longer pending');
    await audit(req.admin!.id, 'registration.edit', id);
    ok(res, { saved: true });
  }));
  r.post('/:id/cancel', requireRole('admin'), h(async (req, res) => {
    const id = param(req, 'id');
    const result = await UserRegistration.updateOne({ _id: id, status: 'pending' }, { $set: { status: 'cancelled' }, $unset: { tokenEnc: 1 } });
    if (!result.matchedCount) throw new AppError('NOT_FOUND', 'Registration is no longer pending');
    await audit(req.admin!.id, 'registration.cancel', id);
    ok(res, { cancelled: true });
  }));
  return r;
}
