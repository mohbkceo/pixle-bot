import { randomUUID } from 'node:crypto';
import {
  AppError,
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
import { InputAnalyzer } from './analyzer';
import { caption, msg } from './telegram/messages';
import { TelegramApiError, type Clock, type JobQueue, type Logger, type ObjectStorage, type Store, type TelegramApi } from './ports';
import type { BatchRec, GeneratedImageRec, JobError, JobRec, ReferenceKey, SessionRec } from './records';

export interface OrchestratorDeps {
  store: Store;
  storage: ObjectStorage;
  queue: JobQueue;
  telegram: TelegramApi;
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

  private async notify(chatId: number, text: string): Promise<void> {
    try {
      await this.d.telegram.sendMessage(chatId, text);
    } catch (e) {
      this.d.logger.warn({ chatId, err: errorMessage(e) }, 'telegram notify failed');
    }
  }

  // ------------------------------------------------------------------ analysis

  async runAnalysis(sessionId: string, ctx: ExecutionContext): Promise<'skipped' | 'clarify' | 'queued' | 'failed'> {
    const { engine } = await this.d.store.getAiSettings();
    const leaseUntil = new Date(this.now().getTime() + engine.requestTimeoutMs * 3 + 60_000);
    const session = await this.d.store.claimAnalysis(sessionId, leaseUntil, this.now());
    if (!session) return 'skipped';
    try {
      const inputs = (await this.d.store.listInputs(sessionId)).filter((i) => i.seq <= (session.finalInputCount ?? 0));
      if (inputs.length < (session.finalInputCount ?? 0)) {
        throw new AppError('SERVICE_UNAVAILABLE', 'Some inputs are still being stored', { retryable: true });
      }
      const bot = await this.d.store.getBotSettings();
      const outcome = await this.analyzer.analyze(session, inputs, {
        execKey: ctx.executionId,
        finalAttempt: ctx.finalAttempt,
        bot: bot.config,
        timeoutMs: engine.requestTimeoutMs,
      });

      if (outcome.status === 'clarify') {
        const s = await this.d.store.transitionSession(sessionId, ['ANALYZING'], 'WAITING_FOR_CLARIFICATION', {
          clarification: { question: outcome.question, candidates: outcome.candidates, askedAt: this.now(), attempt: session.analysisAttempt, sent: false },
          analysisLeaseUntil: null,
        });
        if (s) {
          await this.notify(s.chatId, msg.clarification(outcome.question));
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
    if (s && userMessage) await this.notify(s.chatId, userMessage);
  }

  // ------------------------------------------------------------------ batches

  /**
   * Creates the generation batch: one job per ENABLED concept with its published version snapshotted.
   * Idempotent through `dedupeKey` + unique (batchId, conceptId).
   */
  async createBatch(
    session: SessionRec,
    requirements: ResolvedRequirements,
    opts: { kind: 'initial' | 'rerun'; createdBy: string; dedupeKey: string; from: SessionStatus[]; to: SessionStatus },
  ): Promise<BatchRec | null> {
    const active = await this.d.store.listActiveConceptsWithVersions();
    if (active.length === 0) {
      if (opts.kind === 'initial') await this.failSession(session, 'No active concepts', msg.noConcepts);
      else throw new AppError('CONFLICT', 'There are no enabled concepts with a published version');
      return null;
    }
    let image;
    try {
      image = await this.d.ai.forTask('image');
    } catch (e) {
      if (opts.kind === 'initial') {
        await this.failSession(session, errorMessage(e), msg.notConfigured);
        return null;
      }
      throw e;
    }
    const { engine } = await this.d.store.getAiSettings();
    const inputs = await this.d.store.listInputs(session.id);
    const referenceKeys: ReferenceKey[] = requirements.visualReferences
      .filter((r) => r.useAsReference)
      .map((r): ReferenceKey | null => {
        const input = inputs.find((i) => i.id === r.inputId);
        return input?.file ? { inputId: r.inputId, storageKey: input.file.storageKey, asset: input.file.asset ?? null, role: r.role } : null;
      })
      .filter((x): x is ReferenceKey => x !== null);

    const { batch } = await this.d.store.createBatchIfAbsent({
      sessionId: session.id,
      kind: opts.kind,
      dedupeKey: opts.dedupeKey,
      requirements,
      referenceKeys,
      jobCount: active.length,
      createdBy: opts.createdBy,
      ackSentAt: null,
      summarySentAt: null,
    });

    const jobs = await this.d.store.createJobsIfAbsent(
      active.map(({ concept, version }) => ({
        batchId: batch.id,
        sessionId: session.id,
        telegramUserId: session.telegramUserId,
        conceptId: concept.id,
        concept: { conceptId: concept.id, conceptName: concept.name, versionId: version.id, versionNumber: version.number, prompt: version.prompt, quality: { ...concept.quality } },
        model: image.snapshot,
        status: 'PENDING',
        attempts: 0,
        maxAttempts: engine.maxRetries + 1,
        manualRetries: 0,
        leaseExpiresAt: null,
        finalPrompt: null,
        error: null,
        referenceKeys: batch.referenceKeys,
        isTest: false,
        testRequirements: null,
        imageId: null,
        cost: null,
        costSource: null,
        startedAt: null,
        finishedAt: null,
        durationMs: null,
        createdBy: opts.createdBy,
      })),
    );

    await this.d.store.transitionSession(session.id, opts.from, opts.to, { analysisLeaseUntil: null, ...(opts.kind === 'rerun' ? { completedAt: null } : {}) });

    for (const job of jobs) {
      if (job.status === 'PENDING') await this.d.queue.enqueueGeneration(job.id, `gen-${job.id}-0`, job.maxAttempts, engine.retryBackoffMs);
    }

    if (opts.kind === 'initial' && (await this.d.store.markBatchFlag(batch.id, 'ackSentAt', this.now()))) {
      await this.notify(session.chatId, msg.analysisDone(requirements.dimensions, jobs.length, requirements.warnings));
    }
    return batch;
  }

  // ------------------------------------------------------------------ generation

  async runGeneration(jobId: string, ctx: ExecutionContext): Promise<GenerationResult> {
    const { engine } = await this.d.store.getAiSettings();
    const startedAt = this.now();
    const job = await this.d.store.claimJob(jobId, new Date(startedAt.getTime() + engine.requestTimeoutMs + 120_000), startedAt);
    if (!job) return 'skipped';
    if (job.sessionId && !job.isTest) await this.d.store.transitionSession(job.sessionId, ['QUEUED'], 'GENERATING');

    // A previous execution may have stored the result and crashed before completing: finish without regenerating.
    const existing = await this.d.store.getImageByJob(job.id);
    if (existing) {
      await this.completeJob(job, existing);
      return 'succeeded';
    }

    let resolved;
    try {
      resolved = await this.d.ai.forSnapshot(job.model);
    } catch (e) {
      return this.failJob(job, e);
    }

    const requirements = job.isTest ? job.testRequirements : (await this.d.store.getBatch(job.batchId!))?.requirements;
    if (!requirements) return this.failJob(job, new AppError('INTERNAL_ERROR', 'Generation batch requirements are missing'));
    const caps = resolved.provider.imageCapabilities(resolved.model);
    if (!caps) return this.failJob(job, new AppError('CAPABILITY_UNSUPPORTED', `"${resolved.model}" is not a supported image model`));

    const quality = job.concept.quality;
    const plan = planImageSize(requirements.dimensions, caps, quality.qualityPreset);
    const refs: Array<{ data: Buffer; mime: string }> = [];
    if (caps.referenceImages.supported) {
      for (const r of job.referenceKeys.slice(0, caps.referenceImages.max)) {
        try {
          const n = await normalizeReferenceImage(await this.d.storage.get(r));
          refs.push({ data: n.data, mime: n.mime });
        } catch (e) {
          this.d.logger.warn({ jobId, inputId: r.inputId, err: errorMessage(e) }, 'reference image skipped');
        }
      }
    }
    const inputFidelity = caps.inputFidelity.supported && refs.length > 0 ? (quality.referenceFidelity === 'low' ? 'low' : 'high') : null;
    const prompt = composeGenerationPrompt({
      globalInstructions: engine.globalInstructions,
      requirements,
      conceptPrompt: job.concept.prompt,
      dimensions: requirements.dimensions,
      referenceCount: refs.length,
      referenceFidelity: quality.referenceFidelity,
      compositionNote: plan.compositionNote,
    });
    await this.d.store.updateJob(job.id, { finalPrompt: prompt, startedAt: job.startedAt ?? startedAt });

    const operation = job.isTest ? 'test_generation' : 'image_generation';
    const refsForUsage = { sessionId: job.sessionId, jobId: job.id, conceptId: job.conceptId, telegramUserId: job.telegramUserId };
    let result;
    const t0 = Date.now();
    try {
      result = await resolved.provider.generateImage({
        model: resolved.model,
        prompt,
        width: plan.requestWidth,
        height: plan.requestHeight,
        quality: caps.qualityMap[quality.qualityPreset],
        references: refs,
        inputFidelity,
        timeoutMs: engine.requestTimeoutMs,
        label: job.concept.conceptName,
      });
    } catch (e) {
      await this.d.ai.recordUsage({ key: `gen-${job.id}-${ctx.executionId}`, operation, resolved, quantities: {}, durationMs: Date.now() - t0, outcome: 'failure', error: e, refs: refsForUsage });
      return this.failJob(job, e);
    }
    await this.d.ai.recordUsage({
      key: `gen-${job.id}-${ctx.executionId}`,
      operation,
      resolved,
      quantities: { inputTokens: result.usage.inputTokens, imageInputTokens: result.usage.imageInputTokens, outputTokens: result.usage.outputTokens, imageCount: result.usage.imageCount },
      durationMs: result.durationMs,
      outcome: 'success',
      refs: refsForUsage,
    });

    let processed: ProcessedImage;
    try {
      processed = await applySizePlan(result.image, plan, requirements.dimensions, { upscale: quality.upscaling });
    } catch (e) {
      return this.failJob(job, new AppError('SERVICE_UNAVAILABLE', `Result could not be processed or stored: ${errorMessage(e)}`, { retryable: true }));
    }

    // 1) Send the full-quality result to the user first, so storage problems never hold it back.
    const delivery: Delivery = job.isTest ? { ...pendingDelivery(), status: 'NOT_APPLICABLE' } : await this.deliverNow(job, processed, requirements.dimensions);

    // 2) Then store it (re-encoded to fit the storage backend's per-file limit when needed).
    let image: GeneratedImageRec;
    try {
      image = await this.storeResult(job, processed, requirements.dimensions, delivery);
    } catch (e) {
      // The provider call succeeded (and was billed) but the result could not be stored.
      const message = `Result could not be processed or stored: ${errorMessage(e)}`;
      if (delivery.status === 'DELIVERED') {
        // The user already has the image: regenerating would bill again and send a duplicate.
        return this.failJob(job, new AppError('SERVICE_UNAVAILABLE', `${message} (the image was delivered to Telegram)`, { retryable: false }), {
          deliveredMessageId: delivery.telegramMessageId,
        });
      }
      return this.failJob(job, new AppError('SERVICE_UNAVAILABLE', message, { retryable: true }));
    }
    await this.completeJob(job, image);
    return 'succeeded';
  }

  /** Sends a freshly generated result straight to the user's chat. Never throws: failures are left for the delivery queue. */
  private async deliverNow(job: JobRec, processed: ProcessedImage, dims: NormalizedDimensions): Promise<Delivery> {
    const pending = pendingDelivery();
    // Too big for Telegram as-is: the delivery queue sends the (smaller) stored copy instead.
    if (processed.buffer.length > TELEGRAM_MAX_UPLOAD_BYTES) return pending;
    const session = job.sessionId ? await this.d.store.getSession(job.sessionId) : null;
    if (!session) return pending;
    const user = await this.d.store.getTelegramUser(session.telegramUserId);
    if (user?.status === 'blocked') return { ...pending, status: 'FAILED', attempts: MAX_DELIVERY_ATTEMPTS, error: 'User is blocked' };
    try {
      const sent = await this.sendResult(session.chatId, job, processed.buffer, 'image/png', processed.width, processed.height, dims);
      return { ...pending, status: 'DELIVERED', attempts: 1, telegramMessageId: sent.messageId, deliveredAt: this.now() };
    } catch (e) {
      const retryable = e instanceof TelegramApiError ? e.retryable : true;
      this.d.logger.warn({ jobId: job.id, err: errorMessage(e), retryable }, 'immediate telegram delivery failed; left for the delivery queue');
      await this.d.store.noteDeliveryFailure({ at: this.now(), chatId: session.chatId, error: errorMessage(e).slice(0, 300) });
      return { ...pending, status: 'FAILED', attempts: retryable ? 1 : MAX_DELIVERY_ATTEMPTS, error: errorMessage(e).slice(0, 500) };
    }
  }

  private async storeResult(job: JobRec, processed: ProcessedImage, dims: NormalizedDimensions, delivery: Delivery): Promise<GeneratedImageRec> {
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

  private sendResult(chatId: number, job: JobRec, buf: Buffer, mime: string, width: number, height: number, dims: NormalizedDimensions) {
    const cap = caption(job.concept.conceptName, dims, job.manualRetries > 0);
    const asDocument = !!dims.physical || Math.max(width, height) > 2560 || buf.length > 9_500_000 || width + height > 10000;
    const ext = mime === 'image/jpeg' ? 'jpg' : mime === 'image/webp' ? 'webp' : 'png';
    const filename = `${job.concept.conceptName.replace(/[^\w-]+/g, '_').slice(0, 40) || 'image'}_${dims.aspectRatio.replace(':', 'x')}.${ext}`;
    return asDocument ? this.d.telegram.sendDocument(chatId, buf, filename, cap) : this.d.telegram.sendPhoto(chatId, buf, filename, cap);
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
    const retryable = (isProviderError(e) && e.retryable) || (e instanceof AppError && e.retryable);
    const error: JobError = {
      ...extra,
      code: isProviderError(e) ? e.kind : e instanceof AppError ? e.code : 'internal',
      message: errorMessage(e).slice(0, 800),
      retryable,
      billingUncertain: isProviderError(e) ? e.billingUncertain : false,
      at: this.now(),
    };
    if (retryable && job.attempts < job.maxAttempts) {
      await this.d.store.transitionJob(job.id, ['PROCESSING'], 'RETRYING', { error, leaseExpiresAt: null });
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
    await this.notify(session.chatId, msg.summary(ok, jobs.length, jobs.filter((j) => !received(j)).map((j) => j.concept.conceptName)));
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
      const sent = await this.sendResult(session.chatId, job, buf, img.mime, img.width, img.height, img.dimensions);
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
    if (job.status !== 'FAILED') throw new AppError('JOB_NOT_RETRYABLE', `Only failed jobs can be retried (this job is ${job.status})`);
    const { engine } = await this.d.store.getAiSettings();
    const updated = await this.d.store.transitionJob(jobId, ['FAILED'], 'RETRYING', { manualRetries: job.manualRetries + 1, attempts: 0, finishedAt: null });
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
  async createTestGeneration(args: { conceptId: string; versionId: string; sampleText: string; references: Buffer[]; actorId: string }): Promise<JobRec> {
    const concept = await this.d.store.getConcept(args.conceptId);
    const version = await this.d.store.getVersion(args.versionId);
    if (!concept || !version || version.conceptId !== concept.id) throw new AppError('NOT_FOUND', 'Concept version not found');
    const image = await this.d.ai.forTask('image');
    const { config } = await this.d.store.getBotSettings();
    const dim = resolveFromTexts([{ inputId: null, text: args.sampleText }], { defaultAspectRatio: config.defaultAspectRatio, missingPolicy: 'default' });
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
    const requirements: ResolvedRequirements = {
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
      concept: { conceptId: concept.id, conceptName: concept.name, versionId: version.id, versionNumber: version.number, prompt: version.prompt, quality: { ...concept.quality } },
      model: image.snapshot, status: 'PENDING', attempts: 0, maxAttempts: 1, manualRetries: 0, leaseExpiresAt: null, finalPrompt: null,
      error: null, referenceKeys, isTest: true, testRequirements: requirements, imageId: null, cost: null, costSource: null,
      startedAt: null, finishedAt: null, durationMs: null, createdBy: args.actorId,
    });
    await this.d.queue.enqueueGeneration(job.id, `gen-${job.id}-0`, 1, engine.retryBackoffMs);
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
        await this.notify(c.chatId, 'Your open request expired after 3 days without activity. Send /new to start again.');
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
