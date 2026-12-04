import {
  DEFAULT_BOT_CONFIG,
  DEFAULT_ENGINE_SETTINGS,
  DEFAULT_LIMITS,
  DEFAULT_PRICING,
  type JobStatus,
  type ModelPricing,
  type SessionStatus,
} from '../../src/shared';
import type { Store } from '../../src/core/ports';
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
  TelegramProfile,
  TelegramUserRec,
  TelegramUserStatus,
  UsageEventRec,
} from '../../src/core/records';

let counter = 0;
const oid = () => (Date.now().toString(16).padStart(12, '0') + (++counter).toString(16).padStart(12, '0')).slice(-24);
const clone = <T>(v: T): T => structuredClone(v);

/**
 * In-memory Store for tests. Mirrors the uniqueness constraints and conditional-write semantics
 * of the MongoDB implementation (all methods are synchronous internally, hence atomic).
 */
export class MemoryStore implements Store {
  private quotaLocks = new Map<string, Promise<void>>();
  users = new Map<string, TelegramUserRec>();
  updates = new Map<number | string, { status: 'PROCESSING' | 'PROCESSED' | 'FAILED'; error: string | null }>();
  sessions = new Map<string, SessionRec>();
  inputs = new Map<string, SessionInputRec>();
  concepts = new Map<string, ConceptRec>();
  versions = new Map<string, ConceptVersionRec>();
  batches = new Map<string, BatchRec>();
  jobs = new Map<string, JobRec>();
  images = new Map<string, GeneratedImageRec>();
  usage = new Map<string, UsageEventRec>();
  providers = new Map<string, ProviderConfigRec & { apiKey: string | null }>();
  auditLog: Array<AuditEntry & { at: Date }> = [];
  ai: AiSettingsRec = { roles: { analysis: null, transcription: null, image: null }, engine: { ...DEFAULT_ENGINE_SETTINGS }, pricing: { ...DEFAULT_PRICING }, updatedAt: new Date() };
  bot: BotSettingsRec = { config: { ...DEFAULT_BOT_CONFIG }, limits: { ...DEFAULT_LIMITS }, lastUpdateAt: null, recentDeliveryFailures: [], updatedAt: new Date() };

  private stamp<T extends { createdAt: Date; updatedAt: Date }>(rec: Omit<T, 'id' | 'createdAt' | 'updatedAt'>): T {
    const now = new Date();
    return { ...(clone(rec) as object), id: oid(), createdAt: now, updatedAt: now } as unknown as T;
  }

  // --- Telegram
  async upsertTelegramUser(p: TelegramProfile, statusIfNew: TelegramUserStatus, now: Date) {
    const existing = [...this.users.values()].find((u) => u.telegramId === p.telegramId);
    if (existing) {
      Object.assign(existing, { username: p.username, displayName: p.displayName, chatId: p.chatId, languageCode: p.languageCode, lastActivityAt: now, updatedAt: now });
      return clone(existing);
    }
    const u: TelegramUserRec = { id: oid(), ...p, status: statusIfNew, lastActivityAt: now, createdAt: now, updatedAt: now };
    this.users.set(u.id, u);
    return clone(u);
  }
  registrations = new Map<string, { tokenHash: string; keyHash: string; displayName: string; limitOverride: import('../../src/shared').LimitOverride; expiresAt: Date; status: 'pending' | 'redeemed' | 'cancelled' }>();
  async findTelegramUser(telegramId: number) {
    const user = [...this.users.values()].find((u) => u.telegramId === telegramId);
    return user ? clone(user) : null;
  }
  async activatePendingTelegramUser(id: string) {
    const user = this.users.get(id);
    if (user?.status !== 'pending') return null;
    user.status = 'active';
    user.awaitingAuthorizationKey = false;
    return clone(user);
  }
  async setAwaitingAuthorizationKey(id: string, value: boolean) {
    const user = this.users.get(id);
    if (user?.status === 'pending') user.awaitingAuthorizationKey = value;
  }
  async redeemRegistration(hash: string, kind: 'token' | 'key', profile: TelegramProfile, now: Date) {
    const existing = [...this.users.values()].find((u) => u.telegramId === profile.telegramId);
    const registration = [...this.registrations.values()].find((r) => r[kind === 'key' ? 'keyHash' : 'tokenHash'] === hash);
    if (!registration || registration.status !== 'pending' || registration.expiresAt <= now || (existing && existing.status !== 'pending')) return null;
    registration.status = 'redeemed';
    const result = this.upsertTelegramUser(profile, 'pending', now);
    const user = [...this.users.values()].find((u) => u.telegramId === profile.telegramId)!;
    Object.assign(user, { adminDisplayName: registration.displayName, limitOverride: registration.limitOverride, status: 'active', registeredAt: now, awaitingAuthorizationKey: false });
    await result;
    return clone(user);
  }
  async getTelegramUser(id: string) { return this.users.has(id) ? clone(this.users.get(id)!) : null; }
  async setTelegramUserStatus(id: string, status: TelegramUserStatus) {
    const u = this.users.get(id);
    if (!u) return null;
    u.status = status;
    return clone(u);
  }
  async claimTelegramUpdate(updateId: number | string) {
    const u = this.updates.get(updateId);
    if (!u) { this.updates.set(updateId, { status: 'PROCESSING', error: null }); return 'claimed' as const; }
    if (u.status === 'FAILED') { u.status = 'PROCESSING'; return 'claimed' as const; }
    return 'duplicate' as const;
  }
  async completeTelegramUpdate(updateId: number | string, ok: boolean, error: string | null) {
    this.updates.set(updateId, { status: ok ? 'PROCESSED' : 'FAILED', error });
  }

  // --- Sessions
  async createSession(d: Parameters<Store['createSession']>[0]) {
    if ([...this.sessions.values()].some((s) => s.telegramUserId === d.telegramUserId && s.status === 'COLLECTING')) return null;
    const s: SessionRec = {
      id: oid(), telegramUserId: d.telegramUserId, chatId: d.chatId, status: 'COLLECTING', inputCount: 0, finalInputCount: null,
      telegramNamespace: d.telegramNamespace, requestedService: d.requestedService, requestedConceptId: d.requestedConceptId, revisionOf: d.revisionOf, variation: d.variation, locale: d.locale,
      analysisAttempt: 1, analysisLeaseUntil: null, analysis: null, clarification: null, failureReason: null, startedAt: d.now,
      finalizedAt: null, completedAt: null, cancelledAt: null, durationMs: null, attachmentsPurgedAt: null, createdAt: d.now, updatedAt: d.now,
    };
    this.sessions.set(s.id, s);
    return clone(s);
  }
  async getSession(id: string) { return this.sessions.has(id) ? clone(this.sessions.get(id)!) : null; }
  private userSessions(uid: string) { return [...this.sessions.values()].filter((s) => s.telegramUserId === uid).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id)); }
  async findSessionByStatus(uid: string, statuses: readonly SessionStatus[]) { const s = this.userSessions(uid).find((x) => statuses.includes(x.status)); return s ? clone(s) : null; }
  async findLatestSession(uid: string) { const s = this.userSessions(uid)[0]; return s ? clone(s) : null; }
  async countSessions(uid: string, statuses: readonly SessionStatus[]) { return this.userSessions(uid).filter((s) => statuses.includes(s.status)).length; }
  async listSessionsForUser(uid: string, statuses: readonly SessionStatus[], skip: number, limit: number) {
    const all = this.userSessions(uid).filter((s) => statuses.includes(s.status));
    return { items: all.slice(skip, skip + limit).map(clone), total: all.length };
  }
  async reserveInputSlot(sessionId: string, allowed: SessionStatus, max: number) {
    const s = this.sessions.get(sessionId);
    if (!s || s.status !== allowed) return { ok: false as const, reason: 'not_allowed' as const };
    if (s.inputCount >= max) return { ok: false as const, reason: 'limit' as const };
    s.inputCount += 1;
    s.updatedAt = new Date();
    return { ok: true as const, seq: s.inputCount };
  }
  async finalizeSession(id: string, now: Date) {
    const s = this.sessions.get(id);
    if (!s || s.status !== 'COLLECTING' || (s.inputCount === 0 && !s.variation)) return null;
    Object.assign(s, { status: 'FINALIZING', finalInputCount: s.inputCount, finalizedAt: now, updatedAt: now });
    return clone(s);
  }
  async transitionSession(id: string, from: readonly SessionStatus[], to: SessionStatus, patch: Partial<SessionRec> = {}) {
    const s = this.sessions.get(id);
    if (!s || !from.includes(s.status)) return null;
    Object.assign(s, clone(patch), { status: to, updatedAt: new Date() });
    return clone(s);
  }
  async claimAnalysis(id: string, leaseUntil: Date, now: Date) {
    const s = this.sessions.get(id);
    if (!s || !['FINALIZING', 'ANALYZING'].includes(s.status)) return null;
    if (s.analysisLeaseUntil && s.analysisLeaseUntil > now) return null;
    Object.assign(s, { status: 'ANALYZING', analysisLeaseUntil: leaseUntil, updatedAt: now });
    return clone(s);
  }
  async updateSession(id: string, patch: Partial<SessionRec>) {
    const s = this.sessions.get(id);
    if (!s) return null;
    Object.assign(s, clone(patch), { updatedAt: new Date() });
    return clone(s);
  }
  async listStaleSessions(statuses: readonly SessionStatus[], olderThan: Date, field: 'finalizedAt' | 'updatedAt' | 'analysisLeaseUntil', limit: number) {
    return [...this.sessions.values()].filter((s) => statuses.includes(s.status) && s[field] && s[field]! < olderThan).slice(0, limit).map(clone);
  }
  async listPurgeableSessions(before: Date, limit: number) {
    return [...this.sessions.values()].filter((s) => s.status === 'CANCELLED' && !s.attachmentsPurgedAt && s.cancelledAt && s.cancelledAt < before).slice(0, limit).map(clone);
  }

  // --- Inputs
  async addInput(rec: Omit<SessionInputRec, 'id' | 'createdAt' | 'updatedAt'>) {
    const r = { ...clone(rec), id: oid(), createdAt: new Date() } as SessionInputRec;
    this.inputs.set(r.id, r);
    return clone(r);
  }
  async listInputs(sessionId: string) {
    return [...this.inputs.values()]
      .filter((i) => i.sessionId === sessionId)
      .sort((a, b) => a.telegramDate.getTime() - b.telegramDate.getTime() || a.telegramMessageId - b.telegramMessageId)
      .map(clone);
  }
  async getInput(id: string) { return this.inputs.has(id) ? clone(this.inputs.get(id)!) : null; }
  async updateInput(id: string, patch: Partial<SessionInputRec>) { const i = this.inputs.get(id); if (i) Object.assign(i, clone(patch)); }

  // --- Concepts
  async createConcept(rec: Omit<ConceptRec, 'id' | 'createdAt' | 'updatedAt'>) { const c = this.stamp<ConceptRec>(rec); this.concepts.set(c.id, c); return clone(c); }
  async getConcept(id: string) { return this.concepts.has(id) ? clone(this.concepts.get(id)!) : null; }
  async listConcepts(o: { includeArchived: boolean }) { return [...this.concepts.values()].filter((c) => o.includeArchived || !c.archived).sort((a, b) => a.name.localeCompare(b.name)).map(clone); }
  async updateConcept(id: string, patch: Partial<ConceptRec>) { const c = this.concepts.get(id); if (!c) return null; Object.assign(c, clone(patch), { updatedAt: new Date() }); return clone(c); }
  async deleteConcept(id: string) { this.concepts.delete(id); for (const [k, v] of this.versions) if (v.conceptId === id) this.versions.delete(k); }
  async nextVersionNumber(conceptId: string) { const c = this.concepts.get(conceptId)!; c.latestVersionNumber += 1; return c.latestVersionNumber; }
  async createVersion(rec: Omit<ConceptVersionRec, 'id' | 'createdAt' | 'updatedAt'>) { const v = this.stamp<ConceptVersionRec>(rec); this.versions.set(v.id, v); return clone(v); }
  async getVersion(id: string) { return this.versions.has(id) ? clone(this.versions.get(id)!) : null; }
  async listVersions(conceptId: string) { return [...this.versions.values()].filter((v) => v.conceptId === conceptId).sort((a, b) => b.number - a.number).map(clone); }
  async updateVersion(id: string, patch: Partial<ConceptVersionRec>, onlyIf?: ConceptVersionRec['status'][]) {
    const v = this.versions.get(id);
    if (!v || (onlyIf && !onlyIf.includes(v.status))) return null;
    Object.assign(v, clone(patch), { updatedAt: new Date() });
    return clone(v);
  }
  async publishVersion(conceptId: string, versionId: string, now: Date) {
    for (const v of this.versions.values()) if (v.conceptId === conceptId && v.status === 'published') v.status = 'superseded';
    const v = this.versions.get(versionId)!;
    Object.assign(v, { status: 'published', publishedAt: now, updatedAt: now });
    Object.assign(this.concepts.get(conceptId)!, { publishedVersionId: versionId, updatedAt: now });
    return clone(v);
  }
  async unpublishConcept(conceptId: string) {
    for (const v of this.versions.values()) if (v.conceptId === conceptId && v.status === 'published') v.status = 'superseded';
    Object.assign(this.concepts.get(conceptId)!, { publishedVersionId: null, enabled: false, updatedAt: new Date() });
  }
  async listActiveConceptsWithVersions() {
    return [...this.concepts.values()]
      .filter((c) => c.enabled && !c.archived && c.publishedVersionId && this.versions.get(c.publishedVersionId)?.status === 'published')
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((c) => ({ concept: clone(c), version: clone(this.versions.get(c.publishedVersionId!)!) }));
  }
  async incrementConceptGenerations(id: string) { const c = this.concepts.get(id); if (c) c.generationCount += 1; }
  async countJobsForConcept(id: string) { return [...this.jobs.values()].filter((j) => j.conceptId === id).length; }

  // --- Batches & jobs
  async createBatchIfAbsent(rec: Omit<BatchRec, 'id' | 'createdAt' | 'updatedAt'>) {
    const existing = [...this.batches.values()].find((b) => b.dedupeKey === rec.dedupeKey);
    if (existing) return { batch: clone(existing), created: false };
    const b = this.stamp<BatchRec>(rec);
    this.batches.set(b.id, b);
    return { batch: clone(b), created: true };
  }
  async countDesignRevisions(imageId: string) { return [...this.batches.values()].filter((batch) => batch.parentImageId === imageId).length; }
  async getBatchByKey(key: string) { return clone([...this.batches.values()].find((batch) => batch.dedupeKey === key) ?? null); }
  async markBatchInitialized(id: string, now: Date) { const batch = this.batches.get(id); if (batch) batch.jobsInitializedAt ??= now; }
  async listUninitializedBatches(uid?: string) { return clone([...this.batches.values()].filter((batch) => batch.plan && !batch.jobsInitializedAt && (!uid || batch.telegramUserId === uid))); }
  async withUserQuota<T>(uid: string, work: () => Promise<T>): Promise<T> {
    const previous = this.quotaLocks.get(uid);
    let resolve!: () => void;
    const next = new Promise<void>((done) => { resolve = done; });
    this.quotaLocks.set(uid, next);
    await previous;
    try { return await work(); }
    finally {
      resolve();
      if (this.quotaLocks.get(uid) === next) this.quotaLocks.delete(uid);
    }
  }
  async sumPendingEstimates(uid: string) {
    return [...this.jobs.values()].filter((job) => job.telegramUserId === uid && ['PENDING', 'PROCESSING', 'RETRYING'].includes(job.status)).reduce((total, job) => total + (job.estimatedCostUsd ?? 0), 0);
  }
  async getBatch(id: string) { return this.batches.has(id) ? clone(this.batches.get(id)!) : null; }
  async listBatches(sessionId: string) { return [...this.batches.values()].filter((b) => b.sessionId === sessionId).map(clone); }
  async markBatchFlag(id: string, flag: 'ackSentAt' | 'summarySentAt', now: Date) {
    const b = this.batches.get(id);
    if (!b || b[flag]) return false;
    b[flag] = now;
    return true;
  }
  async createJobsIfAbsent(jobs: Array<Omit<JobRec, 'id' | 'createdAt' | 'updatedAt'>>) {
    for (const j of jobs) {
      if ([...this.jobs.values()].some((x) => !x.isTest && x.batchId === j.batchId && x.conceptId === j.conceptId)) continue;
      const r = this.stamp<JobRec>(j);
      this.jobs.set(r.id, r);
    }
    const batchId = jobs[0]?.batchId;
    return [...this.jobs.values()].filter((x) => x.batchId === batchId).map(clone);
  }
  async createTestJob(job: Omit<JobRec, 'id' | 'createdAt' | 'updatedAt'>) { const r = this.stamp<JobRec>(job); this.jobs.set(r.id, r); return clone(r); }
  async getJob(id: string) { return this.jobs.has(id) ? clone(this.jobs.get(id)!) : null; }
  async listJobs(f: { batchId?: string; sessionId?: string }) {
    return [...this.jobs.values()].filter((j) => (!f.batchId || j.batchId === f.batchId) && (!f.sessionId || j.sessionId === f.sessionId)).map(clone);
  }
  async claimJob(id: string, leaseUntil: Date, now: Date) {
    const j = this.jobs.get(id);
    if (!j) return null;
    const claimable = j.status === 'PENDING' || j.status === 'RETRYING' || (j.status === 'PROCESSING' && (!j.leaseExpiresAt || j.leaseExpiresAt < now));
    if (!claimable) return null;
    Object.assign(j, { status: 'PROCESSING', leaseExpiresAt: leaseUntil, attempts: j.attempts + 1, updatedAt: now });
    return clone(j);
  }
  async transitionJob(id: string, from: readonly JobStatus[], to: JobStatus, patch: Partial<JobRec> = {}) {
    const j = this.jobs.get(id);
    if (!j || !from.includes(j.status)) return null;
    Object.assign(j, clone(patch), { status: to, updatedAt: new Date() });
    return clone(j);
  }
  async updateJob(id: string, patch: Partial<JobRec>) { const j = this.jobs.get(id); if (j) Object.assign(j, clone(patch), { updatedAt: new Date() }); }
  async countUserJobs(uid: string, f: { statuses?: readonly JobStatus[]; createdSince?: Date }) {
    return [...this.jobs.values()].filter((j) => j.telegramUserId === uid && !j.isTest && (!f.statuses || f.statuses.includes(j.status)) && (!f.createdSince || j.createdAt >= f.createdSince)).length;
  }
  async listStaleJobs(pendingBefore: Date, now: Date, limit: number) {
    return [...this.jobs.values()]
      .filter((j) => ((j.status === 'PENDING' || j.status === 'RETRYING') && j.updatedAt < pendingBefore) || (j.status === 'PROCESSING' && j.leaseExpiresAt !== null && j.leaseExpiresAt < now))
      .slice(0, limit).map(clone);
  }

  // --- Images
  async upsertImageForJob(rec: Omit<GeneratedImageRec, 'id' | 'createdAt' | 'updatedAt'>) {
    const existing = [...this.images.values()].find((i) => i.jobId === rec.jobId);
    if (existing) { Object.assign(existing, clone(rec), { updatedAt: new Date() }); return clone(existing); }
    const r = this.stamp<GeneratedImageRec>(rec);
    this.images.set(r.id, r);
    return clone(r);
  }
  async getImage(id: string) { return this.images.has(id) ? clone(this.images.get(id)!) : null; }
  async getImageByJob(jobId: string) { const i = [...this.images.values()].find((x) => x.jobId === jobId); return i ? clone(i) : null; }
  async listImages(f: { sessionId?: string; batchId?: string }) {
    return [...this.images.values()].filter((i) => (!f.sessionId || i.sessionId === f.sessionId) && (!f.batchId || i.batchId === f.batchId)).map(clone);
  }
  async claimDelivery(id: string, leaseUntil: Date, now: Date) {
    const i = this.images.get(id);
    if (!i) return null;
    const d = i.delivery;
    const claimable = d.status === 'PENDING' || (d.status === 'FAILED' && d.attempts < 5) || (d.status === 'SENDING' && (!d.leaseExpiresAt || d.leaseExpiresAt < now));
    if (!claimable) return null;
    Object.assign(d, { status: 'SENDING', leaseExpiresAt: leaseUntil, attempts: d.attempts + 1 });
    i.updatedAt = now;
    return clone(i);
  }
  async updateDelivery(id: string, patch: Partial<GeneratedImageRec['delivery']>) {
    const i = this.images.get(id);
    if (i) { Object.assign(i.delivery, clone(patch)); i.updatedAt = new Date(); }
  }
  async listStaleDeliveries(before: Date, now: Date, maxAttempts: number, limit: number) {
    return [...this.images.values()].filter((i) => {
      const d = i.delivery;
      return ((d.status === 'PENDING' || (d.status === 'FAILED' && d.attempts < maxAttempts)) && i.updatedAt < before) || (d.status === 'SENDING' && d.leaseExpiresAt !== null && d.leaseExpiresAt < now);
    }).slice(0, limit).map(clone);
  }

  // --- Usage
  async recordUsage(rec: Omit<UsageEventRec, 'id' | 'createdAt'>, now: Date) {
    if (this.usage.has(rec.idempotencyKey)) return;
    this.usage.set(rec.idempotencyKey, { ...clone(rec), id: oid(), createdAt: now });
  }
  async sumUserCost(uid: string, since: Date) {
    return [...this.usage.values()].filter((u) => u.telegramUserId === uid && u.createdAt >= since).reduce((s, u) => s + (u.costActual ?? u.costEstimated ?? 0), 0);
  }
  async sumJobCost(jobId: string) {
    const evs = [...this.usage.values()].filter((u) => u.jobId === jobId && (u.costActual ?? u.costEstimated) !== null);
    return evs.length ? evs.reduce((s, u) => s + (u.costActual ?? u.costEstimated ?? 0), 0) : null;
  }

  // --- Settings & providers
  async getAiSettings() { return clone(this.ai); }
  async saveAiSettings(patch: Partial<Omit<AiSettingsRec, 'updatedAt'>>) { Object.assign(this.ai, clone(patch), { updatedAt: new Date() }); return clone(this.ai); }
  async setModelPricing(model: string, pricing: ModelPricing | null) {
    if (pricing) this.ai.pricing[model] = clone(pricing); else delete this.ai.pricing[model];
    return clone(this.ai);
  }
  async getBotSettings() { return clone(this.bot); }
  async saveBotSettings(patch: Partial<Omit<BotSettingsRec, 'updatedAt'>>) { Object.assign(this.bot, clone(patch), { updatedAt: new Date() }); return clone(this.bot); }
  async noteTelegramActivity(now: Date) { this.bot.lastUpdateAt = now; }
  async noteDeliveryFailure(e: { at: Date; chatId: number; error: string }) { this.bot.recentDeliveryFailures = [e, ...this.bot.recentDeliveryFailures].slice(0, 20); }
  private publicProvider(p: ProviderConfigRec & { apiKey: string | null }): ProviderConfigRec {
    const { apiKey, ...rest } = clone(p);
    return { ...rest, hasApiKey: !!apiKey, apiKeyLast4: apiKey ? apiKey.slice(-4) : null };
  }
  async listProviders() { return [...this.providers.values()].map((p) => this.publicProvider(p)); }
  async getProvider(id: string) { const p = this.providers.get(id); return p ? this.publicProvider(p) : null; }
  async getProviderSecret(id: string) { return this.providers.get(id)?.apiKey ?? null; }
  async createProvider(rec: Omit<ProviderConfigRec, 'id' | 'createdAt' | 'updatedAt' | 'hasApiKey' | 'apiKeyLast4' | 'lastTest'>, apiKey: string | null) {
    const now = new Date();
    const p = { ...clone(rec), id: oid(), apiKey, hasApiKey: !!apiKey, apiKeyLast4: null, lastTest: null, createdAt: now, updatedAt: now };
    this.providers.set(p.id, p);
    return this.publicProvider(p);
  }
  async updateProvider(id: string, patch: Partial<Pick<ProviderConfigRec, 'name' | 'enabled' | 'baseUrl' | 'organization' | 'rateLimitPerMinute' | 'lastTest'>>, apiKey?: string) {
    const p = this.providers.get(id);
    if (!p) return null;
    Object.assign(p, clone(patch), apiKey ? { apiKey } : {}, { updatedAt: new Date() });
    return this.publicProvider(p);
  }
  async deleteProvider(id: string) { this.providers.delete(id); }
  async audit(entry: AuditEntry, now: Date) { this.auditLog.push({ ...entry, at: now }); }
}
