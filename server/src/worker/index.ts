import http from 'node:http';
import { DelayedError, Worker, type Job } from 'bullmq';
import { RetryLaterError } from '../core';
import { checkReadiness, createRuntime, QUEUE_NAMES, type AnalysisJobData, type DeliveryJobData, type GenerationJobData } from '../infra';

/**
 * Worker process: analysis, generation, delivery and maintenance queues.
 * All persistent state is in MongoDB; Redis/BullMQ only coordinates execution, so a restarted
 * worker resumes from the database (see Orchestrator.recover).
 */
async function main() {
  const rt = await createRuntime('worker');
  const { log } = rt;
  const connection = rt.bullConnection;
  const ctx = (job: Job, token?: string) => ({
    executionId: `${job.id}-${job.attemptsMade}-${(token ?? '').slice(-8)}`,
    finalAttempt: job.attemptsMade + 1 >= (job.opts.attempts ?? 1),
  });

  const analysis = new Worker<AnalysisJobData>(
    QUEUE_NAMES.analysis,
    async (job, token) => {
      const r = await rt.orchestrator.runAnalysis(job.data.sessionId, ctx(job, token));
      log.info({ sessionId: job.data.sessionId, result: r }, 'analysis step finished');
      return r;
    },
    { connection, concurrency: 2, lockDuration: 120_000 },
  );

  const generation = new Worker<GenerationJobData>(
    QUEUE_NAMES.generation,
    async (job, token) => {
      // Provider-specific throttling (configured per provider in AI Control).
      const rec = await rt.store.getJob(job.data.jobId);
      if (rec && ['PENDING', 'RETRYING'].includes(rec.status)) {
        const provider = await rt.store.getProvider(rec.model.providerId);
        if (provider?.rateLimitPerMinute && !(await rt.rateLimiter.hit(`provider:${provider.id}`, provider.rateLimitPerMinute, 60))) {
          await job.moveToDelayed(Date.now() + 5000 + Math.floor(Math.random() * 5000), token);
          throw new DelayedError();
        }
      }
      const r = await rt.orchestrator.runGeneration(job.data.jobId, ctx(job, token));
      log.info({ jobId: job.data.jobId, result: r, attempt: job.attemptsMade + 1 }, 'generation step finished');
      if (r === 'retry') throw new RetryLaterError('Transient failure, retrying with backoff');
      return r;
    },
    { connection, concurrency: (await rt.store.getAiSettings()).engine.maxConcurrentJobs, lockDuration: 300_000 },
  );

  const delivery = new Worker<DeliveryJobData>(
    QUEUE_NAMES.delivery,
    async (job) => rt.orchestrator.runDelivery(job.data.imageId),
    { connection, concurrency: 5, lockDuration: 120_000, limiter: { max: 25, duration: 1000 } }, // Telegram global limit ~30 msg/s
  );

  const maintenance = new Worker(
    QUEUE_NAMES.maintenance,
    async () => {
      const stats = await rt.orchestrator.recover();
      if (Object.values(stats).some((n) => n > 0)) log.info(stats, 'maintenance recovered work');
      return stats;
    },
    { connection, concurrency: 1 },
  );
  const workers = [analysis, generation, delivery, maintenance] as const;
  for (const w of workers) {
    w.on('failed', (job, err) => {
      if (err instanceof DelayedError) return;
      log.warn({ queue: w.name, jobId: job?.id, attemptsMade: job?.attemptsMade, err: err.message }, 'queue job attempt failed');
    });
    w.on('error', (err) => log.error({ queue: w.name, err: err.message }, 'worker error'));
  }

  await Promise.all(workers.map((worker) => worker.waitUntilReady()));
  await rt.queue.maintenance.upsertJobScheduler('recover', { every: 60_000 }, { name: 'recover', data: {} });

  // Apply "Maximum concurrent generation jobs" changes from AI Control without restart.
  const syncConcurrency = setInterval(async () => {
    try {
      const want = (await rt.store.getAiSettings()).engine.maxConcurrentJobs;
      if (generation.concurrency !== want) {
        generation.concurrency = want;
        log.info({ concurrency: want }, 'generation concurrency updated');
      }
      await rt.redis.set('nb:worker:heartbeat', JSON.stringify({ at: new Date().toISOString(), pid: process.pid, concurrency: generation.concurrency }), 'EX', 90);
    } catch (e) {
      log.warn({ err: (e as Error).message }, 'settings sync failed');
    }
  }, 15_000);

  // Health endpoint for container orchestration.
  const health = http.createServer(async (req, res) => {
    if ((req.method !== 'GET' && req.method !== 'HEAD') || (req.url !== '/healthz' && req.url !== '/')) {
      res.writeHead(404).end();
      return;
    }
    const status = await checkReadiness(rt.redis);
    const running = workers.every((worker) => worker.isRunning());
    const ok = status.ok && running;
    res.writeHead(ok ? 200 : 503, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ ...status, ok, running }));
  });
  health.listen({ port: rt.config.WORKER_HEALTH_PORT, host: '::', ipv6Only: false }, () => {
    log.info({ port: rt.config.WORKER_HEALTH_PORT, concurrency: generation.concurrency }, 'worker started');
  });

  const shutdown = async (signal: string) => {
    log.info({ signal }, 'worker shutting down (waiting for active jobs)');
    clearInterval(syncConcurrency);
    health.close();
    await Promise.all(workers.map((worker) => worker.close()));
    await rt.close();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
