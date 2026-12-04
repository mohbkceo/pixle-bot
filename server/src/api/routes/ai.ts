import { Router } from 'express';
import { z } from 'zod';
import {
  AppError,
  engineSettingsSchema,
  routingSettingsSchema,
  DEFAULT_ROUTING,
  modelPricingSchema,
  modelRolesSchema,
  providerCreateSchema,
  providerUpdateSchema,
  type AiTask,
} from '../../shared';
import { openAiImageCapabilities, type ProviderCapabilities } from '../../ai';
import { GenerationJob } from '../../database';
import type { Runtime } from '../../infra';
import { h, ok, param, parse } from '../http';

const TYPE_CAPS: Record<string, ProviderCapabilities> = {
  openai: { analysis: true, vision: true, pdfInput: true, transcription: true, image: true },
};

/** Suggested model names per provider type (free text is also accepted). */
const MODEL_SUGGESTIONS: Record<string, Record<AiTask, string[]>> = {
  openai: {
    analysis: ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini', 'gpt-5-mini'],
    transcription: ['gpt-4o-mini-transcribe', 'gpt-4o-transcribe', 'whisper-1'],
    image: ['gpt-image-1', 'gpt-image-1.5', 'gpt-image-1-mini', 'gpt-image-2'],
  },
};

export function imageCapsFor(type: string, model: string) {
  if (type === 'openai') return openAiImageCapabilities(model);
  return null;
}

export function aiRouter(rt: Runtime): Router {
  const r = Router();
  const now = () => new Date();

  // ---------------------------------------------------------------- providers
  r.get(
    '/providers',
    h(async (_req, res) => {
      const settings = await rt.store.getAiSettings();
      const providers = await rt.store.listProviders();
      ok(res, {
        providers: providers.map((p) => ({
          ...p,
          capabilities: TYPE_CAPS[p.type] ?? null,
          activeFor: (Object.entries(settings.roles) as Array<[AiTask, { providerId: string } | null]>).filter(([, v]) => v?.providerId === p.id).map(([k]) => k),
        })),
      });
    }),
  );

  r.post(
    '/providers',
    h(async (req, res) => {
      const body = parse(providerCreateSchema, req.body);
      if (body.type === 'openai' && !body.apiKey) throw new AppError('VALIDATION_ERROR', 'An API key is required for OpenAI');
      const p = await rt.store.createProvider(
        { name: body.name, type: body.type, enabled: body.enabled, baseUrl: body.baseUrl ?? null, organization: body.organization ?? null, rateLimitPerMinute: body.rateLimitPerMinute ?? null },
        body.apiKey ?? null,
      );
      await rt.store.audit({ actorId: req.admin!.id, action: 'provider.create', targetType: 'provider', targetId: p.id, details: { type: p.type } }, now());
      ok(res, p, 201);
    }),
  );

  r.patch(
    '/providers/:id',
    h(async (req, res) => {
      const id = param(req, 'id');
      const { apiKey, ...patch } = parse(providerUpdateSchema, req.body);
      if (patch.enabled === false) {
        const roles = (await rt.store.getAiSettings()).roles;
        if (Object.values(roles).some((v) => v?.providerId === id)) throw new AppError('CONFLICT', 'This provider is selected in Models. Choose another provider there before disabling it.');
      }
      const p = await rt.store.updateProvider(id, patch, apiKey);
      if (!p) throw new AppError('NOT_FOUND', 'Provider not found');
      await rt.store.audit({ actorId: req.admin!.id, action: 'provider.update', targetType: 'provider', targetId: id, details: { fields: Object.keys(patch), apiKeyChanged: !!apiKey } }, now());
      ok(res, p);
    }),
  );

  r.delete(
    '/providers/:id',
    h(async (req, res) => {
      const id = param(req, 'id');
      const roles = (await rt.store.getAiSettings()).roles;
      if (Object.values(roles).some((v) => v?.providerId === id)) throw new AppError('CONFLICT', 'This provider is selected in Models and cannot be removed');
      if (await GenerationJob.exists({ 'model.providerId': id, status: { $in: ['PENDING', 'PROCESSING', 'RETRYING'] } })) {
        throw new AppError('CONFLICT', 'Jobs that use this provider are still running');
      }
      await rt.store.deleteProvider(id);
      await rt.store.audit({ actorId: req.admin!.id, action: 'provider.delete', targetType: 'provider', targetId: id }, now());
      ok(res, { deleted: true });
    }),
  );

  r.post(
    '/providers/:id/test',
    h(async (req, res) => {
      const id = param(req, 'id');
      const cfg = await rt.store.getProvider(id);
      if (!cfg) throw new AppError('NOT_FOUND', 'Provider not found');
      let result;
      try {
        const provider = await rt.ai.build(id);
        result = await provider.testConnection(15000);
      } catch (e) {
        result = { ok: false, message: (e as Error).message, latencyMs: 0 };
      }
      await rt.store.updateProvider(id, { lastTest: { ok: result.ok, message: result.message.slice(0, 300), latencyMs: result.latencyMs, at: now() } });
      ok(res, result);
    }),
  );

  // ---------------------------------------------------------------- models
  r.get(
    '/models',
    h(async (_req, res) => {
      const settings = await rt.store.getAiSettings();
      const providers = await rt.store.listProviders();
      const imageRole = settings.roles.image;
      const imageProvider = imageRole ? providers.find((p) => p.id === imageRole.providerId) : null;
      ok(res, {
        roles: settings.roles,
        pricing: settings.pricing,
        providers: providers.map((p) => ({ id: p.id, name: p.name, type: p.type, enabled: p.enabled, capabilities: TYPE_CAPS[p.type] ?? null })),
        suggestions: MODEL_SUGGESTIONS,
        imageCapabilities: imageRole && imageProvider ? imageCapsFor(imageProvider.type, imageRole.model) : null,
      });
    }),
  );

  r.get(
    '/models/capabilities',
    h(async (req, res) => {
      const q = parse(z.object({ providerId: z.string().regex(/^[a-f0-9]{24}$/i), model: z.string().min(1).max(100) }), req.query);
      const p = await rt.store.getProvider(q.providerId);
      if (!p) throw new AppError('NOT_FOUND', 'Provider not found');
      ok(res, { capabilities: imageCapsFor(p.type, q.model) });
    }),
  );

  r.put(
    '/models/roles',
    h(async (req, res) => {
      const roles = parse(modelRolesSchema, req.body);
      const capKey = { analysis: 'analysis', transcription: 'transcription', image: 'image' } as const;
      for (const task of ['analysis', 'transcription', 'image'] as const) {
        const role = roles[task];
        if (!role) continue;
        const p = await rt.store.getProvider(role.providerId);
        if (!p) throw new AppError('VALIDATION_ERROR', `${task}: provider not found`);
        if (!p.enabled) throw new AppError('VALIDATION_ERROR', `${task}: provider "${p.name}" is disabled`);
        if (!TYPE_CAPS[p.type]?.[capKey[task]]) throw new AppError('CAPABILITY_UNSUPPORTED', `${task}: provider "${p.name}" does not support this task`);
        if (task === 'image' && !imageCapsFor(p.type, role.model)) {
          throw new AppError('CAPABILITY_UNSUPPORTED', `"${role.model}" is not a supported image model for ${p.name}`);
        }
      }
      const saved = await rt.store.saveAiSettings({ roles });
      await rt.store.audit({ actorId: req.admin!.id, action: 'ai.roles.update', targetType: 'ai_settings', targetId: null, details: roles as unknown as Record<string, unknown> }, now());
      ok(res, saved.roles);
    }),
  );

  r.put(
    '/models/pricing',
    h(async (req, res) => {
      const { model, pricing } = parse(modelPricingSchema, req.body);
      const saved = await rt.store.setModelPricing(model, pricing);
      await rt.store.audit({ actorId: req.admin!.id, action: 'ai.pricing.update', targetType: 'ai_settings', targetId: model }, now());
      ok(res, saved.pricing);
    }),
  );

  r.delete(
    '/models/pricing/:model',
    h(async (req, res) => {
      const model = String(req.params.model ?? '').slice(0, 100);
      const saved = await rt.store.setModelPricing(model, null);
      await rt.store.audit({ actorId: req.admin!.id, action: 'ai.pricing.delete', targetType: 'ai_settings', targetId: model }, now());
      ok(res, saved.pricing);
    }),
  );

  r.get('/routing', h(async (_req, res) => ok(res, (await rt.store.getAiSettings()).routing ?? DEFAULT_ROUTING)));
  r.put('/routing', h(async (req, res) => {
    const routing = parse(routingSettingsSchema, req.body);
    const current = (await rt.store.getAiSettings()).routing ?? DEFAULT_ROUTING;
    if (routing.fallbackSlug !== current.fallbackSlug) {
      const active = await rt.store.listActiveConceptsWithVersions();
      if (!active.some(({ concept }) => concept.slug === routing.fallbackSlug && concept.metadata?.category === 'general' && concept.metadata.automatic)) {
        throw new AppError('VALIDATION_ERROR', 'Choose an enabled, automatic general concept with a published version');
      }
    }
    await rt.store.saveAiSettings({ routing });
    await rt.store.audit({ actorId: req.admin!.id, action: 'ai.routing.update', targetType: 'ai_settings', targetId: null, details: { old: current, routing } }, now());
    ok(res, routing);
  }));

  // ---------------------------------------------------------------- generation engine
  r.get(
    '/engine',
    h(async (_req, res) => {
      const settings = await rt.store.getAiSettings();
      const [queues, heartbeat, jobStates, providers] = await Promise.all([
        rt.queue.counts().catch(() => null),
        rt.redis.get('nb:worker:heartbeat').catch(() => null),
        GenerationJob.aggregate<{ _id: string; n: number }>([{ $match: { status: { $in: ['PENDING', 'PROCESSING', 'RETRYING'] } } }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
        rt.store.listProviders(),
      ]);
      ok(res, {
        settings: settings.engine,
        queues,
        redisAvailable: queues !== null,
        worker: heartbeat ? JSON.parse(heartbeat) : null,
        jobs: Object.fromEntries(jobStates.map((j) => [j._id, j.n])),
        providers: providers.map((p) => ({ id: p.id, name: p.name, type: p.type, enabled: p.enabled, lastTest: p.lastTest, rateLimitPerMinute: p.rateLimitPerMinute })),
      });
    }),
  );

  r.put(
    '/engine',
    h(async (req, res) => {
      const engine = parse(engineSettingsSchema, req.body);
      const saved = await rt.store.saveAiSettings({ engine });
      await rt.store.audit({ actorId: req.admin!.id, action: 'ai.engine.update', targetType: 'ai_settings', targetId: null, details: { ...engine, globalInstructions: engine.globalInstructions ? '(set)' : null } }, now());
      ok(res, saved.engine);
    }),
  );

  return r;
}
