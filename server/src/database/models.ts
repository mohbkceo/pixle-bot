import mongoose, { Schema, type InferSchemaType } from 'mongoose';
import { DELIVERY_STATUSES, INPUT_KINDS, JOB_STATUSES, SESSION_STATUSES, VERSION_STATUSES } from '../shared';

const { Types } = Schema;
const opts = { timestamps: true, minimize: false } as const;

// ---------------------------------------------------------------- admin
const AdminUserSchema = new Schema(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    name: { type: String, required: true },
    passwordHash: { type: String, required: true },
    role: { type: String, enum: ['owner', 'admin', 'viewer'], required: true, default: 'admin' },
    disabled: { type: Boolean, default: false },
    lastLoginAt: { type: Date, default: null },
  },
  opts,
);

const AdminSessionSchema = new Schema(
  {
    tokenHash: { type: String, required: true, unique: true },
    adminId: { type: Types.ObjectId, ref: 'AdminUser', required: true, index: true },
    expiresAt: { type: Date, required: true },
    ip: { type: String, default: null },
    userAgent: { type: String, default: null },
  },
  opts,
);
AdminSessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const AuditLogSchema = new Schema(
  {
    actorId: { type: String, default: null },
    action: { type: String, required: true },
    targetType: { type: String, required: true },
    targetId: { type: String, default: null },
    details: { type: Schema.Types.Mixed, default: {} },
  },
  opts,
);
AuditLogSchema.index({ createdAt: -1 });

// ---------------------------------------------------------------- telegram
const TelegramUserSchema = new Schema(
  {
    adminDisplayName: String,
    limitOverride: Schema.Types.Mixed,
    registeredAt: Date,
    awaitingAuthorizationKey: Boolean,
    telegramId: { type: Number, required: true, unique: true },
    chatId: { type: Number, required: true },
    username: { type: String, default: null },
    displayName: { type: String, required: true },
    languageCode: { type: String, default: null },
    status: { type: String, enum: ['active', 'pending', 'blocked'], required: true },
    lastActivityAt: { type: Date, required: true },
  },
  opts,
);
TelegramUserSchema.index({ lastActivityAt: -1 });
TelegramUserSchema.index({ username: 1 });

const TelegramUpdateSchema = new Schema(
  {
    updateId: { type: Schema.Types.Mixed, required: true, unique: true },
    type: { type: String, required: true },
    status: { type: String, enum: ['PROCESSING', 'PROCESSED', 'FAILED'], required: true },
    error: { type: String, default: null },
  },
  opts,
);
TelegramUpdateSchema.index({ createdAt: 1 }, { expireAfterSeconds: 30 * 86400 });

// ---------------------------------------------------------------- sessions
const SessionSchema = new Schema(
  {
    telegramUserId: { type: Types.ObjectId, ref: 'TelegramUser', required: true },
    chatId: { type: Number, required: true },
    status: { type: String, enum: SESSION_STATUSES, required: true },
    telegramNamespace: String,
    inputCount: { type: Number, default: 0 },
    requestedService: String,
    requestedConceptId: String,
    revisionOf: String,
    variation: Boolean,
    locale: String,
    finalInputCount: { type: Number, default: null },
    analysisAttempt: { type: Number, default: 1 },
    analysisLeaseUntil: { type: Date, default: null },
    analysis: { type: Schema.Types.Mixed, default: null },
    clarification: { type: Schema.Types.Mixed, default: null },
    failureReason: { type: String, default: null },
    startedAt: { type: Date, required: true },
    finalizedAt: { type: Date, default: null },
    completedAt: { type: Date, default: null },
    cancelledAt: { type: Date, default: null },
    durationMs: { type: Number, default: null },
    attachmentsPurgedAt: { type: Date, default: null },
  },
  opts,
);
// One COLLECTING session per Telegram user.
SessionSchema.index({ telegramUserId: 1 }, { unique: true, partialFilterExpression: { status: 'COLLECTING' }, name: 'one_collecting_session_per_user' });
SessionSchema.index({ telegramUserId: 1, createdAt: -1 });
SessionSchema.index({ status: 1, updatedAt: 1 });
SessionSchema.index({ createdAt: -1 });

// Media-storage (Cloudinary) metadata: the canonical reference to a stored file. null on legacy records.
const StoredAssetSchema = new Schema(
  {
    provider: { type: String, required: true },
    assetId: { type: String, default: null },
    publicId: { type: String, required: true },
    resourceType: { type: String, enum: ['image', 'video', 'raw'], required: true },
    deliveryType: { type: String, required: true },
    format: { type: String, default: null },
    version: { type: Number, default: null },
    bytes: { type: Number, required: true },
    width: { type: Number, default: null },
    height: { type: Number, default: null },
  },
  { _id: false },
);

const StoredFileSchema = new Schema(
  {
    storageKey: { type: String, required: true },
    asset: { type: StoredAssetSchema, default: null },
    mime: { type: String, required: true },
    bytes: { type: Number, required: true },
    originalName: { type: String, default: null },
    telegramFileId: { type: String, default: null },
    durationSec: { type: Number, default: null },
    width: { type: Number, default: null },
    height: { type: Number, default: null },
  },
  { _id: false },
);

const SessionInputSchema = new Schema(
  {
    sessionId: { type: Types.ObjectId, ref: 'Session', required: true },
    telegramUserId: { type: Types.ObjectId, ref: 'TelegramUser', required: true },
    seq: { type: Number, required: true },
    kind: { type: String, enum: INPUT_KINDS, required: true },
    telegramMessageId: { type: Number, required: true },
    telegramDate: { type: Date, required: true },
    text: { type: String, default: null },
    caption: { type: String, default: null },
    file: { type: StoredFileSchema, default: null },
    transcript: { type: new Schema({ text: String, model: String, at: Date }, { _id: false }), default: null },
    extractedText: { type: String, default: null },
    isClarification: { type: Boolean, default: false },
  },
  opts,
);
SessionInputSchema.index({ sessionId: 1, seq: 1 }, { unique: true });

// ---------------------------------------------------------------- concepts
const QualitySchema = new Schema(
  {
    qualityPreset: { type: String, enum: ['standard', 'high'], required: true },
    referenceFidelity: { type: String, enum: ['low', 'medium', 'high'], required: true },
    upscaling: { type: Boolean, required: true },
  },
  { _id: false },
);

const ImageConceptSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    description: { type: String, default: '' },
    enabled: { type: Boolean, default: false },
    archived: { type: Boolean, default: false },
    publishedVersionId: { type: Types.ObjectId, ref: 'ConceptVersion', default: null },
    latestVersionNumber: { type: Number, default: 0 },
    quality: { type: QualitySchema, required: true },
    inheritGenerationDefaults: Boolean,
    generationCount: { type: Number, default: 0 },
    slug: { type: String },
    metadata: { type: Schema.Types.Mixed },
    preset: { type: Schema.Types.Mixed },
    preview: { type: Schema.Types.Mixed },
    gallery: { type: [Schema.Types.Mixed], default: undefined },
  },
  opts,
);
ImageConceptSchema.index({ enabled: 1, archived: 1 });
ImageConceptSchema.index({ slug: 1 }, { unique: true, sparse: true });
ImageConceptSchema.index({ 'metadata.category': 1, enabled: 1 });

const ConceptVersionSchema = new Schema(
  {
    conceptId: { type: Types.ObjectId, ref: 'ImageConcept', required: true },
    number: { type: Number, required: true },
    label: { type: String, required: true },
    prompt: { type: String, required: true },
    status: { type: String, enum: VERSION_STATUSES, required: true },
    derivedFromVersionId: { type: Types.ObjectId, default: null },
    publishedAt: { type: Date, default: null },
    createdBy: { type: String, default: null },
  },
  opts,
);
ConceptVersionSchema.index({ conceptId: 1, number: 1 }, { unique: true });
// Exactly one published version per concept.
ConceptVersionSchema.index({ conceptId: 1 }, { unique: true, partialFilterExpression: { status: 'published' }, name: 'one_published_version' });

// ---------------------------------------------------------------- generation
const ConceptSnapshotSchema = new Schema(
  {
    conceptId: { type: String, required: true },
    conceptName: { type: String, required: true },
    versionId: { type: String, required: true },
    versionNumber: { type: Number, required: true },
    prompt: { type: String, required: true },
    quality: { type: QualitySchema, required: true },
    metadata: { type: Schema.Types.Mixed },
    slug: String,
  },
  { _id: false },
);
const ModelSnapshotSchema = new Schema({ providerId: String, providerType: String, model: String, endpoint: { type: Schema.Types.Mixed } }, { _id: false });
const ReferenceKeySchema = new Schema({ inputId: String, storageKey: String, asset: { type: StoredAssetSchema, default: null }, role: String, roles: { type: [String], default: undefined }, source: String }, { _id: false });

const GenerationBatchSchema = new Schema(
  {
    sessionId: { type: Types.ObjectId, ref: 'Session', required: true, index: true },
    kind: { type: String, enum: ['initial', 'rerun'], required: true },
    dedupeKey: { type: String, required: true, unique: true },
    requirements: { type: Schema.Types.Mixed, required: true },
    referenceKeys: { type: [ReferenceKeySchema], default: [] },
    jobCount: { type: Number, required: true },
    plan: { type: Schema.Types.Mixed },
    parentImageId: { type: String },
    telegramUserId: { type: String },
    reservedEstimateUsd: Number,
    jobsInitializedAt: Date,
    createdBy: { type: String, required: true },
    ackSentAt: { type: Date, default: null },
    summarySentAt: { type: Date, default: null },
  },
  opts,
);

const GenerationJobSchema = new Schema(
  {
    batchId: { type: Types.ObjectId, ref: 'GenerationBatch', default: null },
    sessionId: { type: Types.ObjectId, ref: 'Session', default: null },
    telegramUserId: { type: Types.ObjectId, ref: 'TelegramUser', default: null },
    conceptId: { type: Types.ObjectId, ref: 'ImageConcept', required: true },
    concept: { type: ConceptSnapshotSchema, required: true },
    model: { type: ModelSnapshotSchema, required: true },
    status: { type: String, enum: JOB_STATUSES, required: true },
    attempts: { type: Number, default: 0 },
    maxAttempts: { type: Number, required: true },
    estimatedCostUsd: Number,
    providerStarted: Boolean,
    manualRetries: { type: Number, default: 0 },
    leaseExpiresAt: { type: Date, default: null },
    finalPrompt: { type: String, default: null },
    error: { type: Schema.Types.Mixed, default: null },
    referenceKeys: { type: [ReferenceKeySchema], default: [] },
    isTest: { type: Boolean, default: false },
    testRequirements: { type: Schema.Types.Mixed, default: null },
    imageId: { type: Types.ObjectId, default: null },
    cost: { type: Number, default: null },
    costSource: { type: String, default: null },
    startedAt: { type: Date, default: null },
    finishedAt: { type: Date, default: null },
    durationMs: { type: Number, default: null },
    createdBy: { type: String, required: true },
  },
  opts,
);
// One initial job per active concept per batch.
GenerationJobSchema.index({ batchId: 1, conceptId: 1 }, { unique: true, partialFilterExpression: { isTest: false }, name: 'one_job_per_concept_per_batch' });
GenerationJobSchema.index({ sessionId: 1 });
GenerationJobSchema.index({ telegramUserId: 1, createdAt: -1 });
GenerationJobSchema.index({ status: 1, updatedAt: 1 });
GenerationJobSchema.index({ conceptId: 1, createdAt: -1 });
GenerationJobSchema.index({ createdAt: -1 });

const GeneratedImageSchema = new Schema(
  {
    jobId: { type: Types.ObjectId, ref: 'GenerationJob', required: true, unique: true },
    sessionId: { type: Types.ObjectId, default: null, index: true },
    batchId: { type: Types.ObjectId, default: null, index: true },
    conceptId: { type: Types.ObjectId, required: true },
    telegramUserId: { type: Types.ObjectId, default: null },
    storageKey: { type: String, required: true },
    thumbKey: { type: String, required: true },
    asset: { type: StoredAssetSchema, default: null },
    thumbAsset: { type: StoredAssetSchema, default: null },
    mime: { type: String, required: true },
    width: { type: Number, required: true },
    height: { type: Number, required: true },
    bytes: { type: Number, required: true },
    dimensions: { type: Schema.Types.Mixed, required: true },
    adjustment: { type: Schema.Types.Mixed, required: true },
    qualityWarnings: { type: [String], default: undefined },
    upscaled: { type: Schema.Types.Mixed, default: null },
    effectiveDpi: { type: Number, default: null },
    isTest: { type: Boolean, default: false },
    delivery: {
      status: { type: String, enum: DELIVERY_STATUSES, required: true },
      attempts: { type: Number, default: 0 },
      leaseExpiresAt: { type: Date, default: null },
      telegramMessageId: { type: Number, default: null },
      error: { type: String, default: null },
      deliveredAt: { type: Date, default: null },
    },
  },
  opts,
);
GeneratedImageSchema.index({ 'delivery.status': 1, updatedAt: 1 });

// ---------------------------------------------------------------- AI & usage
const AIProviderConfigSchema = new Schema(
  {
    name: { type: String, required: true },
    type: { type: String, required: true },
    enabled: { type: Boolean, default: true },
    baseUrl: { type: String, default: null },
    organization: { type: String, default: null },
    rateLimitPerMinute: { type: Number, default: null },
    apiKeyEnc: { type: String, default: null, select: false },
    apiKeyLast4: { type: String, default: null },
    lastTest: { type: Schema.Types.Mixed, default: null },
  },
  opts,
);

const AiSettingsSchema = new Schema(
  {
    key: { type: String, required: true, unique: true, default: 'global' },
    roles: { type: Schema.Types.Mixed, required: true },
    primaryOpenAiProviderId: String,
    openAiRevision: Number,
    routing: { type: Schema.Types.Mixed },
    engine: { type: Schema.Types.Mixed, required: true },
    // Stored as an array because model names contain dots.
    pricing: { type: [new Schema({ model: String, pricing: Schema.Types.Mixed }, { _id: false })], default: [] },
  },
  opts,
);

const UsageEventSchema = new Schema(
  {
    idempotencyKey: { type: String, required: true, unique: true },
    operation: { type: String, required: true },
    providerId: { type: String, default: null },
    providerType: { type: String, required: true },
    model: { type: String, required: true },
    isMock: { type: Boolean, default: false },
    sessionId: { type: Types.ObjectId, default: null },
    jobId: { type: Types.ObjectId, default: null, index: true },
    conceptId: { type: Types.ObjectId, default: null },
    telegramUserId: { type: Types.ObjectId, default: null },
    inputTokens: { type: Number, default: null },
    imageInputTokens: { type: Number, default: null },
    outputTokens: { type: Number, default: null },
    imageCount: { type: Number, default: null },
    audioSeconds: { type: Number, default: null },
    costActual: { type: Number, default: null },
    costEstimated: { type: Number, default: null },
    costSource: { type: String, required: true },
    pricingSnapshot: { type: Schema.Types.Mixed, default: null },
    durationMs: { type: Number, required: true },
    outcome: { type: String, enum: ['success', 'failure'], required: true },
    billingUncertain: { type: Boolean, default: false },
    errorKind: { type: String, default: null },
  },
  { ...opts, timestamps: { createdAt: true, updatedAt: false } },
);
UsageEventSchema.index({ createdAt: -1 });
UsageEventSchema.index({ model: 1, createdAt: -1 });
UsageEventSchema.index({ conceptId: 1, createdAt: -1 });
UsageEventSchema.index({ telegramUserId: 1, createdAt: -1 });
UsageEventSchema.index({ sessionId: 1 });

const BotSettingsSchema = new Schema(
  {
    key: { type: String, required: true, unique: true, default: 'global' },
    config: { type: Schema.Types.Mixed, required: true },
    limits: { type: Schema.Types.Mixed, required: true },
    generation: Schema.Types.Mixed,
    lastUpdateAt: { type: Date, default: null },
    recentDeliveryFailures: { type: [Schema.Types.Mixed], default: [] },
  },
  opts,
);

function model<T extends Schema>(name: string, schema: T): mongoose.Model<InferSchemaType<T>> {
  return (mongoose.models[name] as mongoose.Model<InferSchemaType<T>> | undefined) ?? (mongoose.model(name, schema) as mongoose.Model<InferSchemaType<T>>);
}

GenerationBatchSchema.index({ telegramUserId: 1, jobsInitializedAt: 1 });
GenerationBatchSchema.index({ parentImageId: 1 }, { sparse: true });
const generationQuotaLockSchema = new Schema({ user: { type: String, required: true, unique: true }, token: String, expiresAt: Date });
generationQuotaLockSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
export const GenerationQuotaLock = model('GenerationQuotaLock', generationQuotaLockSchema);

export const AdminUser = model('AdminUser', AdminUserSchema);
export const AdminSession = model('AdminSession', AdminSessionSchema);
export const AuditLog = model('AuditLog', AuditLogSchema);
export const TelegramUser = model('TelegramUser', TelegramUserSchema);
export const TelegramUpdate = model('TelegramUpdate', TelegramUpdateSchema);
export const Session = model('Session', SessionSchema);
export const SessionInput = model('SessionInput', SessionInputSchema);
export const ImageConcept = model('ImageConcept', ImageConceptSchema);
export const ConceptVersion = model('ConceptVersion', ConceptVersionSchema);
export const GenerationBatch = model('GenerationBatch', GenerationBatchSchema);
export const GenerationJob = model('GenerationJob', GenerationJobSchema);
export const GeneratedImage = model('GeneratedImage', GeneratedImageSchema);
export const AIProviderConfig = model('AIProviderConfig', AIProviderConfigSchema);
export const AiSettings = model('AiSettings', AiSettingsSchema);
export const UsageEvent = model('UsageEvent', UsageEventSchema);
export const BotSettings = model('BotSettings', BotSettingsSchema);

const registrationSchema = new Schema({
  displayName: { type: String, required: true },
  limitOverride: { type: Schema.Types.Mixed, required: true },
  tokenHash: { type: String, required: true, unique: true, select: false },
  keyHash: { type: String, required: true, unique: true, select: false },
  tokenEnc: { type: String, required: true, select: false },
  status: { type: String, enum: ['pending', 'redeemed', 'cancelled'], default: 'pending' },
  expiresAt: { type: Date, required: true },
  telegramUserId: Schema.Types.ObjectId,
  redeemedAt: Date,
}, opts);
registrationSchema.index({ status: 1, expiresAt: 1 });
export const UserRegistration = model('UserRegistration', registrationSchema);

const integrationSchema = new Schema({
  service: { type: String, enum: ['telegram', 'cloudinary'], required: true, unique: true },
  revision: { type: Number, required: true },
  encrypted: { type: String, required: true, select: false },
}, opts);
export const IntegrationSetting = model('IntegrationSetting', integrationSchema);

export const ALL_MODELS = [
  IntegrationSetting,
  UserRegistration,
  GenerationQuotaLock,
  AdminUser, AdminSession, AuditLog, TelegramUser, TelegramUpdate, Session, SessionInput, ImageConcept, ConceptVersion,
  GenerationBatch, GenerationJob, GeneratedImage, AIProviderConfig, AiSettings, UsageEvent, BotSettings,
];
