import type { CommercialDesignBrief, ConceptMetadata, OutputMode, ReferenceRole } from './commercial';

// Domain-level types shared by the backend and the admin web app.

export const SESSION_STATUSES = [
  'COLLECTING',
  'FINALIZING',
  'ANALYZING',
  'WAITING_FOR_CLARIFICATION',
  'QUEUED',
  'GENERATING',
  'COMPLETED',
  'PARTIALLY_COMPLETED',
  'FAILED',
  'CANCELLED',
] as const;
export type SessionStatus = (typeof SESSION_STATUSES)[number];

export const JOB_STATUSES = ['PENDING', 'PROCESSING', 'SUCCEEDED', 'FAILED', 'RETRYING', 'CANCELLED'] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

export const INPUT_KINDS = ['text', 'photo', 'image_document', 'voice', 'audio', 'document'] as const;
export type InputKind = (typeof INPUT_KINDS)[number];

export const DELIVERY_STATUSES = ['PENDING', 'SENDING', 'DELIVERED', 'FAILED', 'NOT_APPLICABLE'] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

export const VERSION_STATUSES = ['draft', 'published', 'superseded', 'archived'] as const;
export type VersionStatus = (typeof VERSION_STATUSES)[number];

export type QualityPreset = 'standard' | 'high';
export type ReferenceFidelity = 'low' | 'medium' | 'high';

/** The three — and only three — per-Concept quality settings. */
export interface QualitySettings {
  qualityPreset: QualityPreset;
  referenceFidelity: ReferenceFidelity;
  upscaling: boolean;
}

export const DEFAULT_QUALITY_SETTINGS: QualitySettings = {
  qualityPreset: 'standard',
  referenceFidelity: 'medium',
  upscaling: false,
};

export type AiTask = 'analysis' | 'transcription' | 'image';

export type UsageOperation =
  | 'analysis'
  | 'transcription'
  | 'image_generation'
  | 'test_generation'
  | 'connectivity_test';

export type CostSource = 'provider_reported' | 'estimated' | 'unpriced';

export type AdminRole = 'owner' | 'admin' | 'viewer';

export type Orientation = 'portrait' | 'landscape' | 'square';
export type LengthUnit = 'px' | 'cm' | 'mm' | 'in' | 'unknown';

export interface NormalizedDimensions {
  /** Requested width/height in the user's original unit (null when only a ratio was given). */
  originalWidth: number | null;
  originalHeight: number | null;
  originalUnit: LengthUnit | null;
  /** Reduced integer ratio, e.g. "5:7". */
  aspectRatio: string;
  ratioWidth: number;
  ratioHeight: number;
  /** width / height */
  ratioValue: number;
  orientation: Orientation;
  /** Physical size in millimetres when the user asked for a physical size. */
  physical: { widthMm: number; heightMm: number } | null;
  /** Requested pixel size when the user asked for pixels. */
  pixels: { width: number; height: number } | null;
  /** Where the decision came from. */
  source: DimensionSource;
}

export interface DimensionSource {
  kind: 'explicit' | 'named_format' | 'ratio' | 'default';
  /** Raw text that was matched, e.g. "50x70cm". */
  matchedText: string | null;
  /** Session input id the mention came from (null for default). */
  inputId: string | null;
  /** Human readable explanation of the precedence decision. */
  rule: string;
}

export interface ResolvedRequirements {
  description: string;
  contentRequirements: string[];
  visualReferences: Array<{ inputId: string; role: string; roles?: ReferenceRole[]; useAsReference: boolean }>;
  constraints: string[];
  warnings: string[];
  missingRequirements: string[];
  dimensions: NormalizedDimensions;
  commercial?: CommercialDesignBrief;
  outputMode?: OutputMode;
  productDimensions?: NormalizedDimensions;
  preserveComposition?: boolean;
  revisionInstructions?: string;
}

export interface ConceptSnapshot {
  conceptId: string;
  conceptName: string;
  versionId: string;
  versionNumber: number;
  prompt: string;
  quality: QualitySettings;
  metadata?: ConceptMetadata;
  slug?: string;
}

export interface ModelSnapshot {
  providerId: string;
  providerType: string;
  model: string;
  endpoint?: { baseUrl: string | null; organization: string | null };
}

export interface SizeAdjustment {
  strategy: 'native' | 'crop' | 'pad';
  requestedRatio: string;
  generatedWidth: number;
  generatedHeight: number;
  finalWidth: number;
  finalHeight: number;
  /** Fraction of the generated area removed (crop) or added (pad). */
  changedFraction: number;
  note: string;
}
