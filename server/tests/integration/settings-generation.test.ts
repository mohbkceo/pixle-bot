import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_ROUTING, SERVICES, type GenerationSettings } from '../../src/shared';
import { TestHarness } from '../support';

const settings: Omit<GenerationSettings, 'dailyGenerationQuota'> = {
  designsPerRequest: 2, qualityPreset: 'high', referenceFidelity: 'strict', aspectRatio: '16:9',
};

test('generation settings cap an existing router and apply only to inheriting concepts', async () => {
  const h = new TestHarness();
  await h.useMockProvider();
  const a = await h.addConcept('A concept', 'Prompt A');
  const b = await h.addConcept('B concept', 'Prompt B');
  const c = await h.addConcept('C concept', 'Prompt C');
  await h.store.updateConcept(a.id, { slug: 'a-concept' });
  await h.store.updateConcept(b.id, { slug: 'b-concept' });
  await h.store.updateConcept(c.id, { slug: 'c-concept' });
  await h.concepts.update(b.id, { quality: { qualityPreset: 'standard', referenceFidelity: 'low', upscaling: false } }, 'admin');
  await h.store.saveBotSettings({ generation: settings });
  await h.text(100, '/new');
  await h.text(100, 'Design a shop sign using red letters.');
  await h.text(100, '/done');
  await h.drain();
  const user = (await h.store.findTelegramUser(100))!;
  const session = (await h.store.findLatestSession(user.id))!;
  const [batch] = await h.store.listBatches(session.id);
  assert.equal(batch!.jobCount, 2);
  assert.equal(batch!.requirements.dimensions.aspectRatio, '16:9');
  const selected = batch!.plan!.selections;
  assert.equal(selected.find((s) => s.concept.conceptId === a.id)?.concept.quality.qualityPreset, 'high');
  assert.equal(selected.find((s) => s.concept.conceptId === a.id)?.concept.quality.referenceFidelity, 'high');
  assert.equal(selected.find((s) => s.concept.conceptId === b.id)?.concept.quality.referenceFidelity, 'low');

  await h.text(101, '/new');
  await h.text(101, 'Design an indoor sign that is exactly 50x70cm.');
  await h.text(101, '/done');
  await h.drain();
  const explicit = (await h.store.findLatestSession((await h.store.findTelegramUser(101))!.id))!;
  const [explicitBatch] = await h.store.listBatches(explicit.id);
  assert.equal(explicitBatch!.requirements.dimensions.aspectRatio, '5:7');
  assert.deepEqual(explicitBatch!.requirements.dimensions.physical, { widthMm: 500, heightMm: 700 });
});

test('maintenance preserves queued jobs and history while custom and unlimited quotas apply per user', async () => {
  const h = new TestHarness();
  await h.useMockProvider();
  await h.addConcept('A concept', 'Prompt A');
  await h.addConcept('B concept', 'Prompt B');
  await h.store.saveAiSettings({ routing: { ...DEFAULT_ROUTING, mode: 'legacy' } });
  const bot = await h.store.getBotSettings();
  await h.store.saveBotSettings({ limits: { ...bot.limits, dailyGenerationQuota: 1 }, generation: { ...settings, aspectRatio: 'automatic' } });
  await h.text(200, '/account');
  await h.text(201, '/account');
  const custom = [...h.store.users.values()].find((u) => u.telegramId === 200)!;
  const unlimited = [...h.store.users.values()].find((u) => u.telegramId === 201)!;
  custom.limitOverride = { mode: 'custom', value: 1 };
  unlimited.limitOverride = { mode: 'unlimited' };
  for (const id of [200, 201]) {
    await h.text(id, '/new');
    await h.text(id, 'Design a purple banner.');
    await h.text(id, '/done');
  }
  await h.store.saveBotSettings({ config: { ...bot.config, acceptRequests: false, maintenanceMessage: 'Back soon.' } });
  await h.text(202, '/new');
  assert.equal(h.telegram.messages(202).at(-1), 'Back soon.');
  await h.drain();
  assert.equal(h.telegram.images(200).length, 0);
  assert.equal(h.telegram.images(201).length, 2);
  const completed = (await h.store.findLatestSession(unlimited.id))!;
  assert.equal(completed.analysis?.requirements.dimensions.aspectRatio, SERVICES.advertising_banner.ratio);
  await h.text(201, '/history');
  assert.match(h.telegram.messages(201).at(-1)!, /Your generations/);
  await h.text(201, '/account');
  assert.match(h.telegram.messages(201).at(-1)!, /2 \/ Unlimited/);
  await h.store.saveBotSettings({ config: { ...bot.config, acceptRequests: true } });
  await h.text(202, '/new');
  assert.equal((await h.store.findLatestSession((await h.store.findTelegramUser(202))!.id))?.status, 'COLLECTING');
});
