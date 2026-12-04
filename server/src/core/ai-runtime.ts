import { AppError, estimateCost, type AiTask, type ModelPricing, type ModelSnapshot, type UsageOperation, type UsageQuantities } from '../shared';
import { isProviderError, type AiProvider, type ProviderFactory } from '../ai';
import type { Clock, Store } from './ports';

export interface ResolvedModel {
  provider: AiProvider;
  model: string;
  snapshot: ModelSnapshot;
  pricing: ModelPricing | null;
}

const TASK_CAPABILITY = { analysis: 'analysis', transcription: 'transcription', image: 'image' } as const;

/**
 * Resolves AI providers/models from the global AI Control configuration.
 * Models are selected ONLY here (never per Concept).
 */
export class AiRuntime {
  constructor(
    private readonly store: Store,
    private readonly factory: ProviderFactory,
    private readonly clock: Clock,
  ) {}

  async build(providerId: string, snapshot?: ModelSnapshot): Promise<AiProvider> {
    const cfg = await this.store.getProvider(providerId);
    if (!cfg) throw new AppError('PROVIDER_NOT_CONFIGURED', 'The configured AI provider no longer exists');
    if (!cfg.enabled) throw new AppError('PROVIDER_NOT_CONFIGURED', `AI provider "${cfg.name}" is disabled`);
    const endpoint = snapshot?.endpoint ?? { baseUrl: cfg.baseUrl, organization: cfg.organization };
    if (endpoint.baseUrl !== cfg.baseUrl || endpoint.organization !== cfg.organization || (snapshot && snapshot.providerType !== cfg.type)) {
      throw new AppError('PROVIDER_NOT_CONFIGURED', 'The saved provider endpoint changed. Re-run with the current configuration.');
    }
    const apiKey = await this.store.getProviderSecret(providerId);
    try {
      return this.factory({ id: cfg.id, type: snapshot?.providerType ?? cfg.type, name: cfg.name, apiKey, ...endpoint });
    } catch (e) {
      throw new AppError('PROVIDER_NOT_CONFIGURED', (e as Error).message);
    }
  }

  async forTask(task: AiTask): Promise<ResolvedModel> {
    const settings = await this.store.getAiSettings();
    const role = settings.roles[task];
    if (!role) throw new AppError('PROVIDER_NOT_CONFIGURED', `No ${task} model is configured in Settings`);
    const config = await this.store.getProvider(role.providerId);
    if (!config) throw new AppError('PROVIDER_NOT_CONFIGURED', 'The configured AI provider no longer exists');
    const snapshot: ModelSnapshot = { providerId: config.id, providerType: config.type, model: role.model,
      endpoint: { baseUrl: config.baseUrl, organization: config.organization } };
    const provider = await this.build(role.providerId, snapshot);
    if (!provider.capabilities()[TASK_CAPABILITY[task]]) {
      throw new AppError('CAPABILITY_UNSUPPORTED', `Provider "${provider.name}" does not support ${task}`);
    }
    if (task === 'image' && !provider.imageCapabilities(role.model)) {
      throw new AppError('CAPABILITY_UNSUPPORTED', `"${role.model}" is not a supported image model for ${provider.name}`);
    }
    return {
      provider,
      model: role.model,
      snapshot,
      pricing: settings.pricing[role.model] ?? null,
    };
  }

  /** For queued jobs: use the model captured in the job snapshot, with current credentials. */
  async forSnapshot(snapshot: ModelSnapshot): Promise<ResolvedModel> {
    const settings = await this.store.getAiSettings();
    const provider = await this.build(snapshot.providerId, snapshot);
    return { provider, model: snapshot.model, snapshot, pricing: settings.pricing[snapshot.model] ?? null };
  }

  /** Records one auditable usage event for one provider call (idempotent per key). */
  async recordUsage(args: {
    key: string;
    operation: UsageOperation;
    resolved: Pick<ResolvedModel, 'provider' | 'model' | 'pricing'>;
    quantities: UsageQuantities;
    durationMs: number;
    outcome: 'success' | 'failure';
    error?: unknown;
    refs: { sessionId?: string | null; jobId?: string | null; conceptId?: string | null; telegramUserId?: string | null };
  }): Promise<number | null> {
    const est = args.outcome === 'success' ? estimateCost(args.resolved.pricing, args.quantities) : { cost: null, source: 'unpriced' as const, pricingSnapshot: args.resolved.pricing };
    const billingUncertain = args.outcome === 'failure' && isProviderError(args.error) && args.error.billingUncertain;
    await this.store.recordUsage(
      {
        idempotencyKey: args.key,
        operation: args.operation,
        providerId: args.resolved.provider.id,
        providerType: args.resolved.provider.type,
        model: args.resolved.model,
        isMock: args.resolved.provider.isMock,
        sessionId: args.refs.sessionId ?? null,
        jobId: args.refs.jobId ?? null,
        conceptId: args.refs.conceptId ?? null,
        telegramUserId: args.refs.telegramUserId ?? null,
        inputTokens: args.quantities.inputTokens ?? null,
        imageInputTokens: args.quantities.imageInputTokens ?? null,
        outputTokens: args.quantities.outputTokens ?? null,
        imageCount: args.quantities.imageCount ?? null,
        audioSeconds: args.quantities.audioSeconds ?? null,
        costActual: null,
        costEstimated: est.cost,
        costSource: est.source,
        pricingSnapshot: est.pricingSnapshot,
        durationMs: args.durationMs,
        outcome: args.outcome,
        billingUncertain,
        errorKind: isProviderError(args.error) ? args.error.kind : args.error ? 'internal' : null,
      },
      this.clock.now(),
    );
    return est.cost;
  }
}
