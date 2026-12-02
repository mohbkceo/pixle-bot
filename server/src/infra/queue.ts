import { Queue, type ConnectionOptions } from 'bullmq';
import type { JobQueue } from '../core';

export const QUEUE_NAMES = {
  analysis: 'nb-analysis',
  generation: 'nb-generation',
  delivery: 'nb-delivery',
  maintenance: 'nb-maintenance',
} as const;

export interface AnalysisJobData { sessionId: string }
export interface GenerationJobData { jobId: string }
export interface DeliveryJobData { imageId: string }

const retention = { removeOnComplete: { age: 3 * 86400, count: 10000 }, removeOnFail: { age: 14 * 86400 } };

/**
 * BullMQ implementation of the queue port. Every job uses a deterministic id (the `key`), so
 * enqueueing the same logical step twice is a no-op while the job is retained.
 */
export class BullJobQueue implements JobQueue {
  readonly analysis: Queue<AnalysisJobData>;
  readonly generation: Queue<GenerationJobData>;
  readonly delivery: Queue<DeliveryJobData>;
  readonly maintenance: Queue;

  constructor(connection: ConnectionOptions) {
    this.analysis = new Queue(QUEUE_NAMES.analysis, { connection });
    this.generation = new Queue(QUEUE_NAMES.generation, { connection });
    this.delivery = new Queue(QUEUE_NAMES.delivery, { connection });
    this.maintenance = new Queue(QUEUE_NAMES.maintenance, { connection });
  }

  async enqueueAnalysis(sessionId: string, key: string): Promise<void> {
    await this.analysis.add('analyze', { sessionId }, { jobId: key, attempts: 3, backoff: { type: 'exponential', delay: 5000 }, ...retention });
  }

  async enqueueGeneration(jobId: string, key: string, maxAttempts: number, backoffMs: number): Promise<void> {
    await this.generation.add('generate', { jobId }, { jobId: key, attempts: Math.max(1, maxAttempts), backoff: { type: 'exponential', delay: backoffMs }, ...retention });
  }

  async enqueueDelivery(imageId: string, key: string): Promise<void> {
    await this.delivery.add('deliver', { imageId }, { jobId: key, attempts: 5, backoff: { type: 'exponential', delay: 3000 }, ...retention });
  }

  async counts(): Promise<Record<string, Record<string, number>>> {
    const out: Record<string, Record<string, number>> = {};
    for (const [name, q] of Object.entries({ analysis: this.analysis, generation: this.generation, delivery: this.delivery })) {
      out[name] = await q.getJobCounts('waiting', 'active', 'delayed', 'failed', 'completed', 'paused');
    }
    return out;
  }

  async close(): Promise<void> {
    await Promise.all([this.analysis.close(), this.generation.close(), this.delivery.close(), this.maintenance.close()]);
  }
}
