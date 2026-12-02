import type { QualityPreset } from '../shared';

export type ImageSizing =
  | { mode: 'fixed'; sizes: Array<{ width: number; height: number }> }
  | { mode: 'flexible'; maxEdge: number; multipleOf: number; maxRatio: number; minPixels: number; maxPixels: number }
  | { mode: 'any'; maxEdge: number };

export interface ImageCapabilities {
  model: string;
  sizing: ImageSizing;
  /** Provider quality values, and how the Concept's quality preset maps onto them. */
  qualityLevels: string[];
  qualityMap: Record<QualityPreset, string | null>;
  referenceImages: { supported: boolean; max: number };
  /** Provider-native input fidelity control (OpenAI `input_fidelity`), if any. */
  inputFidelity: { supported: boolean; values: Array<'low' | 'high'>; note: string };
  outputFormats: string[];
  notes: string[];
}

export interface ProviderCapabilities {
  analysis: boolean;
  vision: boolean;
  pdfInput: boolean;
  transcription: boolean;
  image: boolean;
}

export type AnalysisPart =
  | { type: 'text'; text: string }
  | { type: 'image'; inputId: string; mime: string; data: Buffer }
  | { type: 'pdf'; inputId: string; filename: string; data: Buffer };

export interface AnalysisRequest {
  model: string;
  system: string;
  parts: AnalysisPart[];
  jsonSchema: Record<string, unknown>;
  schemaName: string;
  timeoutMs: number;
}

export interface TokenUsage {
  inputTokens: number | null;
  outputTokens: number | null;
  imageInputTokens?: number | null;
}

export interface AnalysisResult {
  json: unknown;
  usage: TokenUsage | null;
  model: string;
  durationMs: number;
}

export interface TranscriptionRequest {
  model: string;
  audio: Buffer;
  mime: string;
  filename: string;
  timeoutMs: number;
}

export interface TranscriptionResult {
  text: string;
  usage: (TokenUsage & { audioSeconds: number | null }) | null;
  model: string;
  durationMs: number;
}

export interface ImageRequest {
  model: string;
  prompt: string;
  width: number;
  height: number;
  quality: string | null;
  references: Array<{ data: Buffer; mime: string }>;
  inputFidelity: 'low' | 'high' | null;
  timeoutMs: number;
  /** Informational label (the Concept name); test doubles stamp it on their output. */
  label?: string;
}

export interface ImageResult {
  image: Buffer;
  mime: string;
  usage: TokenUsage & { imageCount: number };
  model: string;
  durationMs: number;
  providerRequestId: string | null;
}

export interface ConnectionTestResult {
  ok: boolean;
  message: string;
  latencyMs: number;
  models?: string[];
}

export interface AiProvider {
  readonly id: string;
  readonly type: string;
  readonly name: string;
  /** True only for automated-test doubles (tests/support); every production provider is false. */
  readonly isMock: boolean;
  capabilities(): ProviderCapabilities;
  /** null when the model is not an image model this adapter supports. */
  imageCapabilities(model: string): ImageCapabilities | null;
  analyze(req: AnalysisRequest): Promise<AnalysisResult>;
  transcribe(req: TranscriptionRequest): Promise<TranscriptionResult>;
  generateImage(req: ImageRequest): Promise<ImageResult>;
  testConnection(timeoutMs?: number): Promise<ConnectionTestResult>;
}

export type ProviderErrorKind =
  | 'auth'
  | 'rate_limit'
  | 'quota'
  | 'timeout'
  | 'unavailable'
  | 'bad_request'
  | 'content_policy'
  | 'invalid_response'
  | 'unsupported'
  | 'unknown';

const RETRYABLE: ProviderErrorKind[] = ['rate_limit', 'timeout', 'unavailable', 'unknown'];

export class ProviderError extends Error {
  readonly kind: ProviderErrorKind;
  readonly retryable: boolean;
  readonly status: number | null;
  /** The request may have been billed even though no result was received (e.g. timeout after send). */
  readonly billingUncertain: boolean;

  constructor(kind: ProviderErrorKind, message: string, opts: { status?: number | null; billingUncertain?: boolean; retryable?: boolean } = {}) {
    super(message);
    this.name = 'ProviderError';
    this.kind = kind;
    this.status = opts.status ?? null;
    this.retryable = opts.retryable ?? RETRYABLE.includes(kind);
    this.billingUncertain = opts.billingUncertain ?? false;
  }
}

export function isProviderError(e: unknown): e is ProviderError {
  return e instanceof ProviderError;
}

export interface ProviderConfigInput {
  id: string;
  type: string;
  name: string;
  apiKey?: string | null;
  baseUrl?: string | null;
  organization?: string | null;
}
