import { Router, type Response } from 'express';
import mongoose from 'mongoose';
import { AppError, generationListQuerySchema } from '../../shared';
import { GeneratedImage, GenerationJob, norm, Session, TelegramUser, UsageEvent } from '../../database';
import type { GeneratedImageRec, JobRec, SessionRec, StorageRef, TelegramUserRec, UsageEventRec } from '../../core';
import type { Runtime } from '../../infra';
import { requireRole } from '../auth';
import { h, ok, okPage, param, parse } from '../http';

const oid = (s: string) => new mongoose.Types.ObjectId(s);
const COST = { $ifNull: ['$costActual', { $ifNull: ['$costEstimated', 0] }] };

/** Admin-only streaming of private files through the API. Never exposes storage URLs. */
async function stream(rt: Runtime, res: Response, ref: StorageRef, mime: string, filename: string, download: boolean) {
  const data = await rt.storage.get(ref).catch(() => {
    throw new AppError('NOT_FOUND', 'File not found in storage');
  });
  const inline = !download && (mime.startsWith('image/') || mime === 'application/pdf' || mime === 'text/plain');
  res.setHeader('Content-Type', mime === 'text/plain' ? 'text/plain; charset=utf-8' : mime);
  res.setHeader('Content-Length', String(data.length));
  res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="${filename.replace(/[^\w.-]+/g, '_')}"`);
  res.setHeader('Cache-Control', 'private, max-age=300');
  res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox");
  res.end(data);
}

export function generationsRouter(rt: Runtime): Router {
  const r = Router();

  r.get(
    '/',
    h(async (req, res) => {
      const q = parse(generationListQuerySchema, req.query);
      const filter: Record<string, unknown> = {};
      if (q.status) filter.status = { $in: q.status.split(',').slice(0, 10) };
      if (q.telegramUserId) filter.telegramUserId = oid(q.telegramUserId);
      if (q.search) {
        if (/^[a-f0-9]{24}$/i.test(q.search)) filter._id = oid(q.search);
        else {
          const users = await TelegramUser.find({ $or: [{ username: new RegExp(q.search.replace(/[^\w]/g, ''), 'i') }, { displayName: new RegExp(q.search.replace(/[^\w ]/g, ''), 'i') }] }).select('_id').limit(50).lean();
          filter.telegramUserId = { $in: users.map((u) => u._id) };
        }
      }
      const [docs, total] = await Promise.all([
        Session.find(filter).sort({ createdAt: -1 }).skip((q.page - 1) * q.pageSize).limit(q.pageSize).lean(),
        Session.countDocuments(filter),
      ]);
      const sessions = norm<SessionRec[]>(docs);
      const ids = sessions.map((s) => oid(s.id));
      const [jobs, costs, users] = await Promise.all([
        GenerationJob.aggregate<{ _id: string; total: number; succeeded: number; failed: number; batches: string[] }>([
          { $match: { sessionId: { $in: ids } } },
          { $group: { _id: '$sessionId', total: { $sum: 1 }, succeeded: { $sum: { $cond: [{ $eq: ['$status', 'SUCCEEDED'] }, 1, 0] } }, failed: { $sum: { $cond: [{ $eq: ['$status', 'FAILED'] }, 1, 0] } }, batches: { $addToSet: '$batchId' } } },
        ]),
        UsageEvent.aggregate<{ _id: string; cost: number }>([{ $match: { sessionId: { $in: ids } } }, { $group: { _id: '$sessionId', cost: { $sum: COST } } }]),
        TelegramUser.find({ _id: { $in: sessions.map((s) => s.telegramUserId) } }).lean(),
      ]);
      const userMap = new Map(norm<TelegramUserRec[]>(users).map((u) => [u.id, u]));
      okPage(
        res,
        sessions.map((s) => {
          const j = jobs.find((x) => String(x._id) === s.id);
          const u = userMap.get(s.telegramUserId);
          return {
            id: s.id,
            status: s.status,
            createdAt: s.createdAt,
            finalizedAt: s.finalizedAt,
            completedAt: s.completedAt,
            durationMs: s.durationMs,
            inputCount: s.inputCount,
            conceptCount: j?.total ?? 0,
            completedImages: j?.succeeded ?? 0,
            failedJobs: j?.failed ?? 0,
            batchCount: j?.batches.length ?? 0,
            cost: costs.find((c) => String(c._id) === s.id)?.cost ?? 0,
            user: u ? { id: u.id, username: u.username, displayName: u.displayName, telegramId: u.telegramId } : null,
          };
        }),
        q.page,
        q.pageSize,
        total,
      );
    }),
  );

  r.get(
    '/:id',
    h(async (req, res) => {
      const id = param(req, 'id');
      const session = await rt.store.getSession(id);
      if (!session) throw new AppError('NOT_FOUND', 'Session not found');
      const [user, inputs, batches, jobs, images, usage] = await Promise.all([
        rt.store.getTelegramUser(session.telegramUserId),
        rt.store.listInputs(id),
        rt.store.listBatches(id),
        rt.store.listJobs({ sessionId: id }),
        rt.store.listImages({ sessionId: id }),
        UsageEvent.find({ sessionId: id }).sort({ createdAt: 1 }).lean(),
      ]);
      const usageRecs = norm<UsageEventRec[]>(usage);
      ok(res, {
        session,
        user,
        inputs: inputs.map((i) => ({ ...i, file: i.file ? { ...i.file, storageKey: undefined, asset: undefined, telegramFileId: undefined } : null })),
        batches: batches.map((b) => ({ id: b.id, kind: b.kind, createdAt: b.createdAt, createdBy: b.createdBy, jobCount: b.jobCount, routing: b.plan?.routing, outputMode: b.requirements.outputMode, parentImageId: b.parentImageId, referenceCount: b.referenceKeys.length, summarySentAt: b.summarySentAt })),
        jobs: jobs.map((j) => ({ ...j, image: images.find((im) => im.jobId === j.id) ?? null })),
        images,
        usage: usageRecs,
        totals: {
          cost: usageRecs.reduce((s, u) => s + (u.costActual ?? u.costEstimated ?? 0), 0),
          unpricedCalls: usageRecs.filter((u) => u.costSource === 'unpriced').length,
          uncertainCalls: usageRecs.filter((u) => u.billingUncertain).length,
        },
      });
    }),
  );

  r.post('/:id/rerun', requireRole('admin'), h(async (req, res) => ok(res, await rt.orchestrator.rerunSession(param(req, 'id'), req.admin!.id), 202)));

  r.get(
    '/jobs/:id',
    h(async (req, res) => {
      const job = await rt.store.getJob(param(req, 'id'));
      if (!job) throw new AppError('NOT_FOUND', 'Job not found');
      const [image, usage] = await Promise.all([rt.store.getImageByJob(job.id), UsageEvent.find({ jobId: job.id }).sort({ createdAt: 1 }).lean()]);
      ok(res, { ...job, image, usage: norm<UsageEventRec[]>(usage) });
    }),
  );

  r.post('/jobs/:id/retry', requireRole('admin'), h(async (req, res) => ok(res, await rt.orchestrator.retryJob(param(req, 'id'), req.admin!.id), 202)));

  r.get(
    '/images/:id/content',
    h(async (req, res) => {
      const img = await rt.store.getImage(param(req, 'id'));
      if (!img) throw new AppError('NOT_FOUND', 'Image not found');
      const job = norm<JobRec | null>(await GenerationJob.findById(img.jobId).lean());
      const name = `${job?.concept.conceptName ?? 'image'}_${img.dimensions.aspectRatio.replace(':', 'x')}_${img.width}x${img.height}.png`;
      await stream(rt, res, img, img.mime, name, req.query.download === '1');
    }),
  );

  r.get(
    '/images/:id/thumb',
    h(async (req, res) => {
      const img = norm<GeneratedImageRec | null>(await GeneratedImage.findById(param(req, 'id')).lean());
      if (!img) throw new AppError('NOT_FOUND', 'Image not found');
      await stream(rt, res, { storageKey: img.thumbKey, asset: img.thumbAsset }, 'image/webp', `${img.id}.webp`, false);
    }),
  );

  r.post(
    '/images/:id/redeliver',
    requireRole('admin'),
    h(async (req, res) => {
      await rt.orchestrator.redeliver(param(req, 'id'), req.admin!.id);
      ok(res, { queued: true }, 202);
    }),
  );

  r.get(
    '/inputs/:id/content',
    h(async (req, res) => {
      const input = await rt.store.getInput(param(req, 'id'));
      if (!input?.file) throw new AppError('NOT_FOUND', 'Attachment not found');
      const session = await rt.store.getSession(input.sessionId);
      if (session?.attachmentsPurgedAt) throw new AppError('NOT_FOUND', 'This attachment was deleted by the retention policy');
      await stream(rt, res, input.file, input.file.mime, input.file.originalName ?? `input-${input.seq}`, req.query.download === '1');
    }),
  );

  return r;
}
