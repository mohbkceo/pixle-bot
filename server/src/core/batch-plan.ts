import {
  SERVICES, dailyLimit, resolveFromTexts, type ConceptSnapshot, type GenerationSettings, type Limits, type ModelPricing, type QualitySettings,
  type OutputMode, type ResolvedRequirements, type ServiceCategory,
} from '../shared';
import type { Store } from './ports';
import type { ConceptRec, ReferenceKey, SessionInputRec } from './records';

const pending = ['PENDING', 'PROCESSING', 'RETRYING'] as const;

/** perImage is the administrator's estimate for a full image call when reserving a budget. */
export function plannedImageCost(pricing: ModelPricing | null, count: number, attempts: number): number | null {
  return pricing?.perImage == null ? null : pricing.perImage * count * attempts;
}

export function previewEstimate(count: number, perImage: number, budget: number) {
  const estimate = count * perImage;
  if (!Number.isInteger(count) || count < 0 || !Number.isFinite(perImage) || perImage < 0 || !Number.isFinite(budget) || budget < 0 || estimate > budget + 1e-9) {
    throw new Error(`Estimated cost $${estimate.toFixed(2)} exceeds the preview budget of $${budget.toFixed(2)} or pricing is invalid`);
  }
  return estimate;
}

export async function checkBatchQuota(store: Store, userId: string, limits: Limits, now: Date, count: number, estimatedCost: number | null, dailyCount = count) {
  const since = new Date(now);
  since.setUTCHours(0, 0, 0, 0);
  const [today, processing, unfinished, spent, pendingCost, user] = await Promise.all([
    store.countUserJobs(userId, { createdSince: since }), store.countUserJobs(userId, { statuses: pending }),
    store.listUninitializedBatches(userId),
    limits.dailyCostBudgetUsd === null ? 0 : store.sumUserCost(userId, since),
    limits.dailyCostBudgetUsd === null ? 0 : store.sumPendingEstimates(userId), store.getTelegramUser(userId),
  ]);
  let reserved = 0;
  let reservedToday = 0;
  let reservedCost = 0;
  for (const batch of unfinished) {
    const existing = await store.listJobs({ batchId: batch.id });
    const missing = Math.max(0, batch.jobCount - existing.length);
    reserved += missing;
    if (+batch.createdAt >= +since) reservedToday += missing;
    reservedCost += (batch.reservedEstimateUsd ?? 0) * missing / batch.jobCount;
  }
  const quota = dailyLimit(user?.limitOverride, limits.dailyGenerationQuota);
  if (quota > 0 && today + reservedToday + dailyCount > quota) return 'daily';
  if (processing + reserved + count > limits.maxPendingGenerationsPerUser) return 'pending';
  if (limits.dailyCostBudgetUsd !== null && (estimatedCost === null || spent + pendingCost + reservedCost + estimatedCost > limits.dailyCostBudgetUsd)) return 'budget';
  return null;
}

export function presentationRequirements(requirements: ResolvedRequirements, mode: OutputMode | null, service: ServiceCategory, first: ConceptSnapshot, aspect?: 'automatic' | '1:1' | '16:9' | '9:16'): ResolvedRequirements {
  if (!mode) return requirements;
  const defaults = first.metadata?.suggestedAspectRatio ?? SERVICES[service].ratio;
  const layout = resolveFromTexts([], { defaultAspectRatio: defaults, missingPolicy: 'default' });
  const original = requirements.dimensions;
  const ownFraming = mode === 'photorealistic_mockup' && !!original.physical;
  const useDefault = original.source.kind === 'default' && service !== 'general' && (first.metadata?.suggestedAspectRatio || !aspect || aspect === 'automatic');
  return {
    ...requirements, outputMode: mode,
    dimensions: layout.status === 'resolved' && (ownFraming || useDefault) ? layout.dimensions : original,
    ...(original.physical ? { productDimensions: original } : {}),
  };
}

const referenceFidelity = { flexible: 'low', balanced: 'medium', strict: 'high' } as const;

export function effectiveConceptQuality(concept: ConceptRec, defaults?: Pick<GenerationSettings, 'qualityPreset' | 'referenceFidelity'>): QualitySettings {
  if (!defaults || !concept.inheritGenerationDefaults) return concept.quality;
  return { ...concept.quality, qualityPreset: defaults.qualityPreset, referenceFidelity: referenceFidelity[defaults.referenceFidelity] };
}

function referencePriority(ref: ReferenceKey) {
  if (ref.roles?.some((role) => ['brand_logo', 'existing_storefront', 'installation_environment'].includes(role))) return 0;
  if (ref.roles?.some((role) => ['product_photo', 'existing_artwork'].includes(role))) return 1;
  return 2;
}

export function userReferences(requirements: ResolvedRequirements, inputs: SessionInputRec[]): ReferenceKey[] {
  const files = new Map(inputs.map((input) => [input.id, input.file]));
  return requirements.visualReferences.flatMap((reference): ReferenceKey[] => {
    const file = files.get(reference.inputId);
    return reference.useAsReference && file ? [{
      inputId: reference.inputId, storageKey: file.storageKey, asset: file.asset, role: reference.role, roles: reference.roles, source: 'user',
    }] : [];
  }).sort((a, b) => referencePriority(a) - referencePriority(b));
}

export function conceptReferences(concept: ConceptRec, user: ReferenceKey[], limit: number): ReferenceKey[] {
  const gallery = (concept.gallery ?? []).filter((entry) => entry.enabled).sort((a, b) => b.priority - a.priority);
  return [
    ...user,
    ...gallery.map((entry): ReferenceKey => ({
      inputId: entry.id, storageKey: entry.storageKey, asset: entry.asset,
      role: `Concept inspiration only. ${entry.description}`,
      roles: [entry.role, 'design_inspiration'], source: 'concept',
    })),
  ].slice(0, limit);
}
