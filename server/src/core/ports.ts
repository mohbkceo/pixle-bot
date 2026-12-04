import type { DesignLocale, ServiceCategory, JobStatus, ModelPricing, SessionStatus } from '../shared';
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
  StoredAsset,
  TelegramProfile,
  TelegramUserRec,
  TelegramUserStatus,
  UsageEventRec,
} from './records';

type New<T> = Omit<T, 'id' | 'createdAt' | 'updatedAt'>;

/**
 * Persistence port. Implemented by MongoStore (production, src/database) and MemoryStore (tests/support).
 * Methods that change state concurrently are specified as ATOMIC and must be implemented with a
 * single conditional write (or a transaction) so duplicate deliveries and races are safe.
 */
export interface Store {
  // --- Telegram users & updates
  upsertTelegramUser(profile: TelegramProfile, statusIfNew: TelegramUserStatus, now: Date): Promise<TelegramUserRec>;
  findTelegramUser(telegramId: number): Promise<TelegramUserRec | null>;
  activatePendingTelegramUser(id: string): Promise<TelegramUserRec | null>;
  setAwaitingAuthorizationKey(id: string, value: boolean): Promise<void>;
  redeemRegistration(hash: string, kind: 'token' | 'key', profile: TelegramProfile, now: Date): Promise<TelegramUserRec | null>;
  getTelegramUser(id: string): Promise<TelegramUserRec | null>;
  setTelegramUserStatus(id: string, status: TelegramUserStatus): Promise<TelegramUserRec | null>;
  /** ATOMIC. 'claimed' when this caller should process the update; 'duplicate' otherwise. Failed updates may be re-claimed. */
  claimTelegramUpdate(updateId: number | string, payloadType: string, now: Date): Promise<'claimed' | 'duplicate'>;
  completeTelegramUpdate(updateId: number | string, ok: boolean, error: string | null): Promise<void>;

  // --- Sessions
  /** ATOMIC. Returns null if the user already has a COLLECTING session (unique constraint). */
  createSession(data: { telegramUserId: string; chatId: number; now: Date; telegramNamespace?: string; requestedService?: ServiceCategory; requestedConceptId?: string; revisionOf?: string; variation?: boolean; locale?: DesignLocale }): Promise<SessionRec | null>;
  getSession(id: string): Promise<SessionRec | null>;
  findSessionByStatus(telegramUserId: string, statuses: readonly SessionStatus[]): Promise<SessionRec | null>;
  findLatestSession(telegramUserId: string): Promise<SessionRec | null>;
  countSessions(telegramUserId: string, statuses: readonly SessionStatus[]): Promise<number>;
  listSessionsForUser(telegramUserId: string, statuses: readonly SessionStatus[], skip: number, limit: number): Promise<{ items: SessionRec[]; total: number }>;
  /** ATOMIC. Increments inputCount iff status is `allowed` and inputCount < max. */
  reserveInputSlot(sessionId: string, allowed: SessionStatus, max: number): Promise<{ ok: true; seq: number } | { ok: false; reason: 'not_allowed' | 'limit' }>;
  /** ATOMIC. COLLECTING -> FINALIZING, freezing finalInputCount = inputCount. */
  finalizeSession(sessionId: string, now: Date): Promise<SessionRec | null>;
  /** ATOMIC conditional status change. Returns null when the session was not in one of `from`. */
  transitionSession(id: string, from: readonly SessionStatus[], to: SessionStatus, patch?: Partial<SessionRec>): Promise<SessionRec | null>;
  /** ATOMIC. Claims the analysis step: status in [FINALIZING, ANALYZING] and lease free. Sets status ANALYZING. */
  claimAnalysis(sessionId: string, leaseUntil: Date, now: Date): Promise<SessionRec | null>;
  updateSession(id: string, patch: Partial<SessionRec>): Promise<SessionRec | null>;
  listStaleSessions(statuses: readonly SessionStatus[], olderThan: Date, field: 'finalizedAt' | 'updatedAt' | 'analysisLeaseUntil', limit: number): Promise<SessionRec[]>;
  listPurgeableSessions(cancelledBefore: Date, limit: number): Promise<SessionRec[]>;

  // --- Inputs
  addInput(rec: New<SessionInputRec>): Promise<SessionInputRec>;
  listInputs(sessionId: string): Promise<SessionInputRec[]>;
  getInput(id: string): Promise<SessionInputRec | null>;
  updateInput(id: string, patch: Partial<SessionInputRec>): Promise<void>;

  // --- Concepts & versions
  createConcept(rec: New<ConceptRec>): Promise<ConceptRec>;
  getConcept(id: string): Promise<ConceptRec | null>;
  listConcepts(opts: { includeArchived: boolean }): Promise<ConceptRec[]>;
  updateConcept(id: string, patch: Partial<ConceptRec>): Promise<ConceptRec | null>;
  deleteConcept(id: string): Promise<void>;
  /** ATOMIC. Increments latestVersionNumber and returns the new number. */
  nextVersionNumber(conceptId: string): Promise<number>;
  createVersion(rec: New<ConceptVersionRec>): Promise<ConceptVersionRec>;
  getVersion(id: string): Promise<ConceptVersionRec | null>;
  listVersions(conceptId: string): Promise<ConceptVersionRec[]>;
  updateVersion(id: string, patch: Partial<ConceptVersionRec>, onlyIfStatus?: ConceptVersionRec['status'][]): Promise<ConceptVersionRec | null>;
  /** ATOMIC (transaction). Demote current published -> superseded, promote versionId -> published, set concept.publishedVersionId. */
  publishVersion(conceptId: string, versionId: string, now: Date): Promise<ConceptVersionRec>;
  /** ATOMIC. Unpublish: published -> superseded, concept.publishedVersionId = null, concept disabled. */
  unpublishConcept(conceptId: string): Promise<void>;
  /** Enabled, non-archived concepts and their published version, ordered by name. */
  listActiveConceptsWithVersions(): Promise<Array<{ concept: ConceptRec; version: ConceptVersionRec }>>;
  incrementConceptGenerations(conceptId: string): Promise<void>;
  countJobsForConcept(conceptId: string): Promise<number>;

  // --- Batches & jobs
  /** ATOMIC. Unique on dedupeKey; returns the existing batch when it already exists. */
  createBatchIfAbsent(rec: New<BatchRec>): Promise<{ batch: BatchRec; created: boolean }>;
  getBatchByKey(key: string): Promise<BatchRec | null>;
  markBatchInitialized(id: string, now: Date): Promise<void>;
  listUninitializedBatches(telegramUserId?: string): Promise<BatchRec[]>;
  countDesignRevisions(imageId: string): Promise<number>;
  withUserQuota<T>(telegramUserId: string, work: () => Promise<T>): Promise<T>;
  sumPendingEstimates(telegramUserId: string): Promise<number>;
  getBatch(id: string): Promise<BatchRec | null>;
  listBatches(sessionId: string): Promise<BatchRec[]>;
  /** ATOMIC. Sets the flag only if unset; true when this caller set it. */
  markBatchFlag(batchId: string, flag: 'ackSentAt' | 'summarySentAt', now: Date): Promise<boolean>;
  /** ATOMIC. Unique on (batchId, conceptId) for non-test jobs; existing jobs are kept. Returns all jobs of the batch. */
  createJobsIfAbsent(jobs: Array<New<JobRec>>): Promise<JobRec[]>;
  createTestJob(job: New<JobRec>): Promise<JobRec>;
  getJob(id: string): Promise<JobRec | null>;
  listJobs(filter: { batchId?: string; sessionId?: string }): Promise<JobRec[]>;
  /** ATOMIC. PENDING|RETRYING -> PROCESSING, or PROCESSING with an expired lease. Increments attempts. */
  claimJob(id: string, leaseUntil: Date, now: Date): Promise<JobRec | null>;
  /** ATOMIC conditional status change. */
  transitionJob(id: string, from: readonly JobStatus[], to: JobStatus, patch?: Partial<JobRec>): Promise<JobRec | null>;
  updateJob(id: string, patch: Partial<JobRec>): Promise<void>;
  countUserJobs(telegramUserId: string, filter: { statuses?: readonly JobStatus[]; createdSince?: Date }): Promise<number>;
  /** PENDING/RETRYING jobs not touched since `pendingBefore`, plus PROCESSING jobs whose lease expired before `now`. */
  listStaleJobs(pendingBefore: Date, now: Date, limit: number): Promise<JobRec[]>;

  // --- Generated images & delivery
  /** ATOMIC. Unique on jobId — re-running a job replaces (never duplicates) its image. */
  upsertImageForJob(rec: New<GeneratedImageRec>): Promise<GeneratedImageRec>;
  getImage(id: string): Promise<GeneratedImageRec | null>;
  getImageByJob(jobId: string): Promise<GeneratedImageRec | null>;
  listImages(filter: { sessionId?: string; batchId?: string }): Promise<GeneratedImageRec[]>;
  /** ATOMIC. delivery PENDING|FAILED(retryable) -> SENDING, or SENDING with expired lease. */
  claimDelivery(imageId: string, leaseUntil: Date, now: Date): Promise<GeneratedImageRec | null>;
  updateDelivery(imageId: string, patch: Partial<GeneratedImageRec['delivery']>): Promise<void>;
  /** PENDING / retryable FAILED deliveries not touched since `before`, plus SENDING with expired lease. */
  listStaleDeliveries(before: Date, now: Date, maxAttempts: number, limit: number): Promise<GeneratedImageRec[]>;

  // --- Usage
  /** Idempotent on idempotencyKey. */
  recordUsage(rec: Omit<UsageEventRec, 'id' | 'createdAt'>, now: Date): Promise<void>;
  sumUserCost(telegramUserId: string, since: Date): Promise<number>;
  sumJobCost(jobId: string): Promise<number | null>;

  // --- Settings & providers
  getAiSettings(): Promise<AiSettingsRec>;
  saveAiSettings(patch: Partial<Omit<AiSettingsRec, 'updatedAt'>>): Promise<AiSettingsRec>;
  setModelPricing(model: string, pricing: ModelPricing | null): Promise<AiSettingsRec>;
  getBotSettings(): Promise<BotSettingsRec>;
  saveBotSettings(patch: Partial<Omit<BotSettingsRec, 'updatedAt'>>): Promise<BotSettingsRec>;
  noteTelegramActivity(now: Date): Promise<void>;
  noteDeliveryFailure(entry: { at: Date; chatId: number; error: string }): Promise<void>;
  listProviders(): Promise<ProviderConfigRec[]>;
  getProvider(id: string): Promise<ProviderConfigRec | null>;
  getProviderSecret(id: string): Promise<string | null>;
  createProvider(rec: Omit<ProviderConfigRec, 'id' | 'createdAt' | 'updatedAt' | 'hasApiKey' | 'apiKeyLast4' | 'lastTest'>, apiKey: string | null): Promise<ProviderConfigRec>;
  updateProvider(id: string, patch: Partial<Pick<ProviderConfigRec, 'name' | 'enabled' | 'baseUrl' | 'organization' | 'rateLimitPerMinute' | 'lastTest'>>, apiKey?: string): Promise<ProviderConfigRec | null>;
  deleteProvider(id: string): Promise<void>;

  // --- Audit
  audit(entry: AuditEntry, now: Date): Promise<void>;
}

/** Queue port (BullMQ in production). Deterministic ids make enqueueing idempotent. */
export interface JobQueue {
  enqueueAnalysis(sessionId: string, key: string): Promise<void>;
  enqueueGeneration(jobId: string, key: string, maxAttempts: number, backoffMs: number): Promise<void>;
  enqueueDelivery(imageId: string, key: string): Promise<void>;
}

/** Identifies a stored file: its storage key plus the provider metadata saved with the record. */
export interface StorageRef {
  storageKey: string;
  asset?: StoredAsset | null;
}

/** Media storage port (Cloudinary in production, in-memory in tests). Files are private. */
export interface ObjectStorage {
  /** Stores (or replaces) the file under a deterministic key and returns the metadata to persist. */
  put(key: string, data: Buffer, contentType: string): Promise<StoredAsset>;
  /** Largest image (bytes) the backend accepts. Callers re-encode larger images to fit. Unset: no known limit. */
  readonly maxImageBytes?: number;
  get(ref: StorageRef): Promise<Buffer>;
  /** Idempotent: deleting a missing file succeeds. */
  delete(ref: StorageRef): Promise<void>;
}

export interface TelegramSendResult {
  messageId: number;
}

export class TelegramApiError extends Error {
  readonly status: number;
  readonly retryAfterSec: number | null;
  readonly retryable: boolean;
  constructor(status: number, description: string, retryAfterSec: number | null = null) {
    super(`Telegram API ${status}: ${description}`);
    this.name = 'TelegramApiError';
    this.status = status;
    this.retryAfterSec = retryAfterSec;
    this.retryable = status === 429 || status >= 500 || status === 0;
  }
}

export interface InlineButton {
  text: string;
  callbackData: string;
  url?: string;
}

export interface TelegramApi {
  sendMessage(chatId: number, text: string, opts?: { buttons?: InlineButton[][] }): Promise<TelegramSendResult>;
  sendPhoto(chatId: number, photo: Buffer, filename: string, caption: string, opts?: { buttons?: InlineButton[][] }): Promise<TelegramSendResult>;
  sendDocument(chatId: number, doc: Buffer, filename: string, caption: string, opts?: { buttons?: InlineButton[][] }): Promise<TelegramSendResult>;
  setReaction(chatId: number, messageId: number, emoji: string): Promise<void>;
  answerCallback(callbackQueryId: string, text?: string): Promise<void>;
  getFile(fileId: string): Promise<{ filePath: string; fileSize: number | null }>;
  downloadFile(filePath: string, maxBytes: number): Promise<Buffer>;
}

export interface Logger {
  debug(obj: Record<string, unknown>, msg?: string): void;
  info(obj: Record<string, unknown>, msg?: string): void;
  warn(obj: Record<string, unknown>, msg?: string): void;
  error(obj: Record<string, unknown>, msg?: string): void;
}

export interface RateLimiter {
  /** Returns true when the action is allowed. */
  hit(key: string, limit: number, windowSec: number): Promise<boolean>;
}

export interface Clock {
  now(): Date;
}

export const systemClock: Clock = { now: () => new Date() };

export const silentLogger: Logger = { debug() {}, info() {}, warn() {}, error() {} };
