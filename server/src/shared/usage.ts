import type { CostSource } from './types';

/**
 * Configurable pricing used for LOCAL cost estimates. Providers such as OpenAI report usage
 * quantities (tokens) but not billed amounts, so costs computed here are always labelled
 * "estimated" and stored together with the pricing snapshot used.
 */
export interface ModelPricing {
  currency: 'USD';
  /** USD per 1M text input tokens. */
  inputTokensPerMillion?: number | null;
  /** USD per 1M image input tokens (multimodal/image models). */
  imageInputTokensPerMillion?: number | null;
  /** USD per 1M output tokens (image output tokens for image models). */
  outputTokensPerMillion?: number | null;
  /** Flat USD per generated image — used only when token pricing cannot be applied. */
  perImage?: number | null;
  /** USD per audio minute — used for transcription when tokens are not reported. */
  perAudioMinute?: number | null;
  /** Where these numbers came from, e.g. "OpenAI pricing page, checked 2026-11-01". */
  reference: string;
}

export interface UsageQuantities {
  inputTokens?: number | null;
  imageInputTokens?: number | null;
  outputTokens?: number | null;
  imageCount?: number | null;
  audioSeconds?: number | null;
}

export interface CostEstimate {
  cost: number | null;
  source: CostSource;
  breakdown: Record<string, number>;
  pricingSnapshot: ModelPricing | null;
}

const per1M = (tokens: number, rate: number) => (tokens / 1_000_000) * rate;
const isNum = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

/**
 * Estimate the cost of one AI operation from reported quantities.
 * Never invents quantities: components whose quantity or rate is missing are skipped,
 * and if nothing can be priced the result is `unpriced` with cost null.
 */
export function estimateCost(pricing: ModelPricing | null | undefined, q: UsageQuantities): CostEstimate {
  if (!pricing) return { cost: null, source: 'unpriced', breakdown: {}, pricingSnapshot: null };
  const b: Record<string, number> = {};

  if (isNum(q.inputTokens) && isNum(pricing.inputTokensPerMillion)) b.inputTokens = per1M(q.inputTokens, pricing.inputTokensPerMillion);
  if (isNum(q.imageInputTokens) && q.imageInputTokens > 0) {
    const rate = isNum(pricing.imageInputTokensPerMillion) ? pricing.imageInputTokensPerMillion : pricing.inputTokensPerMillion;
    if (isNum(rate)) b.imageInputTokens = per1M(q.imageInputTokens, rate);
  }
  const outputPriced = isNum(q.outputTokens) && isNum(pricing.outputTokensPerMillion);
  if (outputPriced) b.outputTokens = per1M(q.outputTokens!, pricing.outputTokensPerMillion!);

  // Flat per-image pricing only when output tokens could not be priced (avoids double counting).
  if (!outputPriced && isNum(q.imageCount) && q.imageCount > 0 && isNum(pricing.perImage)) b.images = q.imageCount * pricing.perImage;

  // Per-minute audio pricing only when no token pricing was applied.
  if (!b.inputTokens && !outputPriced && isNum(q.audioSeconds) && isNum(pricing.perAudioMinute)) {
    b.audio = (q.audioSeconds / 60) * pricing.perAudioMinute;
  }

  const parts = Object.values(b);
  if (parts.length === 0) return { cost: null, source: 'unpriced', breakdown: {}, pricingSnapshot: pricing };
  const cost = Math.round(parts.reduce((s, x) => s + x, 0) * 1e6) / 1e6;
  return { cost, source: 'estimated', breakdown: b, pricingSnapshot: pricing };
}

export interface UsageTotalsInput {
  sessions: number;
  attemptedImages: number;
  succeededImages: number;
  failedJobs: number;
  totalCost: number;
  activeUsers: number;
  totalDurationMs: number;
  completedSessionsWithDuration: number;
}

export interface UsageKpis extends UsageTotalsInput {
  avgCostPerImage: number | null;
  avgCostPerSession: number | null;
  avgProcessingMs: number | null;
  successRate: number | null;
}

export function computeUsageKpis(t: UsageTotalsInput): UsageKpis {
  const finished = t.succeededImages + t.failedJobs;
  return {
    ...t,
    avgCostPerImage: t.succeededImages > 0 ? round(t.totalCost / t.succeededImages) : null,
    avgCostPerSession: t.sessions > 0 ? round(t.totalCost / t.sessions) : null,
    avgProcessingMs: t.completedSessionsWithDuration > 0 ? Math.round(t.totalDurationMs / t.completedSessionsWithDuration) : null,
    successRate: finished > 0 ? round(t.succeededImages / finished, 4) : null,
  };
}

function round(n: number, digits = 6): number {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

/** Reference prices seeded on first start. Admins must verify them in AI Control > Models. */
export const DEFAULT_PRICING: Record<string, ModelPricing> = {
  'gpt-4o-mini': { currency: 'USD', inputTokensPerMillion: 0.15, outputTokensPerMillion: 0.6, imageInputTokensPerMillion: 0.15, reference: 'Seeded default — verify against current provider pricing' },
  'gpt-4o-mini-transcribe': { currency: 'USD', perAudioMinute: 0.003, reference: 'Seeded default — verify against current provider pricing' },
  'whisper-1': { currency: 'USD', perAudioMinute: 0.006, reference: 'Seeded default — verify against current provider pricing' },
  'gpt-image-1': { currency: 'USD', inputTokensPerMillion: 5, imageInputTokensPerMillion: 10, outputTokensPerMillion: 40, reference: 'Seeded default — verify against current provider pricing' },
};
