import { randomUUID } from 'node:crypto';
import {
  AppError,
  dailyLimit,
  DEFAULT_ROUTING,
  fallbackBrief,
  SERVICES,
  sanitizeUserText,
  type ModelSnapshot,
  type OutputMode,
  composeGenerationPrompt,
  deriveSessionOutcome,
  errorMessage,
  resolveFromTexts,
  sniffMedia,
  type NormalizedDimensions,
  type ResolvedRequirements,
  type SessionStatus,
} from '../shared';
import { applySizePlan, fitImageForStorage, isProviderError, makeThumbnail, normalizeReferenceImage, planImageSize, type ProcessedImage } from '../ai';
import { AiRuntime } from './ai-runtime';
import { InputAnalyzer, userTexts } from './analyzer';
import { checkBatchQuota, conceptReferences, effectiveConceptQuality, plannedImageCost, presentationRequirements, userReferences } from './batch-plan';
import { routeConcepts, snapshotConcept } from './concept-router';
import { addCommercialCopy } from '../ai/commercial-composition';
import { reviewCommercialText } from './commercial-quality';
import { caption, designActions, designCopy, designMenu, msg } from './telegram/messages';
import { TelegramApiError, type Clock, type JobQueue, type Logger, type ObjectStorage, type Store, type TelegramApi } from './ports';
import type { BatchRec, GeneratedImageRec, JobError, JobRec, ReferenceKey, SessionRec } from './records';

export interface OrchestratorDeps {
  store: Store;
  storage: ObjectStorage;
  queue: JobQueue;
  telegram: TelegramApi | ((namespace?: string) => Promise<TelegramApi>);
  ai: AiRuntime;
  logger: Logger;
  clock: Clock;
}

export interface ExecutionContext {
  /** Unique per execution (BullMQ job id + attempt + token). Keeps usage events one-per-provider-call. */
  executionId: string;
  finalAttempt: boolean;
}

export type GenerationResult = 'succeeded' | 'failed' | 'retry' | 'skipped';

export const MAX_DELIVERY_ATTEMPTS = 5;
const TERMINAL_SESSION: SessionStatus[] = ['COMPLETED', 'PARTIALLY_COMPLETED', 'FAILED'];
const FAILABLE_SESSION: SessionStatus[] = ['FINALIZING', 'ANALYZING', 'WAITING_FOR_CLARIFICATION', 'QUEUED', 'GENERATING'];
const COLLECTING_EXPIRY_MS = 72 * 3600_000;
const CANCELLED_RETENTION_MS = 24 * 3600_000;
/** Telegram Bot API upload limit for documents (50 MB), with headroom for the multipart envelope. */
const TELEGRAM_MAX_UPLOAD_BYTES = 49 * 1024 * 1024;
const STORAGE_PUT_ATTEMPTS = 3;
const STORAGE_RETRY_DELAY_MS = 500;

type Delivery = GeneratedImageRec['delivery'];
const pendingDelivery = (): Delivery => ({ status: 'PENDING', attempts: 0, leaseExpiresAt: null, telegramMessageId: null, error: null, deliveredAt: null });

/** Signals the worker to let the queue retry with backoff. */
export class RetryLaterError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RetryLaterError';
  }
}

/**
 * The Generation Orchestrator.
 *
 * Session finalized -> analysis job -> structured requirements + resolved dimensions
 *   -> snapshot enabled Concepts' published versions -> ONE batch -> ONE independent job per Concept
 *   -> each job: generate -> post-process -> store -> usage -> deliver.
 *
 * Every step is safe to execute more than once: state changes are conditional writes, batches and
 * jobs have uniqueness keys, images are unique per job, and Telegram sends are claimed per image.
 */
export class Orchestrator {
  readonly analyzer: InputAnalyzer;

  constructor(private readonly d: OrchestratorDeps) {
    this.analyzer = new InputAnalyzer({ store: d.store, storage: d.storage, ai: d.ai, logger: d.logger });
  }

  private now(): Date {
    return this.d.clock.now();
  }

  private sessionTelegram(session: SessionRec) {
    return typeof this.d.telegram === 'function' ? this.d.telegram(session.telegramNamespace) : this.d.telegram;
  }

  private async notify(session: SessionRec, text: string): Promise<void> {
    try {
      await (await this.sessionTelegram(session)).sendMessage(session.chatId, text);
    } catch (e) {
      this.d.logger.warn({ chatId: session.chatId, err: errorMessage(e) }, 'telegram notify failed');
    }
  }

  // ------------------------------------------------------------------ analysis

  async runAnalysis(sessionId: string, ctx: ExecutionContext): Promise<'skipped' | 'clarify' | 'queued' | 'failed'> {
    const { engine, routing } = await this.d.store.getAiSettings();
    const leaseUntil = new Date(this.now().getTime() + engine.requestTimeoutMs * 3 + 60_000);
    const session = await this.d.store.claimAnalysis(sessionId, leaseUntil, this.now());
    if (!session) return 'skipped';
    try {
      const dedupeKey = `${sessionId}-initial`;
      const existing = await this.d.store.getBatchByKey(dedupeKey);
      if (existing?.plan) {
        await this.resumeBatch(existing, session, ['ANALYZING'], 'QUEUED');
        return 'queued';
      }
      const inputs = (await this.d.store.listInputs(sessionId)).filter((i) => i.seq <= (session.finalInputCount ?? 0));
      if (inputs.length < (session.finalInputCount ?? 0)) {
        throw new AppError('SERVICE_UNAVAILABLE', 'Some inputs are still being stored', { retryable: true });
      }
      const bot = await this.d.store.getBotSettings();
      if (session.revisionOf) {
        const original = await this.ownedOriginal(session);
        await this.analyzer.transcribe(session, inputs, [], ctx.finalAttempt, engine.requestTimeoutMs, ctx.executionId);
        await this.analyzer.extractDocuments(inputs);
        if (!session.variation && !userTexts(inputs).length) {
          await this.failSession(session, 'No readable revision instructions', designCopy(session.locale).revision);
          return 'failed';
        }
        const requirements = original.batch.requirements;
        await this.d.store.updateSession(sessionId, {
          analysis: { requirements, analysisModel: null, analysisSource: 'fallback', completedAt: this.now() },
        });
        const batch = await this.createBatch(session, requirements, { kind: 'initial', createdBy: 'system', dedupeKey, from: ['ANALYZING'], to: 'QUEUED' });
        return batch ? 'queued' : 'failed';
      }
      const outcome = await this.analyzer.analyze(session, inputs, {
        execKey: ctx.executionId,
        finalAttempt: ctx.finalAttempt,
        bot: bot.config, aspectRatio: bot.generation?.aspectRatio,
        routing,
        timeoutMs: engine.requestTimeoutMs,
      });

      if (outcome.status === 'clarify') {
        const s = await this.d.store.transitionSession(sessionId, ['ANALYZING'], 'WAITING_FOR_CLARIFICATION', {
          clarification: { question: outcome.question, candidates: outcome.candidates, askedAt: this.now(), attempt: session.analysisAttempt, sent: false },
          analysisLeaseUntil: null,
        });
        if (s) {
          await this.notify(s, msg.clarification(outcome.question));
          await this.d.store.updateSession(sessionId, { clarification: { ...s.clarification!, sent: true } });
        }
        return 'clarify';
      }

      await this.d.store.updateSession(sessionId, {
        analysis: { requirements: outcome.requirements, analysisModel: outcome.model, analysisSource: outcome.source, completedAt: this.now() },
        clarification: null,
      });
      const fresh = (await this.d.store.getSession(sessionId))!;
      const batch = await this.createBatch(fresh, outcome.requirements, { kind: 'initial', createdBy: 'system', dedupeKey: `${sessionId}-initial`, from: ['ANALYZING'], to: 'QUEUED' });
      return batch ? 'queued' : 'failed';
    } catch (e) {
      await this.d.store.updateSession(sessionId, { analysisLeaseUntil: null });
      if ((await this.d.store.getBatchByKey(`${sessionId}-initial`))?.plan) {
        throw new RetryLaterError('The saved generation plan will be resumed after a persistence interruption');
      }
      const retryable = (e instanceof AppError && e.retryable) || (isProviderError(e) && e.retryable);
      if (retryable && !ctx.finalAttempt) throw new RetryLaterError(errorMessage(e));
      this.d.logger.error({ sessionId, err: errorMessage(e) }, 'analysis failed');
      await this.failSession(session, `Analysis failed: ${errorMessage(e)}`, e instanceof AppError && e.code === 'PROVIDER_NOT_CONFIGURED' ? msg.notConfigured : msg.failed('the analysis step failed.'));
      return 'failed';
    }
  }

  async failSession(session: SessionRec, reason: string, userMessage: string | null): Promise<void> {
    const s = await this.d.store.transitionSession(session.id, FAILABLE_SESSION, 'FAILED', {
      failureReason: reason.slice(0, 1000),
      completedAt: this.now(),
      analysisLeaseUntil: null,
      durationMs: session.finalizedAt ? this.now().getTime() - session.finalizedAt.getTime() : null,
    });
    if (s && userMessage) await this.notify(s, userMessage);
  }

  // ------------------------------------------------------------------ batches

  async createBatch(
    session: SessionRec,
    requirements: ResolvedRequirements,
    opts: { kind: 'initial' | 'rerun'; createdBy: string; dedupeKey: string; from: SessionStatus[]; to: SessionStatus },
  ): Promise<BatchRec | null> {
    const existing = await this.d.store.getBatchByKey(opts.dedupeKey);
    if (existing?.plan) return this.resumeBatch(existing, session, opts.from, opts.to);
    const [{ engine, routing = DEFAULT_ROUTING }, bot, concepts, inputs] = await Promise.all([
      this.d.store.getAiSettings(), this.d.store.getBotSettings(), this.d.store.listConcepts({ includeArchived: true }), this.d.store.listInputs(session.id),
    ]);
    const candidates = await Promise.all(concepts.map(async (concept) => ({
      concept, version: concept.publishedVersionId ? await this.d.store.getVersion(concept.publishedVersionId) : null,
    })));
    const rawText = userTexts(inputs).map(({ text }) => text).join('\n');
    const generation = bot.generation;
    const effectiveRouting = generation ? { ...routing, defaultCount: generation.designsPerRequest, maxCount: generation.designsPerRequest } : routing;
    const route = routeConcepts(requirements.commercial ?? fallbackBrief(rawText), candidates, effectiveRouting, { service: session.requestedService, conceptId: session.requestedConceptId ?? undefined }, rawText, generation?.designsPerRequest);
    let model;
    let pricing;
    let references: ReferenceKey[];
    let plannedEngine = engine;
    let selections: NonNullable<BatchRec['plan']>['selections'];
    if (session.revisionOf) {
      const original = await this.ownedOriginal(session);
      const { job, image, batch } = original;
      if (!job.model || !batch) throw new AppError('CONFLICT', 'The original design has no reusable plan');
      model = job.model;
      pricing = batch.plan?.pricing ?? (await this.d.ai.forSnapshot(model)).pricing;
      plannedEngine = { ...engine, ...batch.plan?.engine };
      const brief = batch.requirements;
      const changes = rawText.trim();
      const direction = session.variation
        ? 'Create one fresh composition of the same design, preserving the brand, copy, service, materials, and physical dimensions.'
        : `Change only what is requested in this revision data: ${JSON.stringify(sanitizeUserText(changes, 3000))}. Keep the remainder of the supplied design consistent.`;
      requirements = { ...brief, description: brief.description, revisionInstructions: direction, preserveComposition: !session.variation };
      const originalRef: ReferenceKey = { inputId: image.id, storageKey: image.storageKey, asset: image.asset, role: 'Original design to revise', roles: ['existing_artwork'], source: 'original' };
      references = [originalRef, ...job.referenceKeys.filter((ref) => ref.inputId !== image.id && ref.role !== 'Original design to revise'), ...userReferences(requirements, inputs)].slice(0, routing.referenceLimit);
      selections = [{ concept: job.concept, references, size: batch.plan?.selections.find((selection) => selection.concept.conceptId === job.conceptId)?.size }];
      route.decision.selected = [job.conceptId];
      route.decision.primaryService = batch.plan?.routing.primaryService ?? job.concept.metadata?.category ?? 'general';
      route.decision.outputMode = brief.outputMode ?? null;
      route.decision.fallbackUsed = false;
      route.decision.candidates = [];
    } else {
      if (route.selected.length === 0) {
        if (opts.kind === 'initial') {
          await this.failSession(session, 'No eligible concept or enabled fallback', msg.noConcepts);
          return null;
        }
        throw new AppError('CONFLICT', 'No eligible concept or enabled fallback');
      }
      const image = await this.d.ai.forTask('image');
      model = image.snapshot;
      pricing = image.pricing;
      const referenceLimit = Math.min(routing.referenceLimit, image.provider.imageCapabilities(image.model)?.referenceImages.max ?? 0);
      references = userReferences(requirements, inputs);
      const requiredReferences = references.filter((ref) => ref.roles?.some((role) => ['brand_logo', 'existing_storefront', 'installation_environment'].includes(role)));
      if (route.decision.outputMode && requiredReferences.length > referenceLimit) {
        throw new AppError('CAPABILITY_UNSUPPORTED', 'The available reference slots cannot fit all required branding and installation images');
      }
      selections = route.selected.map(({ concept, version }) => ({
        concept: snapshotConcept({ ...concept, quality: effectiveConceptQuality(concept, generation) }, version),
        references: conceptReferences(concept, references, referenceLimit),
      }));
      requirements = presentationRequirements(requirements, route.decision.outputMode, route.decision.primaryService, selections[0]!.concept, generation?.aspectRatio);
      const caps = image.provider.imageCapabilities(image.model)!;
      selections = selections.map((selection) => ({ ...selection, size: planImageSize(requirements.dimensions, caps, selection.concept.quality.qualityPreset) }));
    }
    const callCount = plannedEngine.maxRetries + 1 + (routing.validateQuality ? routing.maxQualityRegenerations : 0);
    const estimatedCost = plannedImageCost(pricing, selections.length, callCount);
    const result = await this.d.store.withUserQuota(session.telegramUserId, async () => {
      const previous = await this.d.store.getBatchByKey(opts.dedupeKey);
      if (previous?.plan) return { batch: previous, rejected: null };
      const rejected = await checkBatchQuota(this.d.store, session.telegramUserId, bot.limits, this.now(), selections.length, estimatedCost);
      if (rejected) return { batch: null, rejected };
      if (session.revisionOf && await this.d.store.countDesignRevisions(session.revisionOf) >= routing.revisionLimit) {
        return { batch: null, rejected: 'revision' as const };
      }
      const { batch } = await this.d.store.createBatchIfAbsent({
        sessionId: session.id, kind: opts.kind, dedupeKey: opts.dedupeKey, requirements, referenceKeys: references,
        telegramUserId: session.telegramUserId, parentImageId: session.revisionOf,
        reservedEstimateUsd: estimatedCost ?? undefined, jobCount: selections.length, createdBy: opts.createdBy,
        plan: { selections, routing: route.decision, model, pricing, engine: plannedEngine },
        ackSentAt: null, summarySentAt: null,
      });
      await this.initializeJobs(batch, session);
      return { batch, rejected: null };
    });
    if (!result.batch) {
      const message = result.rejected === 'daily' ? msg.quotaReached(dailyLimit((await this.d.store.getTelegramUser(session.telegramUserId))?.limitOverride, bot.limits.dailyGenerationQuota))
        : result.rejected === 'pending' ? msg.pendingLimit(bot.limits.maxPendingGenerationsPerUser)
          : result.rejected === 'revision' ? 'The revision limit for this design has been reached.' : msg.budgetReached;
      if (opts.kind === 'rerun') throw new AppError('CONFLICT', message);
      await this.failSession(session, message, message);
      return null;
    }
    return this.resumeBatch(result.batch, session, opts.from, opts.to);
  }

  private async ownedOriginal(session: SessionRec) {
    const image = session.revisionOf ? await this.d.store.getImage(session.revisionOf) : null;
    if (!image || image.isTest || image.telegramUserId !== session.telegramUserId) throw new AppError('NOT_FOUND', 'Design not found');
    const job = await this.d.store.getJob(image.jobId);
    const batch = image.batchId ? await this.d.store.getBatch(image.batchId) : null;
    if (!job || !batch) throw new AppError('NOT_FOUND', 'Original design plan not found');
    return { image, job, batch };
  }

  private async initializeJobs(batch: BatchRec, session: SessionRec) {
    const plan = batch.plan;
    if (!plan) throw new AppError('INTERNAL_ERROR', 'Batch has no generation plan');
    const jobs = await this.d.store.createJobsIfAbsent(plan.selections.map(({ concept, references }) => ({
      batchId: batch.id, sessionId: session.id, telegramUserId: session.telegramUserId, conceptId: concept.conceptId, concept,
      model: plan.model, status: 'PENDING', attempts: 0, maxAttempts: plan.engine.maxRetries + 1, manualRetries: 0,
      estimatedCostUsd: batch.reservedEstimateUsd === undefined ? undefined : batch.reservedEstimateUsd / batch.jobCount,
      leaseExpiresAt: null, finalPrompt: null, error: null, referenceKeys: references, isTest: false, testRequirements: null,
      imageId: null, cost: null, costSource: null, startedAt: null, finishedAt: null, durationMs: null, createdBy: batch.createdBy,
    })));
    await this.d.store.markBatchInitialized(batch.id, this.now());
    return jobs;
  }

  private async resumeBatch(batch: BatchRec, session: SessionRec, from: SessionStatus[], to: SessionStatus) {
    const current = await this.d.store.getBatch(batch.id) ?? batch;
    const jobs = current.jobsInitializedAt
      ? await this.d.store.listJobs({ batchId: batch.id })
      : await this.d.store.withUserQuota(session.telegramUserId, () => this.initializeJobs(batch, session));
    await this.d.store.transitionSession(session.id, from, to, { analysisLeaseUntil: null, ...(batch.kind === 'rerun' ? { completedAt: null } : {}) });
    for (const job of jobs) {
      if (job.status === 'PENDING') {
        try {
          await this.d.queue.enqueueGeneration(job.id, `gen-${job.id}-0`, job.maxAttempts, batch.plan!.engine.retryBackoffMs);
        } catch (error) {
          this.d.logger.warn({ jobId: job.id, err: errorMessage(error) }, 'generation enqueue delayed; recovery will retry');
        }
      }
    }
    if (batch.kind === 'initial' && (await this.d.store.markBatchFlag(batch.id, 'ackSentAt', this.now()))) {
      await this.notify(session, batch.requirements.outputMode
        ? designCopy(session.locale).generating(jobs.length)
        : msg.analysisDone(batch.requirements.dimensions, jobs.length, batch.requirements.warnings));
    }
    return batch;
  }

  // ------------------------------------------------------------------ generation

  async runGeneration(jobId: string, ctx: ExecutionContext): Promise<GenerationResult> {
    const settings = await this.d.store.getAiSettings();
    const pendingJob = await this.d.store.getJob(jobId);
    const batch = pendingJob?.batchId ? await this.d.store.getBatch(pendingJob.batchId) : null;
    const engine = batch?.plan?.engine ?? settings.engine;
    const startedAt = this.now();
    const job = await this.d.store.claimJob(jobId, new Date(startedAt.getTime() + engine.requestTimeoutMs * (batch?.plan?.routing.configuration.validateQuality ? 4 : 1) + 120_000), startedAt);
    if (!job) return 'skipped';
    if (job.sessionId && !job.isTest) await this.d.store.transitionSession(job.sessionId, ['QUEUED'], 'GENERATING');

    // A previous execution may have stored the result and crashed before completing: finish without regenerating.
    const existing = await this.d.store.getImageByJob(job.id);
    if (existing) {
      await this.completeJob(job, existing);
      return 'succeeded';
    }

    if (job.providerStarted) return this.failJob(job, new AppError('SERVICE_UNAVAILABLE', 'Previous image call was interrupted after submission'), { billingUncertain: true });

    let resolved;
    try {
      resolved = await this.d.ai.forSnapshot(job.model);
      if (batch?.plan) resolved.pricing = batch.plan.pricing;
    } catch (e) {
      return this.failJob(job, e);
    }

    const requirements = job.isTest ? job.testRequirements : batch?.requirements;
    if (!requirements) return this.failJob(job, new AppError('INTERNAL_ERROR', 'Generation batch requirements are missing'));
    const caps = resolved.provider.imageCapabilities(resolved.model);
    if (!caps) return this.failJob(job, new AppError('CAPABILITY_UNSUPPORTED', `"${resolved.model}" is not a supported image model`));

    const quality = job.concept.quality;
    const plan = batch?.plan?.selections.find((item) => item.concept.conceptId === job.conceptId)?.size
      ?? planImageSize(requirements.dimensions, caps, quality.qualityPreset);
    const refs: Array<{ data: Buffer; mime: string }> = [];
    const referenceGuide: ReferenceKey[] = [];
    const logos: Array<{ data: Buffer }> = [];
    const brief = requirements.commercial;
    const hybrid = requirements.outputMode === 'flat_design' && !!brief && !batch?.parentImageId
      && (brief.exactTexts.length > 0 || brief.brandAssets.length > 0);
    if (caps.referenceImages.supported || hybrid) {
      for (const ref of job.referenceKeys.slice(0, Math.max(caps.referenceImages.max, hybrid ? job.referenceKeys.length : 0))) {
        try {
          const data = await this.d.storage.get(ref);
          const brand = ref.source !== 'concept' && (ref.roles?.includes('brand_logo') || brief?.brandAssets.includes(ref.inputId));
          if (hybrid && brand) logos.push({ data });
          if (caps.referenceImages.supported && refs.length < caps.referenceImages.max && !(hybrid && brand)) {
            const normalized = await normalizeReferenceImage(data, 2048, !!brand);
            refs.push({ data: normalized.data, mime: normalized.mime });
            referenceGuide.push(ref);
          }
        } catch (error) {
          this.d.logger.warn({ jobId, inputId: ref.inputId, err: errorMessage(error) }, 'reference image skipped');
          if (batch?.parentImageId === ref.inputId || ref.source !== 'concept' && ref.roles?.some((role) => ['brand_logo', 'existing_storefront', 'installation_environment'].includes(role))) {
            return this.failJob(job, new AppError('SERVICE_UNAVAILABLE', 'A required reference image is unavailable', { retryable: true }));
          }
        }
      }
    }
    if (batch?.parentImageId && !referenceGuide.some((ref) => ref.inputId === batch.parentImageId)) {
      return this.failJob(job, new AppError('CAPABILITY_UNSUPPORTED', 'The original image is required for a revision'));
    }
    if (!caps.referenceImages.supported && job.referenceKeys.some((ref) =>
      ref.source !== 'concept' && ref.roles?.some((role) => ['existing_storefront', 'installation_environment', 'brand_logo'].includes(role) && !(role === 'brand_logo' && hybrid)))) {
      return this.failJob(job, new AppError('CAPABILITY_UNSUPPORTED', 'The selected model cannot preserve the required references'));
    }
    const inputFidelity = caps.inputFidelity.supported && refs.length > 0 ? (quality.referenceFidelity === 'low' ? 'low' : 'high') : null;
    const operation = job.isTest ? 'test_generation' : 'image_generation';
    const usageRefs = { sessionId: job.sessionId, jobId: job.id, conceptId: job.conceptId, telegramUserId: job.telegramUserId };
    const output = async (attempt: number, correction?: string) => {
      const prompt = composeGenerationPrompt({
        globalInstructions: engine.globalInstructions, requirements, conceptPrompt: job.concept.prompt,
        dimensions: requirements.dimensions, referenceCount: refs.length, referenceFidelity: quality.referenceFidelity,
        compositionNote: plan.compositionNote, outputMode: requirements.outputMode, commercial: brief,
        productDimensions: requirements.productDimensions, referenceGuide, hybrid, correction,
        revisionInstructions: requirements.revisionInstructions,
        preserveComposition: requirements.preserveComposition,
      });
      await this.d.store.updateJob(job.id, { finalPrompt: prompt, startedAt: job.startedAt ?? startedAt, providerStarted: true });
      const t0 = Date.now();
      const key = `gen-${job.id}-${ctx.executionId}${attempt ? `-quality-${attempt}` : ''}`;
      try {
        const result = await resolved.provider.generateImage({
          model: resolved.model, prompt, width: plan.requestWidth, height: plan.requestHeight, quality: caps.qualityMap[quality.qualityPreset],
          references: refs, inputFidelity, timeoutMs: engine.requestTimeoutMs, label: job.concept.conceptName,
        });
        await this.d.ai.recordUsage({
          key, operation, resolved, quantities: result.usage, durationMs: result.durationMs, outcome: 'success', refs: usageRefs,
        });
        return result.image;
      } catch (error) {
        if (isProviderError(error)) {
          await this.d.ai.recordUsage({ key, operation, resolved, quantities: {}, durationMs: Date.now() - t0, outcome: 'failure', error, refs: usageRefs });
        }
        throw error;
      }
    };
    let buffer: Buffer;
    try {
      buffer = await output(0);
    } catch (error) {
      return this.failJob(job, error);
    }
    const routing = batch?.plan?.routing.configuration;
    let qualityWarnings: string[] = [];
    if (!hybrid && brief?.exactTexts.length && routing?.validateQuality && !batch?.parentImageId) {
      const review = await reviewCommercialText(this.d.ai, job, buffer, brief, engine.requestTimeoutMs, ctx.executionId);
      qualityWarnings = review.warnings;
      if (review.mismatch && routing.maxQualityRegenerations > 0) {
        try {
          const replacement = await output(1, 'Review the supplied exact wording character by character before rendering. Correct misspellings and use a simpler typeset treatment when needed.');
          const second = await reviewCommercialText(this.d.ai, job, replacement, brief, engine.requestTimeoutMs, ctx.executionId + '-second');
          if (second.warnings.length === 0) {
            buffer = replacement;
            qualityWarnings = [];
          }
        } catch {
          qualityWarnings.push('The optional lettering correction could not be completed.');
        }
      }
    }

    let processed: ProcessedImage;
    try {
      processed = await applySizePlan(buffer, plan, requirements.dimensions, { upscale: quality.upscaling });
      if (hybrid && brief) {
        try {
          if (logos.length < brief.brandAssets.length || logos.length > 3) throw new Error('Brand assets exceed the layout limit');
          processed.buffer = await addCommercialCopy(processed.buffer, processed.width, processed.height, brief, logos);
        } catch (error) {
          this.d.logger.warn({ jobId, err: errorMessage(error) }, 'required copy could not fit the artboard');
          return this.failJob(job, new AppError('VALIDATION_ERROR', 'Exact lettering or logo could not fit the raster design. Use a larger size or shorten the supplied copy.'));
        }
      }
    } catch (error) {
      return this.failJob(job, new AppError('SERVICE_UNAVAILABLE', `Result could not be processed: ${errorMessage(error)}`));
    }

    if (!job.isTest && requirements.outputMode) {
      // Persist routed results before attaching image-specific actions or sending them to Telegram.
      let stored: GeneratedImageRec;
      try {
        stored = await this.storeResult(job, processed, requirements.dimensions, pendingDelivery(), qualityWarnings);
      } catch (error) {
        return this.failJob(job, new AppError('SERVICE_UNAVAILABLE', `Result could not be stored: ${errorMessage(error)}`));
      }
      if (processed.buffer.length <= TELEGRAM_MAX_UPLOAD_BYTES) {
        const claimed = await this.d.store.claimDelivery(stored.id, new Date(this.now().getTime() + 180_000), this.now());
        if (claimed) {
          const delivery = await this.deliverNow(job, processed, requirements, qualityWarnings, stored.id);
          await this.d.store.updateDelivery(stored.id, delivery);
        }
      }
      await this.completeJob(job, stored);
      return 'succeeded';
    }

    // Keep legacy immediate delivery for installations that use it without commercial routing.
    const delivery: Delivery = job.isTest ? { ...pendingDelivery(), status: 'NOT_APPLICABLE' }
      : await this.deliverNow(job, processed, requirements, qualityWarnings);
    let image: GeneratedImageRec;
    try {
      image = await this.storeResult(job, processed, requirements.dimensions, delivery, qualityWarnings);
    } catch (error) {
      const delivered = delivery.status === 'DELIVERED';
      return this.failJob(job, new AppError('SERVICE_UNAVAILABLE',
        `Result could not be processed or stored: ${errorMessage(error)}${delivered ? ' (the image was delivered to Telegram)' : ''}`),
        { deliveredMessageId: delivery.telegramMessageId });
    }
    await this.completeJob(job, image);
    return 'succeeded';
  }

  /** Sends a freshly generated result straight to the user's chat. Never throws: failures are left for the delivery queue. */
  private async deliverNow(job: JobRec, processed: ProcessedImage, requirements: ResolvedRequirements, warnings: string[], imageId?: string): Promise<Delivery> {
    const pending = pendingDelivery();
    // Too big for Telegram as-is: the delivery queue sends the (smaller) stored copy instead.
    if (processed.buffer.length > TELEGRAM_MAX_UPLOAD_BYTES) return pending;
    const session = job.sessionId ? await this.d.store.getSession(job.sessionId) : null;
    if (!session) return pending;
    const user = await this.d.store.getTelegramUser(session.telegramUserId);
    if (user?.status === 'blocked') return { ...pending, status: 'FAILED', attempts: MAX_DELIVERY_ATTEMPTS, error: 'User is blocked' };
    try {
      const sent = await this.sendResult(session, job, processed.buffer, 'image/png', processed.width, processed.height, requirements.dimensions, requirements.outputMode ? designCopy(session.locale).labels[requirements.outputMode] : undefined, warnings.length ? designCopy(session.locale).review : undefined, imageId ? designActions(imageId, session.locale) : undefined);
      return { ...pending, status: 'DELIVERED', attempts: 1, telegramMessageId: sent.messageId, deliveredAt: this.now() };
    } catch (e) {
      const retryable = e instanceof TelegramApiError ? e.retryable : true;
      this.d.logger.warn({ jobId: job.id, err: errorMessage(e), retryable }, 'immediate telegram delivery failed; left for the delivery queue');
      await this.d.store.noteDeliveryFailure({ at: this.now(), chatId: session.chatId, error: errorMessage(e).slice(0, 300) });
      return { ...pending, status: 'FAILED', attempts: retryable ? 1 : MAX_DELIVERY_ATTEMPTS, error: errorMessage(e).slice(0, 500) };
    }
  }

  private async storeResult(job: JobRec, processed: ProcessedImage, dims: NormalizedDimensions, delivery: Delivery, qualityWarnings: string[]): Promise<GeneratedImageRec> {
    const base = job.isTest ? `tests/${job.id}` : `outputs/${job.sessionId}/${job.id}`;
    const stored = await fitImageForStorage(processed.buffer, this.d.storage.maxImageBytes ?? Number.POSITIVE_INFINITY);
    if (stored.reencoded) {
      this.d.logger.info({ jobId: job.id, originalBytes: processed.buffer.length, storedBytes: stored.buffer.length, ...stored.reencoded }, 'output re-encoded to fit the storage limit');
    }
    const thumb = await makeThumbnail(processed.buffer);
    const key = `${base}.${stored.ext}`;
    const asset = await this.putWithRetry(key, stored.buffer, stored.mime);
    const thumbAsset = await this.putWithRetry(`${base}.thumb.webp`, thumb, 'image/webp');
    return this.d.store.upsertImageForJob({
      jobId: job.id,
      sessionId: job.sessionId,
      batchId: job.batchId,
      conceptId: job.conceptId,
      telegramUserId: job.telegramUserId,
      storageKey: key,
      thumbKey: `${base}.thumb.webp`,
      asset,
      thumbAsset,
      mime: stored.mime,
      width: stored.width,
      height: stored.height,
      bytes: stored.buffer.length,
      dimensions: dims,
      adjustment: processed.adjustment,
      qualityWarnings,
      upscaled: processed.upscaled,
      effectiveDpi: processed.effectiveDpi,
      isTest: job.isTest,
      delivery,
    });
  }

  /** Uploads are idempotent (same key overwrites), so transient failures are retried in place. */
  private async putWithRetry(key: string, data: Buffer, mime: string) {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.d.storage.put(key, data, mime);
      } catch (e) {
        if (attempt >= STORAGE_PUT_ATTEMPTS) throw e;
        this.d.logger.warn({ key, attempt, err: errorMessage(e) }, 'storage upload failed; retrying');
        await new Promise((r) => setTimeout(r, STORAGE_RETRY_DELAY_MS * attempt));
      }
    }
  }

  private async sendResult(session: SessionRec, job: JobRec, buf: Buffer, mime: string, width: number, height: number, dims: NormalizedDimensions, label?: string, warning?: string, buttons?: ReturnType<typeof designActions>) {
    const cap = [caption(job.concept.conceptName, dims, job.manualRetries > 0), label, warning].filter(Boolean).join('\n');
    const asDocument = !!dims.physical || Math.max(width, height) > 2560 || buf.length > 9_500_000 || width + height > 10000;
    const ext = mime === 'image/jpeg' ? 'jpg' : mime === 'image/webp' ? 'webp' : 'png';
    const filename = `${job.concept.conceptName.replace(/[^\w-]+/g, '_').slice(0, 40) || 'image'}_${dims.aspectRatio.replace(':', 'x')}.${ext}`;
    const telegram = await this.sessionTelegram(session);
    return asDocument ? telegram.sendDocument(session.chatId, buf, filename, cap, { buttons }) : telegram.sendPhoto(session.chatId, buf, filename, cap, { buttons });
  }

  private async completeJob(job: JobRec, image: GeneratedImageRec): Promise<void> {
    const finishedAt = this.now();
    const cost = await this.d.store.sumJobCost(job.id);
    const done = await this.d.store.transitionJob(job.id, ['PROCESSING'], 'SUCCEEDED', {
      imageId: image.id,
      finishedAt,
      durationMs: finishedAt.getTime() - (job.startedAt ?? finishedAt).getTime(),
      leaseExpiresAt: null,
      error: null,
      cost,
      costSource: cost === null ? 'unpriced' : 'estimated',
    });
    if (!done) return;
    if (job.isTest) return;
    await this.d.store.incrementConceptGenerations(job.conceptId);
    await this.d.queue.enqueueDelivery(image.id, `deliver-${image.id}-${job.manualRetries}`);
    if (job.sessionId) await this.refreshSessionStatus(job.sessionId);
  }

  private async failJob(job: JobRec, e: unknown, extra: Partial<JobError> = {}): Promise<GenerationResult> {
    const retryable = (isProviderError(e) && e.retryable && !e.billingUncertain) || (e instanceof AppError && e.retryable);
    const error: JobError = {
      ...extra,
      code: isProviderError(e) ? e.kind : e instanceof AppError ? e.code : 'internal',
      message: errorMessage(e).slice(0, 800),
      retryable,
      billingUncertain: extra.billingUncertain ?? (isProviderError(e) && e.billingUncertain),
      at: this.now(),
    };
    if (retryable && job.attempts < job.maxAttempts) {
      await this.d.store.transitionJob(job.id, ['PROCESSING'], 'RETRYING', { error, leaseExpiresAt: null, providerStarted: false });
      return 'retry';
    }
    const cost = await this.d.store.sumJobCost(job.id);
    const finishedAt = this.now();
    await this.d.store.transitionJob(job.id, ['PROCESSING'], 'FAILED', {
      error, leaseExpiresAt: null, finishedAt, cost, costSource: cost === null ? 'unpriced' : 'estimated',
      durationMs: job.startedAt ? finishedAt.getTime() - job.startedAt.getTime() : null,
    });
    this.d.logger.warn({ jobId: job.id, concept: job.concept.conceptName, error: error.message }, 'generation job failed');
    if (job.sessionId && !job.isTest) await this.refreshSessionStatus(job.sessionId);
    return 'failed';
  }

  /** Recompute the session status from the jobs of its latest batch. */
  async refreshSessionStatus(sessionId: string): Promise<void> {
    const batches = await this.d.store.listBatches(sessionId);
    const latest = batches.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
    if (!latest) return;
    const jobs = await this.d.store.listJobs({ batchId: latest.id });
    const outcome = deriveSessionOutcome(jobs.map((j) => j.status));
    const session = await this.d.store.getSession(sessionId);
    if (!session) return;
    if (outcome === null) {
      if (session.status === 'QUEUED' && jobs.some((j) => j.status !== 'PENDING')) await this.d.store.transitionSession(sessionId, ['QUEUED'], 'GENERATING');
      return;
    }
    if (session.status !== outcome) {
      const now = this.now();
      await this.d.store.transitionSession(sessionId, ['QUEUED', 'GENERATING'], outcome, {
        completedAt: now,
        durationMs: session.finalizedAt ? now.getTime() - session.finalizedAt.getTime() : null,
        failureReason: outcome === 'FAILED' ? 'All generation jobs failed' : null,
      });
    }
    await this.maybeSendSummary(latest);
  }

  /** One summary message per batch, after every successful image's delivery reached a final state. */
  async maybeSendSummary(batch: BatchRec): Promise<void> {
    if (batch.summarySentAt) return;
    const session = await this.d.store.getSession(batch.sessionId);
    if (!session || !TERMINAL_SESSION.includes(session.status)) return;
    const images = await this.d.store.listImages({ batchId: batch.id });
    const inFlight = images.some((i) => i.delivery.status === 'PENDING' || i.delivery.status === 'SENDING' || (i.delivery.status === 'FAILED' && i.delivery.attempts < MAX_DELIVERY_ATTEMPTS));
    if (inFlight) return;
    if (!(await this.d.store.markBatchFlag(batch.id, 'summarySentAt', this.now()))) return;
    const jobs = await this.d.store.listJobs({ batchId: batch.id });
    // A job whose image reached the user but could not be stored is still "ready" from the user's side.
    const received = (j: JobRec) => j.status === 'SUCCEEDED' || j.error?.deliveredMessageId != null;
    const ok = jobs.filter(received).length;
    if (!batch.requirements.outputMode) {
      await this.notify(session, msg.summary(ok, jobs.length, jobs.filter((j) => !received(j)).map((j) => j.concept.conceptName)));
    } else {
      const copy = designCopy(session.locale);
      await (await this.sessionTelegram(session)).sendMessage(session.chatId, copy.ready(ok, jobs.length, batch.requirements.commercial?.businessName), {
        buttons: [...(images.length ? [[{ text: copy.similar, callbackData: `similar:${images[0]!.id}` }]] : []), ...designMenu(session.locale)],
      }).catch((error) => this.d.logger.warn({ err: errorMessage(error), batchId: batch.id }, 'design summary delivery failed'));
    }
  }

  // ------------------------------------------------------------------ delivery

  async runDelivery(imageId: string): Promise<'delivered' | 'skipped' | 'failed'> {
    const now = this.now();
    const img = await this.d.store.claimDelivery(imageId, new Date(now.getTime() + 90_000), now);
    if (!img) return 'skipped';
    const session = img.sessionId ? await this.d.store.getSession(img.sessionId) : null;
    const job = await this.d.store.getJob(img.jobId);
    if (!session || !job) {
      await this.d.store.updateDelivery(imageId, { status: 'NOT_APPLICABLE', leaseExpiresAt: null });
      return 'skipped';
    }
    const user = await this.d.store.getTelegramUser(session.telegramUserId);
    if (user?.status === 'blocked') {
      await this.d.store.updateDelivery(imageId, { status: 'FAILED', attempts: MAX_DELIVERY_ATTEMPTS, error: 'User is blocked', leaseExpiresAt: null });
      await this.afterDelivery(img);
      return 'failed';
    }
    try {
      const buf = await this.d.storage.get(img);
      const batch = img.batchId ? await this.d.store.getBatch(img.batchId) : null;
      const mode = batch?.requirements.outputMode;
      const sent = await this.sendResult(session, job, buf, img.mime, img.width, img.height, img.dimensions, mode ? designCopy(session.locale).labels[mode] : undefined, img.qualityWarnings?.length ? designCopy(session.locale).review : undefined, mode ? designActions(img.id, session.locale) : undefined);
      await this.d.store.updateDelivery(imageId, { status: 'DELIVERED', telegramMessageId: sent.messageId, deliveredAt: this.now(), leaseExpiresAt: null, error: null });
      await this.afterDelivery(img);
      return 'delivered';
    } catch (e) {
      const retryable = e instanceof TelegramApiError ? e.retryable : true;
      const attempts = img.delivery.attempts;
      await this.d.store.updateDelivery(imageId, {
        status: 'FAILED',
        error: errorMessage(e).slice(0, 500),
        leaseExpiresAt: null,
        attempts: retryable ? attempts : MAX_DELIVERY_ATTEMPTS,
      });
      await this.d.store.noteDeliveryFailure({ at: this.now(), chatId: session.chatId, error: errorMessage(e).slice(0, 300) });
      if (retryable && attempts < MAX_DELIVERY_ATTEMPTS) throw new RetryLaterError(errorMessage(e));
      await this.afterDelivery(img);
      return 'failed';
    }
  }

  private async afterDelivery(img: GeneratedImageRec): Promise<void> {
    if (!img.batchId) return;
    const batch = await this.d.store.getBatch(img.batchId);
    if (batch) await this.maybeSendSummary(batch);
  }

  // ------------------------------------------------------------------ admin actions

  /** Retry ONE failed job with its original snapshot. Successful jobs are never re-run. */
  async retryJob(jobId: string, actorId: string): Promise<JobRec> {
    const job = await this.d.store.getJob(jobId);
    if (!job) throw new AppError('NOT_FOUND', 'Job not found');
    if (job.error?.deliveredMessageId) throw new AppError('JOB_NOT_RETRYABLE', 'This result already reached Telegram');
    if (job.status !== 'FAILED') throw new AppError('JOB_NOT_RETRYABLE', `Only failed jobs can be retried (this job is ${job.status})`);
    const { engine } = await this.d.store.getAiSettings();
    const transition = () => this.d.store.transitionJob(jobId, ['FAILED'], 'RETRYING', {
      manualRetries: job.manualRetries + 1, attempts: 0, finishedAt: null, providerStarted: false,
    });
    const uid = job.telegramUserId;
    const updated = uid ? await this.d.store.withUserQuota(uid, async () => {
      const { limits } = await this.d.store.getBotSettings();
      const rejected = await checkBatchQuota(this.d.store, uid, limits, this.now(), 1, job.estimatedCostUsd ?? null, 0);
      if (rejected) throw new AppError('LIMIT_EXCEEDED', `The user’s ${rejected} limit blocks this retry`);
      return transition();
    }) : await transition();
    if (!updated) throw new AppError('CONFLICT', 'The job changed state; reload and try again');
    if (job.sessionId && !job.isTest) await this.d.store.transitionSession(job.sessionId, TERMINAL_SESSION, 'GENERATING', { completedAt: null });
    await this.d.queue.enqueueGeneration(jobId, `gen-${jobId}-m${updated.manualRetries}`, updated.maxAttempts, engine.retryBackoffMs);
    await this.d.store.audit({ actorId, action: 'job.retry', targetType: 'generation_job', targetId: jobId }, this.now());
    return updated;
  }

  /** New batch for an existing session using the CURRENT concepts and model configuration. */
  async rerunSession(sessionId: string, actorId: string): Promise<BatchRec> {
    const session = await this.d.store.getSession(sessionId);
    if (!session) throw new AppError('NOT_FOUND', 'Session not found');
    if (!TERMINAL_SESSION.includes(session.status)) throw new AppError('CONFLICT', 'Only finished sessions can be re-run');
    if (!session.analysis) throw new AppError('CONFLICT', 'This session has no completed analysis to re-use');
    const batch = await this.createBatch(session, session.analysis.requirements, {
      kind: 'rerun', createdBy: actorId, dedupeKey: `${sessionId}-rerun-${randomUUID()}`, from: TERMINAL_SESSION, to: 'GENERATING',
    });
    await this.d.store.audit({ actorId, action: 'session.rerun', targetType: 'session', targetId: sessionId, details: { batchId: batch?.id } }, this.now());
    return batch!;
  }

  async redeliver(imageId: string, actorId: string): Promise<void> {
    const img = await this.d.store.getImage(imageId);
    if (!img || img.isTest) throw new AppError('NOT_FOUND', 'Image not found');
    if (img.delivery.status === 'SENDING') throw new AppError('CONFLICT', 'Delivery is in progress');
    await this.d.store.updateDelivery(imageId, { status: 'PENDING', attempts: 0, error: null, leaseExpiresAt: null });
    await this.d.queue.enqueueDelivery(imageId, `deliver-${imageId}-admin-${randomUUID()}`);
    await this.d.store.audit({ actorId, action: 'image.redeliver', targetType: 'generated_image', targetId: imageId }, this.now());
  }

  /** Admin test of a single concept version. Never published automatically; never delivered to Telegram. */
  async createTestGeneration(args: { conceptId: string; versionId: string; sampleText: string; references: Buffer[]; actorId: string; outputMode?: OutputMode; dispatch?: boolean; model?: ModelSnapshot }): Promise<JobRec> {
    const concept = await this.d.store.getConcept(args.conceptId);
    const version = await this.d.store.getVersion(args.versionId);
    if (!concept || !version || version.conceptId !== concept.id) throw new AppError('NOT_FOUND', 'Concept version not found');
    const image = args.model ? await this.d.ai.forSnapshot(args.model) : await this.d.ai.forTask('image');
    const { config, generation } = await this.d.store.getBotSettings();
    const classified = fallbackBrief(args.sampleText);
    const automaticRatio = classified.primaryService && generation?.aspectRatio === 'automatic' ? SERVICES[classified.primaryService].ratio : config.defaultAspectRatio;
    const defaultRatio = concept.metadata?.suggestedAspectRatio ?? (generation?.aspectRatio && generation.aspectRatio !== 'automatic' ? generation.aspectRatio : automaticRatio);
    const dim = resolveFromTexts([{ inputId: null, text: args.sampleText }], { defaultAspectRatio: defaultRatio, missingPolicy: 'default' });
    if (dim.status !== 'resolved') throw new AppError('VALIDATION_ERROR', dim.question);
    const testId = randomUUID();
    const referenceKeys: ReferenceKey[] = [];
    for (const [i, buf] of args.references.slice(0, 4).entries()) {
      if (sniffMedia(buf).category !== 'image') throw new AppError('UNSUPPORTED_MEDIA', `Reference ${i + 1} is not a supported image`);
      const n = await normalizeReferenceImage(buf).catch(() => {
        throw new AppError('UNSUPPORTED_MEDIA', `Reference ${i + 1} could not be decoded`);
      });
      const key = `tests/refs/${testId}-${i + 1}.jpg`;
      const asset = await this.d.storage.put(key, n.data, n.mime);
      referenceKeys.push({ inputId: `test-ref-${i + 1}`, storageKey: key, asset, role: 'test reference' });
    }
    const outputMode = args.outputMode ?? (classified.outputMode !== 'auto' ? classified.outputMode : concept.metadata?.category ? SERVICES[concept.metadata.category].mode : undefined);
    const requirements: ResolvedRequirements = {
      commercial: concept.metadata?.category ? classified : undefined,
      outputMode,
      description: args.sampleText,
      contentRequirements: [],
      visualReferences: referenceKeys.map((r) => ({ inputId: r.inputId, role: r.role, useAsReference: true })),
      constraints: [],
      warnings: dim.warnings,
      missingRequirements: [],
      dimensions: dim.dimensions,
    };
    const { engine } = await this.d.store.getAiSettings();
    const job = await this.d.store.createTestJob({
      batchId: null, sessionId: null, telegramUserId: null, conceptId: concept.id,
      concept: snapshotConcept({ ...concept, quality: effectiveConceptQuality(concept, generation) }, version),
      model: image.snapshot, status: 'PENDING', attempts: 0, maxAttempts: 1, manualRetries: 0, leaseExpiresAt: null, finalPrompt: null,
      error: null, referenceKeys: conceptReferences(concept, referenceKeys, image.provider.imageCapabilities(image.model)?.referenceImages.max ?? 0), isTest: true, testRequirements: requirements, imageId: null, cost: null, costSource: null,
      startedAt: null, finishedAt: null, durationMs: null, createdBy: args.actorId,
    });
    if (args.dispatch !== false) await this.d.queue.enqueueGeneration(job.id, `gen-${job.id}-0`, 1, engine.retryBackoffMs);
    await this.d.store.audit({ actorId: args.actorId, action: 'concept.test', targetType: 'concept', targetId: concept.id, details: { versionId: version.id, jobId: job.id } }, this.now());
    return job;
  }

  // ------------------------------------------------------------------ recovery & cleanup

  /** Periodic maintenance: re-enqueue abandoned work, finish missed status updates, purge old attachments. */
  async recover(): Promise<Record<string, number>> {
    const now = this.now();
    const t = now.getTime();
    const bucket = Math.floor(t / 60_000);
    const stats = { analysis: 0, jobs: 0, deliveries: 0, sessions: 0, expired: 0, purged: 0 };

    for (const batch of await this.d.store.listUninitializedBatches()) {
      const session = await this.d.store.getSession(batch.sessionId);
      if (session && batch.plan) await this.resumeBatch(batch, session, batch.kind === 'initial' ? ['ANALYZING'] : TERMINAL_SESSION, batch.kind === 'initial' ? 'QUEUED' : 'GENERATING');
    }
    const finalizing = await this.d.store.listStaleSessions(['FINALIZING'], new Date(t - 60_000), 'finalizedAt', 100);
    const analyzing = await this.d.store.listStaleSessions(['ANALYZING'], now, 'analysisLeaseUntil', 100);
    for (const s of [...finalizing, ...analyzing]) {
      await this.d.queue.enqueueAnalysis(s.id, `analysis-${s.id}-rec-${bucket}`);
      stats.analysis++;
    }

    const { engine } = await this.d.store.getAiSettings();
    const staleJobs = await this.d.store.listStaleJobs(new Date(t - Math.max(5 * 60_000, engine.retryBackoffMs * 8)), now, 200);
    for (const j of staleJobs) {
      await this.d.queue.enqueueGeneration(j.id, `gen-${j.id}-rec-${bucket}`, Math.max(1, j.maxAttempts - j.attempts), engine.retryBackoffMs);
      stats.jobs++;
    }

    for (const img of await this.d.store.listStaleDeliveries(new Date(t - 2 * 60_000), now, MAX_DELIVERY_ATTEMPTS, 200)) {
      await this.d.queue.enqueueDelivery(img.id, `deliver-${img.id}-rec-${bucket}`);
      stats.deliveries++;
    }

    for (const s of await this.d.store.listStaleSessions(['QUEUED', 'GENERATING'], new Date(t - 10 * 60_000), 'updatedAt', 100)) {
      await this.refreshSessionStatus(s.id);
      stats.sessions++;
    }

    for (const s of await this.d.store.listStaleSessions(['COLLECTING'], new Date(t - COLLECTING_EXPIRY_MS), 'updatedAt', 100)) {
      const c = await this.d.store.transitionSession(s.id, ['COLLECTING'], 'CANCELLED', { cancelledAt: now, failureReason: 'Expired after inactivity' });
      if (c) {
        stats.expired++;
        await this.notify(c, 'Your open request expired after 3 days without activity. Send /new to start again.');
      }
    }

    for (const s of await this.d.store.listPurgeableSessions(new Date(t - CANCELLED_RETENTION_MS), 50)) {
      for (const input of await this.d.store.listInputs(s.id)) {
        if (input.file) await this.d.storage.delete(input.file).catch(() => undefined);
      }
      await this.d.store.updateSession(s.id, { attachmentsPurgedAt: now });
      stats.purged++;
    }
    return stats;
  }
}
