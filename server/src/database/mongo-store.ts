import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import mongoose from 'mongoose';
import {
  AppError,
  DEFAULT_BOT_CONFIG,
  DEFAULT_GENERATION,
  DEFAULT_ENGINE_SETTINGS,
  DEFAULT_LIMITS,
  DEFAULT_PRICING,
  type JobStatus,
  type ModelPricing,
  type SessionStatus,
} from '../shared';
import type {
  AiSettingsRec,
  AuditEntry,
  BatchRec,
  BotSettingsRec,
  ConceptRec,
  ConceptVersionRec,
  GeneratedImageRec,
  JobRec,
  ProviderConfigRec,
  SessionInputRec,
  SessionRec,
  Store,
  TelegramProfile,
  TelegramUserRec,
  TelegramUserStatus,
  UsageEventRec,
} from '../core';
import type { SecretBox } from './crypto';
import {
  AIProviderConfig,
  AiSettings,
  AuditLog,
  BotSettings,
  ConceptVersion,
  GeneratedImage,
  GenerationBatch,
  GenerationJob,
  GenerationQuotaLock,
  ImageConcept,
  Session,
  SessionInput,
  TelegramUpdate,
  TelegramUser,
  UserRegistration,
  UsageEvent,
} from './models';

/** Converts lean Mongo documents into plain records: `_id` -> `id`, ObjectId -> string. */
export function norm<T>(v: unknown): T {
  const walk = (x: unknown): unknown => {
    if (x === null || x === undefined) return x;
    if ((x as { _bsontype?: string })._bsontype === 'ObjectId') return String(x);
    if (x instanceof Date || Buffer.isBuffer(x)) return x;
    if (Array.isArray(x)) return x.map(walk);
    if (typeof x === 'object') {
      const o: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(x as Record<string, unknown>)) {
        if (k === '__v') continue;
        o[k === '_id' ? 'id' : k] = walk(val);
      }
      return o;
    }
    return x;
  };
  return walk(v) as T;
}

const valid = (id: string | null | undefined): id is string => !!id && mongoose.isValidObjectId(id);
const isDup = (e: unknown) => (e as { code?: number })?.code === 11000;
const NEW = { new: true, lean: true } as const;

/** Strip `id`/timestamps from a patch so callers cannot overwrite them. */
function cleanPatch<T extends object>(patch: T): Record<string, unknown> {
  const { id: _i, createdAt: _c, updatedAt: _u, ...rest } = patch as Record<string, unknown>;
  return rest;
}

export class MongoStore implements Store {
  constructor(private readonly secrets: SecretBox) {}

  // ------------------------------------------------------------ telegram
  async upsertTelegramUser(p: TelegramProfile, statusIfNew: TelegramUserStatus, now: Date) {
    const doc = await TelegramUser.findOneAndUpdate(
      { telegramId: p.telegramId },
      { $set: { chatId: p.chatId, username: p.username, displayName: p.displayName, languageCode: p.languageCode, lastActivityAt: now }, $setOnInsert: { status: statusIfNew } },
      { ...NEW, upsert: true },
    );
    return norm<TelegramUserRec>(doc);
  }
  async findTelegramUser(telegramId: number) {
    return norm<TelegramUserRec | null>(await TelegramUser.findOne({ telegramId }).lean());
  }
  async activatePendingTelegramUser(id: string) {
    return norm<TelegramUserRec | null>(await TelegramUser.findOneAndUpdate({ _id: id, status: 'pending' }, { $set: { status: 'active', awaitingAuthorizationKey: false } }, NEW));
  }
  async setAwaitingAuthorizationKey(id: string, value: boolean) {
    await TelegramUser.updateOne({ _id: id, status: 'pending' }, { $set: { awaitingAuthorizationKey: value } });
  }
  async redeemRegistration(hash: string, kind: 'token' | 'key', profile: TelegramProfile, now: Date) {
    const session = await mongoose.startSession();
    try {
      return await session.withTransaction(async () => {
        const existing = await TelegramUser.findOne({ telegramId: profile.telegramId }).session(session);
        if (existing && existing.status !== 'pending') return null;
        const registration = await UserRegistration.findOneAndUpdate(
          { [kind === 'token' ? 'tokenHash' : 'keyHash']: hash, status: 'pending', expiresAt: { $gt: now } },
          { $set: { status: 'redeemed', redeemedAt: now }, $unset: { tokenEnc: 1 } }, { ...NEW, session },
        );
        if (!registration) return null;
        const updated = {
          ...profile, status: 'active', adminDisplayName: registration.displayName,
          limitOverride: registration.limitOverride, registeredAt: now, lastActivityAt: now, awaitingAuthorizationKey: false,
        };
        const user = existing
          ? await TelegramUser.findOneAndUpdate({ _id: existing._id, status: 'pending' }, { $set: updated }, { ...NEW, session })
          : (await TelegramUser.create([updated], { session }))[0]?.toObject();
        if (!user) throw new AppError('CONFLICT', 'This account changed while registering');
        await UserRegistration.updateOne({ _id: registration._id }, { $set: { telegramUserId: user._id } }, { session });
        return norm<TelegramUserRec>(user);
      });
    } catch (error) {
      if (isDup(error)) return null;
      throw error;
    } finally {
      await session.endSession();
    }
  }
  async getTelegramUser(id: string) {
    return valid(id) ? norm<TelegramUserRec | null>(await TelegramUser.findById(id).lean()) : null;
  }
  async setTelegramUserStatus(id: string, status: TelegramUserStatus) {
    return valid(id) ? norm<TelegramUserRec | null>(await TelegramUser.findByIdAndUpdate(id, { $set: { status, awaitingAuthorizationKey: false } }, NEW)) : null;
  }
  async claimTelegramUpdate(updateId: number | string, type: string) {
    try {
      await TelegramUpdate.create({ updateId, type, status: 'PROCESSING' });
      return 'claimed' as const;
    } catch (e) {
      if (!isDup(e)) throw e;
      const reclaimed = await TelegramUpdate.findOneAndUpdate({ updateId, status: 'FAILED' }, { $set: { status: 'PROCESSING', error: null } }, NEW);
      return reclaimed ? ('claimed' as const) : ('duplicate' as const);
    }
  }
  async completeTelegramUpdate(updateId: number | string, ok: boolean, error: string | null) {
    await TelegramUpdate.updateOne({ updateId }, { $set: { status: ok ? 'PROCESSED' : 'FAILED', error } });
  }

  // ------------------------------------------------------------ sessions
  async createSession(d: Parameters<Store['createSession']>[0]) {
    try {
      const doc = await Session.create({ telegramUserId: d.telegramUserId, chatId: d.chatId, status: 'COLLECTING', startedAt: d.now, telegramNamespace: d.telegramNamespace, requestedService: d.requestedService, requestedConceptId: d.requestedConceptId, revisionOf: d.revisionOf, variation: d.variation, locale: d.locale });
      return norm<SessionRec>(doc.toObject());
    } catch (e) {
      if (isDup(e)) return null;
      throw e;
    }
  }
  async getSession(id: string) {
    return valid(id) ? norm<SessionRec | null>(await Session.findById(id).lean()) : null;
  }
  async findSessionByStatus(uid: string, statuses: readonly SessionStatus[]) {
    return norm<SessionRec | null>(await Session.findOne({ telegramUserId: uid, status: { $in: statuses } }).sort({ createdAt: -1 }).lean());
  }
  async findLatestSession(uid: string) {
    return norm<SessionRec | null>(await Session.findOne({ telegramUserId: uid }).sort({ createdAt: -1 }).lean());
  }
  async countSessions(uid: string, statuses: readonly SessionStatus[]) {
    return Session.countDocuments({ telegramUserId: uid, status: { $in: statuses } });
  }
  async listSessionsForUser(uid: string, statuses: readonly SessionStatus[], skip: number, limit: number) {
    const filter = { telegramUserId: uid, status: { $in: statuses } };
    const [items, total] = await Promise.all([Session.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(), Session.countDocuments(filter)]);
    return { items: norm<SessionRec[]>(items), total };
  }
  async reserveInputSlot(sessionId: string, allowed: SessionStatus, max: number) {
    const doc = await Session.findOneAndUpdate({ _id: sessionId, status: allowed, inputCount: { $lt: max } }, { $inc: { inputCount: 1 } }, NEW);
    if (doc) return { ok: true as const, seq: doc.inputCount };
    const s = await Session.findById(sessionId).select('status').lean();
    return { ok: false as const, reason: s && s.status === allowed ? ('limit' as const) : ('not_allowed' as const) };
  }
  async finalizeSession(id: string, now: Date) {
    // Pipeline update: status change and snapshot freeze happen in one atomic write.
    const doc = await Session.findOneAndUpdate(
      { _id: id, status: 'COLLECTING', $or: [{ inputCount: { $gt: 0 } }, { variation: true }] },
      [{ $set: { status: 'FINALIZING', finalInputCount: '$inputCount', finalizedAt: now, updatedAt: now } }],
      NEW,
    );
    return norm<SessionRec | null>(doc);
  }
  async transitionSession(id: string, from: readonly SessionStatus[], to: SessionStatus, patch: Partial<SessionRec> = {}) {
    const doc = await Session.findOneAndUpdate({ _id: id, status: { $in: from } }, { $set: { ...cleanPatch(patch), status: to } }, NEW);
    return norm<SessionRec | null>(doc);
  }
  async claimAnalysis(id: string, leaseUntil: Date, now: Date) {
    const doc = await Session.findOneAndUpdate(
      { _id: id, status: { $in: ['FINALIZING', 'ANALYZING'] }, $or: [{ analysisLeaseUntil: null }, { analysisLeaseUntil: { $lt: now } }] },
      { $set: { status: 'ANALYZING', analysisLeaseUntil: leaseUntil } },
      NEW,
    );
    return norm<SessionRec | null>(doc);
  }
  async updateSession(id: string, patch: Partial<SessionRec>) {
    return norm<SessionRec | null>(await Session.findByIdAndUpdate(id, { $set: cleanPatch(patch) }, NEW));
  }
  async listStaleSessions(statuses: readonly SessionStatus[], olderThan: Date, field: 'finalizedAt' | 'updatedAt' | 'analysisLeaseUntil', limit: number) {
    return norm<SessionRec[]>(await Session.find({ status: { $in: statuses }, [field]: { $ne: null, $lt: olderThan } }).limit(limit).lean());
  }
  async listPurgeableSessions(before: Date, limit: number) {
    return norm<SessionRec[]>(await Session.find({ status: 'CANCELLED', attachmentsPurgedAt: null, cancelledAt: { $ne: null, $lt: before } }).limit(limit).lean());
  }

  // ------------------------------------------------------------ inputs
  async addInput(rec: Omit<SessionInputRec, 'id' | 'createdAt' | 'updatedAt'>) {
    const doc = await SessionInput.create(rec);
    return norm<SessionInputRec>(doc.toObject());
  }
  async listInputs(sessionId: string) {
    return norm<SessionInputRec[]>(await SessionInput.find({ sessionId }).sort({ telegramDate: 1, telegramMessageId: 1 }).lean());
  }
  async getInput(id: string) {
    return valid(id) ? norm<SessionInputRec | null>(await SessionInput.findById(id).lean()) : null;
  }
  async updateInput(id: string, patch: Partial<SessionInputRec>) {
    await SessionInput.updateOne({ _id: id }, { $set: cleanPatch(patch) });
  }

  // ------------------------------------------------------------ concepts
  async createConcept(rec: Omit<ConceptRec, 'id' | 'createdAt' | 'updatedAt'>) {
    return norm<ConceptRec>((await ImageConcept.create(rec)).toObject());
  }
  async getConcept(id: string) {
    return valid(id) ? norm<ConceptRec | null>(await ImageConcept.findById(id).lean()) : null;
  }
  async listConcepts(o: { includeArchived: boolean }) {
    return norm<ConceptRec[]>(await ImageConcept.find(o.includeArchived ? {} : { archived: false }).sort({ name: 1 }).lean());
  }
  async updateConcept(id: string, patch: Partial<ConceptRec>) {
    return norm<ConceptRec | null>(await ImageConcept.findByIdAndUpdate(id, { $set: cleanPatch(patch) }, NEW));
  }
  async deleteConcept(id: string) {
    await ConceptVersion.deleteMany({ conceptId: id });
    await ImageConcept.deleteOne({ _id: id });
  }
  async nextVersionNumber(conceptId: string) {
    const doc = await ImageConcept.findByIdAndUpdate(conceptId, { $inc: { latestVersionNumber: 1 } }, NEW);
    if (!doc) throw new Error('Concept not found');
    return doc.latestVersionNumber;
  }
  async createVersion(rec: Omit<ConceptVersionRec, 'id' | 'createdAt' | 'updatedAt'>) {
    return norm<ConceptVersionRec>((await ConceptVersion.create(rec)).toObject());
  }
  async getVersion(id: string) {
    return valid(id) ? norm<ConceptVersionRec | null>(await ConceptVersion.findById(id).lean()) : null;
  }
  async listVersions(conceptId: string) {
    return norm<ConceptVersionRec[]>(await ConceptVersion.find({ conceptId }).sort({ number: -1 }).lean());
  }
  async updateVersion(id: string, patch: Partial<ConceptVersionRec>, onlyIf?: ConceptVersionRec['status'][]) {
    const filter: Record<string, unknown> = { _id: id };
    if (onlyIf) filter.status = { $in: onlyIf };
    return norm<ConceptVersionRec | null>(await ConceptVersion.findOneAndUpdate(filter, { $set: cleanPatch(patch) }, NEW));
  }
  async publishVersion(conceptId: string, versionId: string, now: Date) {
    const steps = async (session?: mongoose.ClientSession) => {
      await ConceptVersion.updateMany({ conceptId, status: 'published', _id: { $ne: versionId } }, { $set: { status: 'superseded' } }, { session });
      const v = await ConceptVersion.findOneAndUpdate({ _id: versionId, conceptId, status: { $in: ['draft', 'published'] } }, { $set: { status: 'published', publishedAt: now } }, { ...NEW, session });
      if (!v) throw new Error('Version is no longer publishable');
      await ImageConcept.updateOne({ _id: conceptId }, { $set: { publishedVersionId: versionId } }, { session });
      return v;
    };
    const session = await mongoose.startSession();
    try {
      let result: unknown;
      await session.withTransaction(async () => {
        result = await steps(session);
      });
      return norm<ConceptVersionRec>(result);
    } catch (e) {
      // Standalone MongoDB (no replica set) cannot run transactions. Fall back to ordered writes;
      // demoting first means there is never more than one published version.
      if ((e as { code?: number }).code === 20 || /Transaction numbers are only allowed/.test((e as Error).message)) {
        return norm<ConceptVersionRec>(await steps());
      }
      throw e;
    } finally {
      await session.endSession();
    }
  }
  async unpublishConcept(conceptId: string) {
    await ConceptVersion.updateMany({ conceptId, status: 'published' }, { $set: { status: 'superseded' } });
    await ImageConcept.updateOne({ _id: conceptId }, { $set: { publishedVersionId: null, enabled: false } });
  }
  async listActiveConceptsWithVersions() {
    const concepts = norm<ConceptRec[]>(await ImageConcept.find({ enabled: true, archived: false, publishedVersionId: { $ne: null } }).sort({ name: 1 }).lean());
    const versions = norm<ConceptVersionRec[]>(await ConceptVersion.find({ _id: { $in: concepts.map((c) => c.publishedVersionId) }, status: 'published' }).lean());
    const byId = new Map(versions.map((v) => [v.id, v]));
    return concepts.filter((c) => byId.has(c.publishedVersionId!)).map((concept) => ({ concept, version: byId.get(concept.publishedVersionId!)! }));
  }
  async incrementConceptGenerations(id: string) {
    await ImageConcept.updateOne({ _id: id }, { $inc: { generationCount: 1 } });
  }
  async countJobsForConcept(id: string) {
    return GenerationJob.countDocuments({ conceptId: id });
  }

  // ------------------------------------------------------------ batches & jobs
  async createBatchIfAbsent(rec: Omit<BatchRec, 'id' | 'createdAt' | 'updatedAt'>) {
    try {
      const res = await GenerationBatch.findOneAndUpdate({ dedupeKey: rec.dedupeKey }, { $setOnInsert: rec }, { upsert: true, new: true, lean: true, includeResultMetadata: true });
      return { batch: norm<BatchRec>(res.value), created: !res.lastErrorObject?.updatedExisting };
    } catch (e) {
      if (!isDup(e)) throw e;
      return { batch: norm<BatchRec>(await GenerationBatch.findOne({ dedupeKey: rec.dedupeKey }).lean()), created: false };
    }
  }
  async countDesignRevisions(imageId: string) { return GenerationBatch.countDocuments({ parentImageId: imageId }); }
  async getBatchByKey(key: string) {
    return norm<BatchRec | null>(await GenerationBatch.findOne({ dedupeKey: key }).lean());
  }
  async markBatchInitialized(id: string, now: Date) {
    await GenerationBatch.updateOne({ _id: id, jobsInitializedAt: null }, { $set: { jobsInitializedAt: now } });
  }
  async listUninitializedBatches(uid?: string) {
    return norm<BatchRec[]>(await GenerationBatch.find({ plan: { $exists: true }, jobsInitializedAt: null, ...(uid ? { telegramUserId: uid } : {}) }).sort({ createdAt: 1 }).limit(200).lean());
  }
  async withUserQuota<T>(user: string, work: () => Promise<T>): Promise<T> {
    const token = randomUUID();
    for (let attempt = 0; attempt < 40; attempt++) {
      const now = new Date();
      try {
        await GenerationQuotaLock.findOneAndUpdate({ user, expiresAt: { $lte: now } },
          { $set: { token, expiresAt: new Date(+now + 120_000) } }, { upsert: true });
      } catch (error) {
        if (!isDup(error)) throw error;
        await delay(100);
        continue;
      }
      try {
        return await work();
      } finally {
        await GenerationQuotaLock.deleteOne({ user, token });
      }
    }
    throw new AppError('SERVICE_UNAVAILABLE', 'Generation quota is temporarily busy', { retryable: true });
  }
  async sumPendingEstimates(uid: string) {
    const [result] = await GenerationJob.aggregate<{ total: number }>([
      { $match: { telegramUserId: new mongoose.Types.ObjectId(uid), status: { $in: ['PENDING', 'PROCESSING', 'RETRYING'] } } },
      { $group: { _id: null, total: { $sum: '$estimatedCostUsd' } } },
    ]);
    return result?.total ?? 0;
  }
  async getBatch(id: string) {
    return valid(id) ? norm<BatchRec | null>(await GenerationBatch.findById(id).lean()) : null;
  }
  async listBatches(sessionId: string) {
    return norm<BatchRec[]>(await GenerationBatch.find({ sessionId }).sort({ createdAt: 1 }).lean());
  }
  async markBatchFlag(id: string, flag: 'ackSentAt' | 'summarySentAt', now: Date) {
    const r = await GenerationBatch.updateOne({ _id: id, [flag]: null }, { $set: { [flag]: now } });
    return r.modifiedCount === 1;
  }
  async createJobsIfAbsent(jobs: Array<Omit<JobRec, 'id' | 'createdAt' | 'updatedAt'>>) {
    if (jobs.length === 0) return [];
    try {
      await GenerationJob.insertMany(jobs, { ordered: false });
    } catch (e) {
      const errs = (e as { writeErrors?: Array<{ code?: number; err?: { code?: number } }> }).writeErrors;
      const onlyDuplicates = isDup(e) || (Array.isArray(errs) && errs.every((w) => (w.code ?? w.err?.code) === 11000));
      if (!onlyDuplicates) throw e;
    }
    return norm<JobRec[]>(await GenerationJob.find({ batchId: jobs[0]!.batchId }).sort({ 'concept.conceptName': 1 }).lean());
  }
  async createTestJob(job: Omit<JobRec, 'id' | 'createdAt' | 'updatedAt'>) {
    return norm<JobRec>((await GenerationJob.create(job)).toObject());
  }
  async getJob(id: string) {
    return valid(id) ? norm<JobRec | null>(await GenerationJob.findById(id).lean()) : null;
  }
  async listJobs(f: { batchId?: string; sessionId?: string }) {
    const q: Record<string, unknown> = {};
    if (f.batchId) q.batchId = f.batchId;
    if (f.sessionId) q.sessionId = f.sessionId;
    return norm<JobRec[]>(await GenerationJob.find(q).sort({ createdAt: 1, 'concept.conceptName': 1 }).lean());
  }
  async claimJob(id: string, leaseUntil: Date, now: Date) {
    const doc = await GenerationJob.findOneAndUpdate(
      { _id: id, $or: [{ status: { $in: ['PENDING', 'RETRYING'] } }, { status: 'PROCESSING', $or: [{ leaseExpiresAt: null }, { leaseExpiresAt: { $lt: now } }] }] },
      { $set: { status: 'PROCESSING', leaseExpiresAt: leaseUntil }, $inc: { attempts: 1 } },
      NEW,
    );
    return norm<JobRec | null>(doc);
  }
  async transitionJob(id: string, from: readonly JobStatus[], to: JobStatus, patch: Partial<JobRec> = {}) {
    return norm<JobRec | null>(await GenerationJob.findOneAndUpdate({ _id: id, status: { $in: from } }, { $set: { ...cleanPatch(patch), status: to } }, NEW));
  }
  async updateJob(id: string, patch: Partial<JobRec>) {
    await GenerationJob.updateOne({ _id: id }, { $set: cleanPatch(patch) });
  }
  async countUserJobs(uid: string, f: { statuses?: readonly JobStatus[]; createdSince?: Date }) {
    const q: Record<string, unknown> = { telegramUserId: uid, isTest: false };
    if (f.statuses) q.status = { $in: f.statuses };
    if (f.createdSince) q.createdAt = { $gte: f.createdSince };
    return GenerationJob.countDocuments(q);
  }
  async listStaleJobs(pendingBefore: Date, now: Date, limit: number) {
    return norm<JobRec[]>(
      await GenerationJob.find({
        $or: [
          { status: { $in: ['PENDING', 'RETRYING'] }, updatedAt: { $lt: pendingBefore } },
          { status: 'PROCESSING', leaseExpiresAt: { $ne: null, $lt: now } },
        ],
      }).limit(limit).lean(),
    );
  }

  // ------------------------------------------------------------ images
  async upsertImageForJob(rec: Omit<GeneratedImageRec, 'id' | 'createdAt' | 'updatedAt'>) {
    return norm<GeneratedImageRec>(await GeneratedImage.findOneAndUpdate({ jobId: rec.jobId }, { $set: rec }, { ...NEW, upsert: true }));
  }
  async getImage(id: string) {
    return valid(id) ? norm<GeneratedImageRec | null>(await GeneratedImage.findById(id).lean()) : null;
  }
  async getImageByJob(jobId: string) {
    return norm<GeneratedImageRec | null>(await GeneratedImage.findOne({ jobId }).lean());
  }
  async listImages(f: { sessionId?: string; batchId?: string }) {
    const q: Record<string, unknown> = {};
    if (f.sessionId) q.sessionId = f.sessionId;
    if (f.batchId) q.batchId = f.batchId;
    return norm<GeneratedImageRec[]>(await GeneratedImage.find(q).sort({ createdAt: 1 }).lean());
  }
  async claimDelivery(id: string, leaseUntil: Date, now: Date) {
    const doc = await GeneratedImage.findOneAndUpdate(
      {
        _id: id,
        $or: [
          { 'delivery.status': 'PENDING' },
          { 'delivery.status': 'FAILED', 'delivery.attempts': { $lt: 5 } },
          { 'delivery.status': 'SENDING', 'delivery.leaseExpiresAt': { $lt: now } },
        ],
      },
      { $set: { 'delivery.status': 'SENDING', 'delivery.leaseExpiresAt': leaseUntil }, $inc: { 'delivery.attempts': 1 } },
      NEW,
    );
    return norm<GeneratedImageRec | null>(doc);
  }
  async updateDelivery(id: string, patch: Partial<GeneratedImageRec['delivery']>) {
    const set = Object.fromEntries(Object.entries(patch).map(([k, v]) => [`delivery.${k}`, v]));
    await GeneratedImage.updateOne({ _id: id }, { $set: set });
  }
  async listStaleDeliveries(before: Date, now: Date, maxAttempts: number, limit: number) {
    return norm<GeneratedImageRec[]>(
      await GeneratedImage.find({
        isTest: false,
        $or: [
          { 'delivery.status': 'PENDING', updatedAt: { $lt: before } },
          { 'delivery.status': 'FAILED', 'delivery.attempts': { $lt: maxAttempts }, updatedAt: { $lt: before } },
          { 'delivery.status': 'SENDING', 'delivery.leaseExpiresAt': { $lt: now } },
        ],
      }).limit(limit).lean(),
    );
  }

  // ------------------------------------------------------------ usage
  async recordUsage(rec: Omit<UsageEventRec, 'id' | 'createdAt'>, now: Date) {
    try {
      await UsageEvent.updateOne({ idempotencyKey: rec.idempotencyKey }, { $setOnInsert: { ...rec, createdAt: now } }, { upsert: true, timestamps: false });
    } catch (e) {
      if (!isDup(e)) throw e;
    }
  }
  async sumUserCost(uid: string, since: Date) {
    const [r] = await UsageEvent.aggregate<{ total: number }>([
      { $match: { telegramUserId: new mongoose.Types.ObjectId(uid), createdAt: { $gte: since } } },
      { $group: { _id: null, total: { $sum: { $ifNull: ['$costActual', { $ifNull: ['$costEstimated', 0] }] } } } },
    ]);
    return r?.total ?? 0;
  }
  async sumJobCost(jobId: string) {
    const [r] = await UsageEvent.aggregate<{ total: number; priced: number }>([
      { $match: { jobId: new mongoose.Types.ObjectId(jobId) } },
      { $group: { _id: null, total: { $sum: { $ifNull: ['$costActual', { $ifNull: ['$costEstimated', 0] }] } }, priced: { $sum: { $cond: [{ $or: [{ $ne: ['$costActual', null] }, { $ne: ['$costEstimated', null] }] }, 1, 0] } } } },
    ]);
    return r && r.priced > 0 ? r.total : null;
  }

  // ------------------------------------------------------------ settings
  private async aiDoc() {
    return AiSettings.findOneAndUpdate(
      { key: 'global' },
      { $setOnInsert: { roles: { analysis: null, transcription: null, image: null }, engine: DEFAULT_ENGINE_SETTINGS, pricing: Object.entries(DEFAULT_PRICING).map(([model, pricing]) => ({ model, pricing })) } },
      { ...NEW, upsert: true },
    );
  }
  private aiRec(doc: { roles: unknown; engine: unknown; routing?: AiSettingsRec['routing']; pricing: Array<{ model?: string | null; pricing?: unknown }>; updatedAt?: Date }): AiSettingsRec {
    return {
      roles: doc.roles as AiSettingsRec['roles'],
      engine: { ...DEFAULT_ENGINE_SETTINGS, ...(doc.engine as object) },
      routing: doc.routing,
      pricing: Object.fromEntries(doc.pricing.filter((p) => p.model).map((p) => [p.model!, p.pricing as ModelPricing])),
      updatedAt: doc.updatedAt ?? new Date(),
    };
  }
  async getAiSettings() {
    return this.aiRec(norm(await AiSettings.findOne({ key: 'global' }).lean() ?? await this.aiDoc()));
  }
  async saveAiSettings(patch: Partial<Omit<AiSettingsRec, 'updatedAt'>>) {
    await this.aiDoc();
    const set: Record<string, unknown> = {};
    if (patch.roles) set.roles = patch.roles;
    if (patch.engine) set.engine = patch.engine;
    if (patch.routing) set.routing = patch.routing;
    if (patch.pricing) set.pricing = Object.entries(patch.pricing).map(([model, pricing]) => ({ model, pricing }));
    return this.aiRec(norm(await AiSettings.findOneAndUpdate({ key: 'global' }, { $set: set }, NEW)));
  }
  async setModelPricing(model: string, pricing: ModelPricing | null) {
    const current = await this.getAiSettings();
    const next = { ...current.pricing };
    if (pricing) next[model] = pricing;
    else delete next[model];
    return this.saveAiSettings({ pricing: next });
  }
  private async botDoc() {
    return BotSettings.findOneAndUpdate({ key: 'global' }, { $setOnInsert: { config: { ...DEFAULT_BOT_CONFIG, newUserPolicy: 'invitation_only' }, limits: DEFAULT_LIMITS, generation: DEFAULT_GENERATION } }, { ...NEW, upsert: true });
  }
  private botRec(d: Record<string, unknown>): BotSettingsRec {
    return {
      generation: d.generation as BotSettingsRec['generation'],
      config: { ...DEFAULT_BOT_CONFIG, ...(d.config as object) },
      limits: { ...DEFAULT_LIMITS, dailyGenerationQuota: 50, ...(d.limits as object) },
      lastUpdateAt: (d.lastUpdateAt as Date | null) ?? null,
      recentDeliveryFailures: (d.recentDeliveryFailures as BotSettingsRec['recentDeliveryFailures']) ?? [],
      updatedAt: (d.updatedAt as Date) ?? new Date(),
    };
  }
  async getBotSettings() {
    return this.botRec(norm(await BotSettings.findOne({ key: 'global' }).lean() ?? await this.botDoc()));
  }
  async saveBotSettings(patch: Partial<Omit<BotSettingsRec, 'updatedAt'>>) {
    await this.botDoc();
    return this.botRec(norm(await BotSettings.findOneAndUpdate({ key: 'global' }, { $set: cleanPatch(patch) }, NEW)));
  }
  async noteTelegramActivity(now: Date) {
    await BotSettings.updateOne({ key: 'global' }, { $set: { lastUpdateAt: now } });
  }
  async noteDeliveryFailure(e: { at: Date; chatId: number; error: string }) {
    await BotSettings.updateOne({ key: 'global' }, { $push: { recentDeliveryFailures: { $each: [e], $position: 0, $slice: 20 } } });
  }

  // ------------------------------------------------------------ providers (secrets never leave this class unencrypted except via getProviderSecret)
  private pub(d: unknown): ProviderConfigRec {
    const r = norm<ProviderConfigRec & { apiKeyEnc?: string }>(d);
    const { apiKeyEnc: _drop, ...rest } = r;
    return { ...rest, hasApiKey: !!r.apiKeyLast4, rateLimitPerMinute: r.rateLimitPerMinute ?? null };
  }
  async listProviders() {
    return (await AIProviderConfig.find().sort({ createdAt: 1 }).lean()).map((d) => this.pub(d));
  }
  async getProvider(id: string) {
    if (!valid(id)) return null;
    const d = await AIProviderConfig.findById(id).lean();
    return d ? this.pub(d) : null;
  }
  async getProviderSecret(id: string) {
    if (!valid(id)) return null;
    const d = await AIProviderConfig.findById(id).select('+apiKeyEnc').lean();
    return d?.apiKeyEnc ? this.secrets.decrypt(d.apiKeyEnc) : null;
  }
  async createProvider(rec: Omit<ProviderConfigRec, 'id' | 'createdAt' | 'updatedAt' | 'hasApiKey' | 'apiKeyLast4' | 'lastTest'>, apiKey: string | null) {
    const d = await AIProviderConfig.create({ ...rec, apiKeyEnc: apiKey ? this.secrets.encrypt(apiKey) : null, apiKeyLast4: apiKey ? apiKey.slice(-4) : null });
    return this.pub(d.toObject());
  }
  async updateProvider(id: string, patch: Partial<Pick<ProviderConfigRec, 'name' | 'enabled' | 'baseUrl' | 'organization' | 'rateLimitPerMinute' | 'lastTest'>>, apiKey?: string) {
    const set: Record<string, unknown> = { ...patch };
    if (apiKey) {
      set.apiKeyEnc = this.secrets.encrypt(apiKey);
      set.apiKeyLast4 = apiKey.slice(-4);
    }
    const d = await AIProviderConfig.findByIdAndUpdate(id, { $set: set }, NEW);
    return d ? this.pub(d) : null;
  }
  async deleteProvider(id: string) {
    await AIProviderConfig.deleteOne({ _id: id });
  }

  async audit(entry: AuditEntry, _now: Date) {
    await AuditLog.create({ ...entry, details: entry.details ?? {} });
  }
}
