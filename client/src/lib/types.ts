import type {
  BotConfig,
  ConceptSnapshot,
  ConceptMetadata,
  ReferenceRole,
  EngineSettings,
  JobStatus,
  Limits,
  ModelPricing,
  ModelRoles,
  ModelSnapshot,
  NormalizedDimensions,
  OutputMode,
  ServiceCategory,
  QualitySettings,
  ResolvedRequirements,
  SessionStatus,
  SizeAdjustment,
  VersionStatus,
  AdminRole,
} from '@nb/shared';

/** Response shapes of the admin API (dates arrive as ISO strings). */
export interface Me { id: string; email: string; name: string; role: AdminRole }

export interface Concept {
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
  preview?: ConceptMedia | null;
  gallery?: ConceptMedia[];
  createdAt: string;
  updatedAt: string;
}
export interface ConceptMedia {
  id: string;
  role: ReferenceRole;
  description: string;
  enabled: boolean;
  priority: number;
}
export interface ConceptListItem extends Concept {
  publishedVersion: { id: string; number: number; label: string } | null;
  draftCount: number;
  versionCount: number;
  promptPreview: string;
}
export interface ConceptVersion {
  id: string;
  conceptId: string;
  number: number;
  label: string;
  prompt: string;
  status: VersionStatus;
  derivedFromVersionId: string | null;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}
export interface ConceptDetail { concept: Concept; versions: ConceptVersion[]; publishedVersion: ConceptVersion | null }

export interface ImageCaps {
  model: string;
  sizing: { mode: 'fixed'; sizes: Array<{ width: number; height: number }> } | { mode: 'flexible'; maxEdge: number; multipleOf: number; maxRatio: number } | { mode: 'any'; maxEdge: number };
  qualityLevels: string[];
  qualityMap: Record<'standard' | 'high', string | null>;
  referenceImages: { supported: boolean; max: number };
  inputFidelity: { supported: boolean; values: string[]; note: string };
  outputFormats: string[];
  notes: string[];
}

export interface ProviderCaps { analysis: boolean; vision: boolean; pdfInput: boolean; transcription: boolean; image: boolean }
export interface Provider {
  id: string;
  name: string;
  type: 'openai' | string;
  enabled: boolean;
  baseUrl: string | null;
  organization: string | null;
  rateLimitPerMinute: number | null;
  hasApiKey: boolean;
  apiKeyLast4: string | null;
  lastTest: { ok: boolean; message: string; latencyMs: number; at: string } | null;
  capabilities: ProviderCaps | null;
  activeFor: string[];
}
export interface ModelsResponse {
  roles: ModelRoles;
  pricing: Record<string, ModelPricing>;
  providers: Array<{ id: string; name: string; type: string; enabled: boolean; capabilities: ProviderCaps | null }>;
  suggestions: Record<string, Record<'analysis' | 'transcription' | 'image', string[]>>;
  imageCapabilities: ImageCaps | null;
}
export interface EngineResponse {
  settings: EngineSettings;
  queues: Record<string, Record<string, number>> | null;
  redisAvailable: boolean;
  worker: { at: string; pid: number; concurrency: number } | null;
  jobs: Record<string, number>;
  providers: Array<{ id: string; name: string; type: string; enabled: boolean; lastTest: Provider['lastTest']; rateLimitPerMinute: number | null }>;
}

export interface JobError { code: string; message: string; retryable: boolean; billingUncertain: boolean; at: string }
export interface GeneratedImage {
  qualityWarnings?: string[];
  id: string;
  jobId: string;
  width: number;
  height: number;
  bytes: number;
  mime: string;
  dimensions: NormalizedDimensions;
  adjustment: SizeAdjustment;
  upscaled: { method: string; factor: number } | null;
  effectiveDpi: number | null;
  isTest: boolean;
  delivery: { status: string; attempts: number; error: string | null; deliveredAt: string | null; telegramMessageId: number | null };
  createdAt: string;
}
export interface UsageEvent {
  id: string;
  operation: string;
  providerType: string;
  model: string;
  isMock: boolean;
  inputTokens: number | null;
  imageInputTokens: number | null;
  outputTokens: number | null;
  imageCount: number | null;
  audioSeconds: number | null;
  costActual: number | null;
  costEstimated: number | null;
  costSource: 'provider_reported' | 'estimated' | 'unpriced';
  durationMs: number;
  outcome: 'success' | 'failure';
  billingUncertain: boolean;
  errorKind: string | null;
  createdAt: string;
}
export interface Job {
  id: string;
  batchId: string | null;
  sessionId: string | null;
  conceptId: string;
  concept: ConceptSnapshot;
  model: ModelSnapshot;
  status: JobStatus;
  attempts: number;
  maxAttempts: number;
  manualRetries: number;
  finalPrompt: string | null;
  error: JobError | null;
  isTest: boolean;
  testRequirements: ResolvedRequirements | null;
  imageId: string | null;
  cost: number | null;
  costSource: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
  createdAt: string;
  image?: GeneratedImage | null;
  usage?: UsageEvent[];
}

export interface TelegramUser {
  id: string;
  telegramId: number;
  limitOverride?: import('@nb/shared').LimitOverride;
  registeredAt?: string;
  dailyUsage?: number;
  dailyLimit?: number;
  username: string | null;
  displayName: string;
  status: 'active' | 'pending' | 'blocked';
  lastActivityAt: string;
  createdAt: string;
  stats?: { sessions: number; images: number; cost: number };
}

export interface SessionListItem {
  id: string;
  status: SessionStatus;
  createdAt: string;
  finalizedAt: string | null;
  completedAt: string | null;
  durationMs: number | null;
  inputCount: number;
  conceptCount: number;
  completedImages: number;
  failedJobs: number;
  batchCount: number;
  cost: number;
  user: { id: string; username: string | null; displayName: string; telegramId: number } | null;
}

export interface SessionInput {
  id: string;
  seq: number;
  kind: string;
  telegramDate: string;
  text: string | null;
  caption: string | null;
  file: { mime: string; bytes: number; originalName: string | null; durationSec: number | null; width: number | null; height: number | null } | null;
  transcript: { text: string; model: string; at: string } | null;
  extractedText: string | null;
  isClarification: boolean;
}

export interface Session {
  id: string;
  status: SessionStatus;
  inputCount: number;
  finalInputCount: number | null;
  analysis: { requirements: ResolvedRequirements; analysisModel: string | null; analysisSource: 'ai' | 'fallback'; completedAt: string } | null;
  clarification: { question: string; candidates: string[]; askedAt: string } | null;
  failureReason: string | null;
  startedAt: string;
  finalizedAt: string | null;
  completedAt: string | null;
  cancelledAt: string | null;
  durationMs: number | null;
  attachmentsPurgedAt: string | null;
  createdAt: string;
}

export interface GenerationDetail {
  session: Session;
  user: TelegramUser | null;
  inputs: SessionInput[];
  batches: Array<{ id: string; kind: 'initial' | 'rerun'; createdAt: string; createdBy: string; jobCount: number; referenceCount: number; summarySentAt: string | null; outputMode?: OutputMode; parentImageId?: string; routing?: { primaryService: ServiceCategory; classificationConfidence: number; fallbackUsed: boolean; selected: string[]; candidates: Array<{ conceptId: string; slug: string | null; score: number | null; exclusion?: string }> } }>;
  jobs: Job[];
  images: GeneratedImage[];
  usage: UsageEvent[];
  totals: { cost: number; unpricedCalls: number; uncertainCalls: number };
}

export interface UsageSummary {
  range: { from: string; to: string; bucket: 'hour' | 'day' };
  kpis: {
    sessions: number;
    attemptedImages: number;
    succeededImages: number;
    failedJobs: number;
    totalCost: number;
    testCost: number;
    activeUsers: number;
    avgCostPerImage: number | null;
    avgCostPerSession: number | null;
    avgProcessingMs: number | null;
    successRate: number | null;
  };
  costBreakdown: Array<{ operation: string; cost: number; calls: number }>;
  costSources: Array<{ source: string; calls: number; cost: number }>;
  series: Array<{ t: string; succeeded: number; failed: number; other: number; cost: number }>;
  byModel: Array<{ model: string; provider: string; isMock: boolean; calls: number; failures: number; cost: number; inputTokens: number; outputTokens: number; images: number; billingUncertain: number }>;
  byConcept: Array<{ conceptId: string; name: string; attempted: number; succeeded: number; failed: number; cost: number }>;
  outcomes: { succeeded: number; failed: number; pending: number; cancelled: number };
}

export interface BotStatus {
  configured: boolean;
  connected: boolean;
  error: string | null;
  me: { id: number; username: string; first_name: string } | null;
  webhook: { url: string; pending_update_count: number; last_error_date?: number; last_error_message?: string } | null;
  expectedWebhookUrl: string | null;
  webhookMatches: boolean;
  lastUpdateAt: string | null;
  recentDeliveryFailures: Array<{ at: string; chatId: number; error: string }>;
  commands: Array<{ command: string; description: string }>;
  config: BotConfig;
}

export type { Limits, EngineSettings, BotConfig, ModelPricing, QualitySettings, NormalizedDimensions, SessionStatus, JobStatus };
