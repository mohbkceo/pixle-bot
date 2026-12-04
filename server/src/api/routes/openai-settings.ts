import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { createProviderFactory, openAiImageCapabilities } from '../../ai';
import { AIProviderConfig, AiSettings } from '../../database';
import type { Runtime } from '../../infra';
import { AppError, type AiTask, type ModelRoles } from '../../shared';
import { h, ok, parse } from '../http';

const tasks = ['image', 'analysis', 'transcription'] as const;
const apiKey = z.string().trim().max(512).optional();
const role = z.object({ model: z.string().trim().min(1).max(100), override: z.boolean(), apiKey });
const optionsSchema = z.object({
  baseUrl: z.string().trim().url().max(300).nullable().optional(),
  organization: z.string().trim().max(100).nullable().optional(),
  rateLimitPerMinute: z.number().int().min(1).max(10000).nullable().optional(),
});
const form = z.object({ apiKey, options: optionsSchema.optional(), roles: z.object({ image: role, analysis: role, transcription: role }) });
const testForm = z.object({ apiKey, options: optionsSchema.optional(), task: z.enum(tasks).optional(), useMain: z.boolean().optional() });

export function modelsForRole(models: string[], task: AiTask) {
  return models.filter((model) => {
    if (task === 'image') return !!openAiImageCapabilities(model);
    if (task === 'transcription') return /^(whisper-1|gpt-4o-(mini-)?transcribe)(-|$)/.test(model);
    return /^(gpt-(4o|4\.1|5)(-|$)|chatgpt-4o-latest$|o1(-\d{4}|$)|o3(-\d{4}|$)|o4-mini(-|$))/.test(model)
      && !/audio|transcribe|realtime|tts|instruct|codex|image|search|diarize|deep-research|moderation|(?:^|-)pro(?:-|$)/.test(model);
  });
}

export function openAiSettingsRouter(rt: Runtime) {
  const r = Router();
  async function current() {
    const [settings, providers, doc] = await Promise.all([
      rt.store.getAiSettings(), rt.store.listProviders(), AiSettings.findOne({ key: 'global' }).lean(),
    ]);
    const available = providers.filter((p) => p.type === 'openai' && p.enabled);
    const id = doc?.primaryOpenAiProviderId ?? tasks.map((task) => settings.roles[task]?.providerId).find((candidate) => available.some((p) => p.id === candidate));
    return { roles: settings.roles, providers, main: available.find((p) => p.id === id) ?? available[0] ?? null, revision: doc?.openAiRevision ?? 0 };
  }

  async function test(key: string | null | undefined, configuration: { baseUrl: string | null; organization: string | null } | null) {
    if (!key) throw new AppError('VALIDATION_ERROR', 'Enter an OpenAI API key');
    const provider = createProviderFactory()({
      id: 'connection-test', type: 'openai', name: 'OpenAI', apiKey: key,
      baseUrl: configuration?.baseUrl ?? null, organization: configuration?.organization ?? null,
    });
    const result = await provider.testConnection(15000);
    if (!result.ok) throw new AppError('VALIDATION_ERROR', 'OpenAI could not validate this API key');
    return result.models ?? [];
  }

  r.get('/', h(async (_req, res) => {
    const { main, roles, providers, revision } = await current();
    ok(res, {
      configured: !!main?.hasApiKey, last4: main?.apiKeyLast4 ?? null, connected: main?.lastTest?.ok ?? null, revision,
      options: { baseUrl: main?.baseUrl ?? null, organization: main?.organization ?? null, rateLimitPerMinute: main?.rateLimitPerMinute ?? null },
      roles: Object.fromEntries(tasks.map((task) => {
        const binding = roles[task];
        return [task, {
          model: binding?.model ?? '', override: !!binding && binding.providerId !== main?.id,
          configured: !!providers.find((p) => p.id === binding?.providerId)?.hasApiKey,
        }];
      })),
    });
  }));

  r.post('/test', h(async (req, res) => {
    const input = parse(testForm, req.body);
    const { main, roles, providers } = await current();
    const task = input.task;
    const existing = task && roles[task] && !input.useMain ? providers.find((p) => p.id === roles[task]?.providerId) : main;
    const configuration = { baseUrl: null, organization: null, ...existing, ...input.options };
    if (existing && configuration.baseUrl !== existing.baseUrl && !input.apiKey) throw new AppError('VALIDATION_ERROR', 'Enter an API key for the new endpoint');
    const models = await test(input.apiKey || (existing ? await rt.store.getProviderSecret(existing.id) : null), configuration);
    ok(res, { connected: true, models: Object.fromEntries(tasks.map((role) => [role, modelsForRole(models, role)])) });
  }));

  r.patch('/', h(async (req, res) => {
    const input = parse(form, req.body);
    const saved = await rt.store.withUserQuota('integration-openai', async () => {
      const { main, roles, providers, revision } = await current();
      const mainSecret = input.apiKey || (main ? await rt.store.getProviderSecret(main.id) : null);
      const mainOptions = { baseUrl: main?.baseUrl ?? null, organization: main?.organization ?? null, rateLimitPerMinute: main?.rateLimitPerMinute ?? null, ...input.options };
      if (main && mainOptions.baseUrl !== main.baseUrl && !input.apiKey) throw new AppError('VALIDATION_ERROR', 'Enter an API key for the new endpoint');
      const newEndpoint = !!main && (mainOptions.baseUrl !== main.baseUrl || mainOptions.organization !== main.organization);
      const mainModels = await test(mainSecret, mainOptions);
      const plan = await Promise.all(tasks.map(async (task) => {
        const inputRole = input.roles[task];
        const previous = roles[task];
        const alternate = previous?.providerId !== main?.id ? providers.find((p) => p.id === previous?.providerId) : undefined;
        const configuration = inputRole.override ? alternate ?? mainOptions : mainOptions;
        const overrideKey = inputRole.override ? inputRole.apiKey || (alternate ? await rt.store.getProviderSecret(alternate.id) : null) : null;
        const models = inputRole.override ? await test(overrideKey, configuration) : mainModels;
        const unchanged = previous?.model === inputRole.model && (inputRole.override ? !!alternate : previous.providerId === main?.id);
        if (!models.includes(inputRole.model) || (!unchanged && !modelsForRole(models, task).includes(inputRole.model))) {
          throw new AppError('CAPABILITY_UNSUPPORTED', 'Select an available model for ' + task);
        }
        return { task, model: inputRole.model, override: inputRole.override, alternate, overrideKey, configuration, replaceOverride: !!inputRole.apiKey };
      }));

      const session = await mongoose.startSession();
      try {
        return await session.withTransaction(async () => {
          const keyFields = (key: string) => ({ apiKeyEnc: rt.secrets.encrypt(key), apiKeyLast4: key.slice(-4) });
          const lastTest = { ok: true, message: 'Connected', latencyMs: 0, at: new Date() };
          let mainId = newEndpoint ? undefined : main?.id;
          if (mainId) {
            const result = await AIProviderConfig.updateOne({ _id: mainId }, { $set: { lastTest, rateLimitPerMinute: mainOptions.rateLimitPerMinute, ...(input.apiKey ? keyFields(input.apiKey) : {}) } }, { session });
            if (!result.matchedCount) throw new AppError('CONFLICT', 'The existing OpenAI provider changed. Try again.');
          } else {
            const [created] = await AIProviderConfig.create([{ name: 'OpenAI', type: 'openai', ...mainOptions, ...keyFields(mainSecret!), lastTest }], { session });
            mainId = String(created!._id);
          }
          const next: ModelRoles = { ...roles };
          for (const entry of plan) {
            let providerId = mainId;
            if (entry.override) {
              if (entry.alternate && !entry.replaceOverride) providerId = entry.alternate.id;
              else {
                // Retain the previous provider record for queued jobs and other roles sharing it.
                const [created] = await AIProviderConfig.create([{
                  name: 'OpenAI ' + entry.task, type: 'openai', baseUrl: entry.configuration?.baseUrl ?? null,
                  organization: entry.configuration?.organization ?? null, rateLimitPerMinute: entry.configuration?.rateLimitPerMinute ?? null,
                  ...keyFields(entry.overrideKey!), lastTest,
                }], { session });
                providerId = String(created!._id);
              }
            }
            next[entry.task] = { model: entry.model, providerId };
          }
          const result = await AiSettings.updateOne(
            { key: 'global', $and: [{ roles }, revision ? { openAiRevision: revision } : { openAiRevision: { $exists: false } }] },
            { $set: { roles: next, primaryOpenAiProviderId: mainId, openAiRevision: revision + 1 } }, { session },
          );
          if (!result.matchedCount) throw new AppError('CONFLICT', 'OpenAI settings changed. Reload and try again.');
          return { connected: true, revision: revision + 1 };
        });
      } finally {
        await session.endSession();
      }
    });
    await rt.store.audit({ actorId: req.admin!.id, action: 'settings.openai', targetType: 'ai_settings', targetId: null }, new Date());
    ok(res, saved);
  }));
  return r;
}
