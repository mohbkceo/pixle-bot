import type {
  BotConfig,
  ConceptSnapshot,
  ConceptMetadata,
  ReferenceRole,
  RoutingSettings,
  ServiceCategory,
  DesignLocale,
  CostSource,
  DeliveryStatus,
  EngineSettings,
  InputKind,
  JobStatus,
  Limits,
  ModelPricing,
  ModelRoles,
  ModelSnapshot,
  NormalizedDimensions,
  QualitySettings,
  ResolvedRequirements,
  SessionStatus,
  SizeAdjustment,
  UsageOperation,
  VersionStatus,
} from '../shared';

/** Persistence-agnostic record shapes used by the core services. Ids are strings. */

export type TelegramUserStatus = 'active' | 'pending' | 'blocked';

export interface TelegramUserRec {
  id: string;
  telegramId: number;
  chatId: number;
  username: string | null;
  displayName: string;
  languageCode: string | null;
  status: TelegramUserStatus;
  limitOverride?: import('../shared').LimitOverride;
  adminDisplayName?: string;
  registeredAt?: Date;
  awaitingAuthorizationKey?: boolean;
  lastActivityAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface TelegramProfile {
  telegramId: number;
  chatId: number;
  username: string | null;
  displayName: string;
  languageCode: string | null;
}

export interface SessionAnalysis {
  requirements: ResolvedRequirements;
  analysisModel: string | null;
  analysisSource: 'ai' | 'fallback';
  completedAt: Date;
}

export interface SessionRec {
  id: string;
  telegramUserId: string;
  chatId: number;
  telegramNamespace?: string;
  status: SessionStatus;
  inputCount: number;
  requestedService?: ServiceCategory;
  requestedConceptId?: string | null;
  revisionOf?: string;
  variation?: boolean;
  locale?: DesignLocale;
  /** Frozen at finalization: inputs with seq <= this belong to the immutable snapshot. */
  finalInputCount: number | null;
  analysisAttempt: number;
  analysisLeaseUntil: Date | null;
  analysis: SessionAnalysis | null;
  clarification: { question: string; candidates: string[]; askedAt: Date; attempt: number; sent: boolean } | null;
  failureReason: string | null;
  startedAt: Date;
  finalizedAt: Date | null;
  completedAt: Date | null;
  cancelledAt: Date | null;
  durationMs: number | null;
  attachmentsPurgedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Media-storage metadata persisted with the record that owns the file (the canonical reference;
 * no delivery URL is stored). `null` on records written before the Cloudinary migration.
 */
export interface StoredAsset {
  provider: string;
  assetId: string | null;
  publicId: string;
  resourceType: 'image' | 'video' | 'raw';
  /** Cloudinary delivery type. Always 'authenticated': no public URL exists for the asset. */
  deliveryType: string;
  format: string | null;
  version: number | null;
  bytes: number;
  width: number | null;
  height: number | null;
}

export interface StoredFile {
  storageKey: string;
  asset: StoredAsset | null;
  mime: string;
  bytes: number;
  originalName: string | null;
  telegramFileId: string | null;
  durationSec: number | null;
  width: number | null;
  height: number | null;
}

export interface SessionInputRec {
  id: string;
  sessionId: string;
  telegramUserId: string;
  seq: number;
  kind: InputKind;
  telegramMessageId: number;
  telegramDate: Date;
  text: string | null;
  caption: string | null;
  file: StoredFile | null;
  transcript: { text: string; model: string; at: Date } | null;
  extractedText: string | null;
  isClarification: boolean;
  createdAt: Date;
}

export interface ConceptMedia {
  id: string;
  storageKey: string;
  asset: StoredAsset;
  role: ReferenceRole;
  description: string;
  enabled: boolean;
  priority: number;
  createdBy: string | null;
  createdAt: Date;
  versionId?: string;
}

export interface ConceptRec {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  archived: boolean;
  publishedVersionId: string | null;
  latestVersionNumber: number;
  quality: QualitySettings;
  inheritGenerationDefaults?: boolean;
  generationCount: number;
  slug?: string;
  metadata?: ConceptMetadata;
  preset?: { id: string; revision: number; origin: 'pixel'; baseline: string; promptHash?: string; evaluationInputs: string[] };
  preview?: ConceptMedia | null;
  gallery?: ConceptMedia[];
  createdAt: Date;
  updatedAt: Date;
}

export interface ConceptVersionRec {
  id: string;
  conceptId: string;
  number: number;
  label: string;
  prompt: string;
  status: VersionStatus;
  derivedFromVersionId: string | null;
  publishedAt: Date | null;
  createdBy: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ReferenceKey {
  inputId: string;
  storageKey: string;
  asset?: StoredAsset | null;
  role: string;
  roles?: ReferenceRole[];
  source?: 'user' | 'concept' | 'original';
}

export interface BatchPlan {
  selections: Array<{ concept: ConceptSnapshot; references: ReferenceKey[]; size?: import('../ai').SizePlan }>;
  routing: import('./concept-router').RoutingDecision;
  model: ModelSnapshot;
  engine: Pick<EngineSettings, 'globalInstructions' | 'maxRetries' | 'retryBackoffMs' | 'requestTimeoutMs'>;
  pricing: ModelPricing | null;
}

export interface BatchRec {
  id: string;
  sessionId: string;
  kind: 'initial' | 'rerun';
  dedupeKey: string;
  requirements: ResolvedRequirements;
  referenceKeys: ReferenceKey[];
  jobCount: number;
  plan?: BatchPlan;
  parentImageId?: string;
  telegramUserId?: string;
  reservedEstimateUsd?: number;
  jobsInitializedAt?: Date;
  createdBy: string;
  ackSentAt: Date | null;
  summarySentAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface JobError {
  code: string;
  message: string;
  retryable: boolean;
  billingUncertain: boolean;
  at: Date;
  /** Set when the result reached the user's Telegram chat even though the job failed afterwards (e.g. storage). */
  deliveredMessageId?: number | null;
}

export interface JobRec {
  id: string;
  batchId: string | null;
  sessionId: string | null;
  telegramUserId: string | null;
  conceptId: string;
  concept: ConceptSnapshot;
  model: ModelSnapshot;
  status: JobStatus;
  attempts: number;
  maxAttempts: number;
  estimatedCostUsd?: number;
  providerStarted?: boolean;
  manualRetries: number;
  leaseExpiresAt: Date | null;
  finalPrompt: string | null;
  error: JobError | null;
  referenceKeys: ReferenceKey[];
  isTest: boolean;
  /** Only for test generations: the admin-supplied sample requirements. */
  testRequirements: ResolvedRequirements | null;
  imageId: string | null;
  cost: number | null;
  costSource: CostSource | null;
  startedAt: Date | null;
  finishedAt: Date | null;
  durationMs: number | null;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface GeneratedImageRec {
  id: string;
  jobId: string;
  sessionId: string | null;
  batchId: string | null;
  conceptId: string;
  telegramUserId: string | null;
  storageKey: string;
  thumbKey: string;
  asset: StoredAsset | null;
  thumbAsset: StoredAsset | null;
  mime: string;
  width: number;
  height: number;
  bytes: number;
  dimensions: NormalizedDimensions;
  adjustment: SizeAdjustment;
  qualityWarnings?: string[];
  upscaled: { method: string; factor: number } | null;
  effectiveDpi: number | null;
  isTest: boolean;
  delivery: {
    status: DeliveryStatus;
    attempts: number;
    leaseExpiresAt: Date | null;
    telegramMessageId: number | null;
    error: string | null;
    deliveredAt: Date | null;
  };
  createdAt: Date;
  updatedAt: Date;
}

export interface UsageEventRec {
  id: string;
  idempotencyKey: string;
  operation: UsageOperation;
  providerId: string | null;
  providerType: string;
  model: string;
  isMock: boolean;
  sessionId: string | null;
  jobId: string | null;
  conceptId: string | null;
  telegramUserId: string | null;
  inputTokens: number | null;
  imageInputTokens: number | null;
  outputTokens: number | null;
  imageCount: number | null;
  audioSeconds: number | null;
  /** Billed amount reported by the provider (null: provider does not report charges). */
  costActual: number | null;
  costEstimated: number | null;
  costSource: CostSource;
  pricingSnapshot: ModelPricing | null;
  durationMs: number;
  outcome: 'success' | 'failure';
  billingUncertain: boolean;
  errorKind: string | null;
  createdAt: Date;
}

export interface ProviderConfigRec {
  id: string;
  name: string;
  type: string;
  enabled: boolean;
  baseUrl: string | null;
  organization: string | null;
  /** Provider-specific throttle applied by the generation worker (null = unlimited). */
  rateLimitPerMinute: number | null;
  hasApiKey: boolean;
  apiKeyLast4: string | null;
  lastTest: { ok: boolean; message: string; latencyMs: number; at: Date } | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface AiSettingsRec {
  roles: ModelRoles;
  engine: EngineSettings;
  routing?: RoutingSettings;
  pricing: Record<string, ModelPricing>;
  updatedAt: Date;
}

export interface BotSettingsRec {
  generation?: Omit<import('../shared').GenerationSettings, 'dailyGenerationQuota'>;
  config: BotConfig;
  limits: Limits;
  lastUpdateAt: Date | null;
  recentDeliveryFailures: Array<{ at: Date; chatId: number; error: string }>;
  updatedAt: Date;
}

export interface AuditEntry {
  actorId: string | null;
  action: string;
  targetType: string;
  targetId: string | null;
  details?: Record<string, unknown>;
}
