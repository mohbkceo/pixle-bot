import mongoose from 'mongoose';
import { computeUsageKpis, type UsageQuery } from '../../shared';
import { GenerationJob, Session, UsageEvent } from '../../database';

const oid = (s: string) => new mongoose.Types.ObjectId(s);
const COST = { $ifNull: ['$costActual', { $ifNull: ['$costEstimated', 0] }] };

export function resolveRange(q: UsageQuery, now = new Date()): { from: Date; to: Date; bucket: 'hour' | 'day' } {
  const to = q.range === 'custom' && q.to ? new Date(q.to) : now;
  let from: Date;
  if (q.range === 'today') from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  else if (q.range === '30d') from = new Date(to.getTime() - 30 * 86400_000);
  else if (q.range === 'custom' && q.from) from = new Date(q.from);
  else from = new Date(to.getTime() - 7 * 86400_000);
  const spanDays = (to.getTime() - from.getTime()) / 86400_000;
  return { from, to, bucket: spanDays <= 2 ? 'hour' : 'day' };
}

/**
 * Usage dashboard data. Everything is computed from persisted sessions, jobs and usage events.
 * Costs are labelled by source: provider-reported vs locally estimated vs unpriced.
 */
export async function usageSummary(q: UsageQuery) {
  const { from, to, bucket } = resolveRange(q);
  const created = { $gte: from, $lte: to };

  const jobMatch: Record<string, unknown> = { isTest: false, createdAt: created };
  const usageMatch: Record<string, unknown> = { createdAt: created };
  if (q.model) {
    jobMatch['model.model'] = q.model;
    usageMatch.model = q.model;
  }
  if (q.conceptId) {
    jobMatch.conceptId = oid(q.conceptId);
    usageMatch.conceptId = oid(q.conceptId);
  }
  if (q.telegramUserId) {
    jobMatch.telegramUserId = oid(q.telegramUserId);
    usageMatch.telegramUserId = oid(q.telegramUserId);
  }

  // Sessions: finalized within the range (submitted requests). Concept/model filters restrict to sessions with matching jobs.
  const sessionMatch: Record<string, unknown> = { finalizedAt: created };
  if (q.telegramUserId) sessionMatch.telegramUserId = oid(q.telegramUserId);
  if (q.conceptId || q.model) sessionMatch._id = { $in: await GenerationJob.distinct('sessionId', jobMatch) };

  const [jobAgg, sessionAgg, usageAgg, costBySource, volume, costSeries, byModel, byConcept] = await Promise.all([
    GenerationJob.aggregate<{ _id: string; n: number }>([{ $match: jobMatch }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
    Session.aggregate<{ sessions: number; users: string[]; dur: number; durN: number }>([
      { $match: sessionMatch },
      {
        $group: {
          _id: null,
          sessions: { $sum: 1 },
          users: { $addToSet: '$telegramUserId' },
          dur: { $sum: { $cond: [{ $ne: ['$durationMs', null] }, '$durationMs', 0] } },
          durN: { $sum: { $cond: [{ $ne: ['$durationMs', null] }, 1, 0] } },
        },
      },
    ]),
    UsageEvent.aggregate<{ _id: string; cost: number; calls: number }>([{ $match: usageMatch }, { $group: { _id: '$operation', cost: { $sum: COST }, calls: { $sum: 1 } } }]),
    UsageEvent.aggregate<{ _id: string; calls: number; cost: number }>([{ $match: usageMatch }, { $group: { _id: '$costSource', calls: { $sum: 1 }, cost: { $sum: COST } } }]),
    GenerationJob.aggregate<{ _id: { t: Date; s: string }; n: number }>([
      { $match: jobMatch },
      { $group: { _id: { t: { $dateTrunc: { date: '$createdAt', unit: bucket } }, s: '$status' }, n: { $sum: 1 } } },
      { $sort: { '_id.t': 1 } },
    ]),
    UsageEvent.aggregate<{ _id: Date; cost: number }>([
      { $match: usageMatch },
      { $group: { _id: { $dateTrunc: { date: '$createdAt', unit: bucket } }, cost: { $sum: COST } } },
      { $sort: { _id: 1 } },
    ]),
    UsageEvent.aggregate<{ _id: { model: string; provider: string; mock: boolean }; calls: number; failures: number; cost: number; inputTokens: number; outputTokens: number; images: number; uncertain: number }>([
      { $match: usageMatch },
      {
        $group: {
          _id: { model: '$model', provider: '$providerType', mock: '$isMock' },
          calls: { $sum: 1 },
          failures: { $sum: { $cond: [{ $eq: ['$outcome', 'failure'] }, 1, 0] } },
          cost: { $sum: COST },
          inputTokens: { $sum: { $ifNull: ['$inputTokens', 0] } },
          outputTokens: { $sum: { $ifNull: ['$outputTokens', 0] } },
          images: { $sum: { $ifNull: ['$imageCount', 0] } },
          uncertain: { $sum: { $cond: ['$billingUncertain', 1, 0] } },
        },
      },
      { $sort: { cost: -1 } },
    ]),
    GenerationJob.aggregate<{ _id: string; name: string; attempted: number; succeeded: number; failed: number; cost: number }>([
      { $match: jobMatch },
      {
        $group: {
          _id: '$conceptId',
          name: { $last: '$concept.conceptName' },
          attempted: { $sum: 1 },
          succeeded: { $sum: { $cond: [{ $eq: ['$status', 'SUCCEEDED'] }, 1, 0] } },
          failed: { $sum: { $cond: [{ $eq: ['$status', 'FAILED'] }, 1, 0] } },
          cost: { $sum: { $ifNull: ['$cost', 0] } },
        },
      },
      { $sort: { attempted: -1 } },
    ]),
  ]);

  const status = (s: string) => jobAgg.find((x) => x._id === s)?.n ?? 0;
  const s = sessionAgg[0];
  const productionOps = ['analysis', 'transcription', 'image_generation'];
  const productionCost = usageAgg.filter((u) => productionOps.includes(u._id)).reduce((a, u) => a + u.cost, 0);
  const testCost = usageAgg.filter((u) => !productionOps.includes(u._id)).reduce((a, u) => a + u.cost, 0);

  const kpis = computeUsageKpis({
    sessions: s?.sessions ?? 0,
    attemptedImages: jobAgg.reduce((a, x) => a + x.n, 0),
    succeededImages: status('SUCCEEDED'),
    failedJobs: status('FAILED'),
    totalCost: Math.round(productionCost * 1e6) / 1e6,
    activeUsers: s?.users.length ?? 0,
    totalDurationMs: s?.dur ?? 0,
    completedSessionsWithDuration: s?.durN ?? 0,
  });

  const buckets = new Map<string, { t: string; succeeded: number; failed: number; other: number; cost: number }>();
  const slot = (d: Date) => {
    const k = d.toISOString();
    if (!buckets.has(k)) buckets.set(k, { t: k, succeeded: 0, failed: 0, other: 0, cost: 0 });
    return buckets.get(k)!;
  };
  for (const v of volume) {
    const b = slot(v._id.t);
    if (v._id.s === 'SUCCEEDED') b.succeeded += v.n;
    else if (v._id.s === 'FAILED') b.failed += v.n;
    else b.other += v.n;
  }
  for (const c of costSeries) slot(c._id).cost += Math.round(c.cost * 1e6) / 1e6;

  return {
    range: { from: from.toISOString(), to: to.toISOString(), bucket },
    kpis: { ...kpis, testCost: Math.round(testCost * 1e6) / 1e6 },
    costBreakdown: usageAgg.map((u) => ({ operation: u._id, cost: u.cost, calls: u.calls })),
    costSources: costBySource.map((c) => ({ source: c._id, calls: c.calls, cost: c.cost })),
    series: [...buckets.values()].sort((a, b) => a.t.localeCompare(b.t)),
    byModel: byModel.map((m) => ({ model: m._id.model, provider: m._id.provider, isMock: m._id.mock, calls: m.calls, failures: m.failures, cost: m.cost, inputTokens: m.inputTokens, outputTokens: m.outputTokens, images: m.images, billingUncertain: m.uncertain })),
    byConcept: byConcept.map((c) => ({ conceptId: String(c._id), name: c.name, attempted: c.attempted, succeeded: c.succeeded, failed: c.failed, cost: c.cost })),
    outcomes: { succeeded: status('SUCCEEDED'), failed: status('FAILED'), pending: status('PENDING') + status('PROCESSING') + status('RETRYING'), cancelled: status('CANCELLED') },
  };
}

export async function usageFilterOptions() {
  const [models] = await Promise.all([UsageEvent.distinct('model')]);
  return { models: (models as string[]).sort() };
}
