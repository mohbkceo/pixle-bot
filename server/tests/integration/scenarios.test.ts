import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { ProviderError } from '../../src/ai';
import { ManualClock, TestHarness } from '../support';

const USER = 111;
const png = (color = '#c33') => sharp({ create: { width: 64, height: 80, channels: 3, background: color } }).png().toBuffer();
const OGG = Buffer.concat([Buffer.from('OggS'), Buffer.alloc(200, 1)]);

async function sessionOf(h: TestHarness, telegramId = USER) {
  const user = [...h.store.users.values()].find((u) => u.telegramId === telegramId)!;
  return (await h.store.findLatestSession(user.id))!;
}

test('Scenario A — normal generation: 2 texts, 1 voice, 3 images, 50x70cm, /done', async () => {
  const h = new TestHarness();
  await h.useMockProvider();
  await h.addConcept('Alpha', 'Bold flat poster style.');
  await h.addConcept('Beta', 'Soft watercolor style.');

  await h.text(USER, '/new');
  await h.text(USER, 'A poster for my bakery "Golden Crust"');
  await h.text(USER, 'Show fresh croissants on a wooden table');
  await h.voice(USER, OGG);
  await h.photo(USER, await png('#a52'));
  await h.photo(USER, await png('#5a2'));
  await h.photo(USER, await png('#25a'), 'our logo');
  await h.text(USER, '50x70cm');

  // Nothing AI-related happens before /done.
  assert.equal(h.queue.tasks.length, 0);
  assert.equal(h.store.usage.size, 0);

  await h.text(USER, '/done');
  await h.drain();

  const s = await sessionOf(h);
  assert.equal(s.status, 'COMPLETED');
  assert.equal(s.finalInputCount, 7);
  assert.equal(s.analysis?.requirements.dimensions.aspectRatio, '5:7');
  assert.deepEqual(s.analysis?.requirements.dimensions.physical, { widthMm: 500, heightMm: 700 });

  const jobs = await h.store.listJobs({ sessionId: s.id });
  assert.equal(jobs.length, 2, 'exactly one job per active concept');
  assert.ok(jobs.every((j) => j.status === 'SUCCEEDED'));
  assert.equal(new Set(jobs.map((j) => j.conceptId)).size, 2);

  const images = await h.store.listImages({ sessionId: s.id });
  assert.equal(images.length, 2);
  for (const img of images) {
    assert.ok(Math.abs(img.width / img.height - 5 / 7) < 0.01, 'every image follows the resolved ratio');
    assert.equal(img.delivery.status, 'DELIVERED');
    assert.ok(h.storage.objects.has(img.storageKey));
    // The storage metadata (Cloudinary asset reference) is persisted with the image and its thumbnail.
    assert.equal(img.asset?.publicId, h.storage.objects.get(img.storageKey)!.asset.publicId);
    assert.equal(img.thumbAsset?.publicId, h.storage.objects.get(img.thumbKey)!.asset.publicId);
    assert.equal(img.asset?.bytes, img.bytes);
  }
  const fileInputs = (await h.store.listInputs(s.id)).filter((i) => i.file);
  assert.equal(fileInputs.length, 4, 'voice + 3 photos stored');
  assert.ok(fileInputs.every((i) => i.file!.asset?.publicId === i.file!.storageKey));
  assert.equal(fileInputs.find((i) => i.kind === 'voice')!.file!.asset?.resourceType, 'video');
  const [batch] = await h.store.listBatches(s.id);
  assert.ok(batch!.referenceKeys.length > 0 && batch!.referenceKeys.every((r) => r.asset?.publicId === r.storageKey), 'references carry their asset metadata');
  // Physical size requested -> delivered as documents (uncompressed).
  assert.equal(h.telegram.images(USER).length, 2);
  assert.ok(h.telegram.messages(USER).some((m) => m.includes('All 2 images are ready')));

  // The voice message was transcribed and every AI operation produced a usage event.
  const voice = (await h.store.listInputs(s.id)).find((i) => i.kind === 'voice')!;
  assert.ok(voice.transcript?.text.includes('mock transcription'));
  const ops = [...h.store.usage.values()].map((u) => u.operation).sort();
  assert.deepEqual(ops, ['analysis', 'image_generation', 'image_generation', 'transcription']);
  assert.ok([...h.store.usage.values()].every((u) => u.isMock && u.sessionId === s.id));
  assert.ok(jobs.every((j) => j.cost !== null && j.cost > 0));
});

test('Scenario B — disabled concept produces no job', async () => {
  const h = new TestHarness();
  await h.useMockProvider();
  await h.addConcept('A', 'a');
  await h.addConcept('B', 'b');
  const c = await h.addConcept('C', 'c', false);
  await h.text(USER, '/new');
  await h.text(USER, 'square post of a cat');
  await h.text(USER, '/done');
  await h.drain();
  const s = await sessionOf(h);
  const jobs = await h.store.listJobs({ sessionId: s.id });
  assert.equal(jobs.length, 2);
  assert.ok(!jobs.some((j) => j.conceptId === c.id));
  assert.equal(s.analysis?.requirements.dimensions.aspectRatio, '1:1');
});

test('Scenario C — publishing a new version does not alter queued jobs', async () => {
  const h = new TestHarness();
  await h.useMockProvider();
  const a = await h.addConcept('A', 'PROMPT-V1');
  for (const p of ['PROMPT-V2', 'PROMPT-V3']) {
    const v = await h.concepts.createVersion(a.id, { prompt: p }, 'admin');
    await h.concepts.publish(a.id, v.id, 'admin');
  }
  await h.text(USER, '/new');
  await h.text(USER, 'a dog, 9:16');
  await h.text(USER, '/done');
  // Run analysis only -> batch created, generation queued but not executed.
  const analysis = h.queue.tasks.shift()!;
  await h.orchestrator.runAnalysis(analysis.id, { executionId: 'x', finalAttempt: false });
  const [job] = await h.store.listJobs({ sessionId: (await sessionOf(h)).id });
  assert.equal(job!.concept.versionNumber, 3);

  const v4 = await h.concepts.createVersion(a.id, { prompt: 'PROMPT-V4' }, 'admin');
  await h.concepts.publish(a.id, v4.id, 'admin');
  await h.drain();

  const done = (await h.store.getJob(job!.id))!;
  assert.equal(done.status, 'SUCCEEDED');
  assert.equal(done.concept.versionNumber, 3);
  assert.ok(done.finalPrompt!.includes('PROMPT-V3') && !done.finalPrompt!.includes('PROMPT-V4'));

  // A new session uses v4.
  await h.text(USER, '/new');
  await h.text(USER, 'a cat');
  await h.text(USER, '/done');
  await h.drain();
  const [job2] = await h.store.listJobs({ sessionId: (await sessionOf(h)).id });
  assert.equal(job2!.concept.versionNumber, 4);
  // Only one published version exists.
  assert.equal((await h.store.listVersions(a.id)).filter((v) => v.status === 'published').length, 1);
});

test('Scenario D — duplicate /done, duplicate updates and duplicate queue deliveries', async () => {
  const h = new TestHarness();
  await h.useMockProvider();
  await h.addConcept('A', 'a');
  await h.addConcept('B', 'b');
  await h.text(USER, '/new');
  await h.text(USER, 'mountains at dawn');
  await Promise.all([h.text(USER, '/done'), h.text(USER, '/done'), h.text(USER, 'done')]);
  assert.equal(h.queue.tasks.filter((t) => t.type === 'analysis').length, 1);

  // Telegram re-sends the same update id -> ignored.
  const upd = { update_id: 9999, message: { message_id: 5000, date: 1, chat: { id: USER, type: 'private' }, from: { id: USER }, text: '/done' } };
  assert.equal(await h.rawUpdate(upd), 'processed');
  assert.equal(await h.rawUpdate(upd), 'duplicate');

  const s = await sessionOf(h);
  // Simulate the queue delivering the analysis twice and every job twice.
  await h.orchestrator.runAnalysis(s.id, { executionId: 'dup1', finalAttempt: false });
  await h.orchestrator.runAnalysis(s.id, { executionId: 'dup2', finalAttempt: false });
  const jobs = await h.store.listJobs({ sessionId: s.id });
  for (const j of jobs) {
    await h.orchestrator.runGeneration(j.id, { executionId: `g1-${j.id}`, finalAttempt: false });
    await h.orchestrator.runGeneration(j.id, { executionId: `g2-${j.id}`, finalAttempt: false });
  }
  await h.drain();
  for (const img of await h.store.listImages({ sessionId: s.id })) await h.orchestrator.runDelivery(img.id);

  assert.equal((await h.store.listBatches(s.id)).length, 1, 'one initial batch');
  assert.equal((await h.store.listJobs({ sessionId: s.id })).length, 2, 'no duplicate jobs');
  assert.equal((await h.store.listImages({ sessionId: s.id })).length, 2, 'no duplicate outputs');
  assert.equal(h.telegram.images(USER).length, 2, 'no duplicate result delivery');
  assert.equal([...h.store.usage.values()].filter((u) => u.operation === 'image_generation').length, 2, 'no duplicate charges');
  assert.equal(h.telegram.messages(USER).filter((m) => m.includes('images are ready')).length, 1);
});

test('Scenario E — partial failure, then retry of only the failed job', async () => {
  let failB = true;
  const h = new TestHarness({ hooks: { failImage: (req) => (failB && req.label === 'B' ? new ProviderError('content_policy', 'rejected by safety system') : null) } });
  await h.useMockProvider();
  await h.addConcept('A', 'a');
  await h.addConcept('B', 'b');
  await h.text(USER, '/new');
  await h.text(USER, 'a lighthouse');
  await h.text(USER, '/done');
  await h.drain();

  const s = await sessionOf(h);
  assert.equal(s.status, 'PARTIALLY_COMPLETED');
  const jobs = await h.store.listJobs({ sessionId: s.id });
  const a = jobs.find((j) => j.concept.conceptName === 'A')!;
  const b = jobs.find((j) => j.concept.conceptName === 'B')!;
  assert.equal(a.status, 'SUCCEEDED');
  assert.equal(b.status, 'FAILED');
  assert.equal(b.error?.code, 'content_policy');
  assert.equal(b.attempts, 1, 'non-retryable errors are not retried');
  assert.equal(h.telegram.images(USER).length, 1, 'image A is delivered');
  assert.ok(h.telegram.messages(USER).some((m) => m.includes('1 of 2 images are ready') && m.includes('B')));

  await assert.rejects(h.orchestrator.retryJob(a.id, 'admin'), /Only failed jobs/);
  failB = false;
  await h.orchestrator.retryJob(b.id, 'admin');
  await h.drain();
  assert.equal((await h.store.getJob(b.id))!.status, 'SUCCEEDED');
  assert.equal((await h.store.getJob(a.id))!.attempts, 1, 'successful job not reprocessed');
  assert.equal((await sessionOf(h)).status, 'COMPLETED');
  assert.equal(h.telegram.images(USER).length, 2);
  assert.ok(h.telegram.images(USER)[1]!.text.includes('retried'));
});

test('Scenario F — worker crash during generation is recovered without duplicates', async () => {
  const clock = new ManualClock(Date.now());
  let providerCalls = 0;
  const h = new TestHarness({ clock, hooks: { onImage: () => providerCalls++ } });
  await h.useMockProvider();
  await h.addConcept('A', 'a');
  await h.text(USER, '/new');
  await h.text(USER, 'a bridge');
  await h.text(USER, '/done');
  const an = h.queue.tasks.shift()!;
  await h.orchestrator.runAnalysis(an.id, { executionId: 'a', finalAttempt: false });
  const [job] = await h.store.listJobs({ sessionId: (await sessionOf(h)).id });
  h.queue.tasks = []; // the worker picked the job up ...

  // ... it stores the image, then crashes before marking the job succeeded.
  const realTransition = h.store.transitionJob.bind(h.store);
  h.store.transitionJob = async (id, from, to, patch) => {
    if (to === 'SUCCEEDED') throw new Error('process killed');
    return realTransition(id, from, to, patch);
  };
  await assert.rejects(h.orchestrator.runGeneration(job!.id, { executionId: 'crash', finalAttempt: false }), /process killed/);
  h.store.transitionJob = realTransition;
  assert.equal((await h.store.getJob(job!.id))!.status, 'PROCESSING');
  assert.equal(providerCalls, 1);

  // While the lease is valid, a duplicate delivery cannot steal the job.
  assert.equal(await h.orchestrator.runGeneration(job!.id, { executionId: 'dup', finalAttempt: false }), 'skipped');

  // Restart: lease expires, maintenance re-enqueues, the stored result is reused.
  clock.advance(60 * 60_000);
  const stats = await h.orchestrator.recover();
  assert.equal(stats.jobs, 1);
  await h.drain();
  const recovered = (await h.store.getJob(job!.id))!;
  assert.equal(recovered.status, 'SUCCEEDED');
  assert.equal(providerCalls, 1, 'no second provider call');
  assert.equal((await h.store.listImages({ sessionId: recovered.sessionId! })).length, 1);
  assert.equal((await sessionOf(h)).status, 'COMPLETED');
  assert.equal(h.telegram.images(USER).length, 1);
});

test('Recovery — queue outage at /done is recovered; nothing is lost', async () => {
  const clock = new ManualClock(Date.now());
  const h = new TestHarness({ clock });
  await h.useMockProvider();
  await h.addConcept('A', 'a');
  await h.text(USER, '/new');
  await h.text(USER, 'sunset');
  h.queue.failNext = true;
  await h.text(USER, '/done');
  assert.ok(h.telegram.messages(USER).at(-1)!.includes('delayed'));
  assert.equal((await sessionOf(h)).status, 'FINALIZING');
  clock.advance(2 * 60_000);
  assert.equal((await h.orchestrator.recover()).analysis, 1);
  await h.drain();
  assert.equal((await sessionOf(h)).status, 'COMPLETED');
});

test('Retryable provider errors are retried with a bounded budget', async () => {
  let failures = 1;
  const h = new TestHarness({ hooks: { failImage: () => (failures-- > 0 ? new ProviderError('rate_limit', 'slow down') : null) } });
  await h.useMockProvider();
  await h.addConcept('A', 'a');
  await h.text(USER, '/new');
  await h.text(USER, 'x');
  await h.text(USER, '/done');
  await h.drain();
  const [job] = await h.store.listJobs({ sessionId: (await sessionOf(h)).id });
  assert.equal(job!.status, 'SUCCEEDED');
  assert.equal(job!.attempts, 2);
  const gen = [...h.store.usage.values()].filter((u) => u.jobId === job!.id);
  assert.deepEqual(gen.map((g) => g.outcome).sort(), ['failure', 'success']);

  const h2 = new TestHarness({ hooks: { failImage: () => new ProviderError('unavailable', 'down', { billingUncertain: true }) } });
  await h2.useMockProvider();
  await h2.addConcept('A', 'a');
  await h2.text(USER, '/new');
  await h2.text(USER, 'x');
  await h2.text(USER, '/done');
  await h2.drain();
  const [j2] = await h2.store.listJobs({ sessionId: (await sessionOf(h2)).id });
  assert.equal(j2!.status, 'FAILED');
  assert.equal(j2!.attempts, 1, 'an uncertain provider charge is not repeated automatically');
  assert.ok([...h2.store.usage.values()].filter((u) => u.jobId === j2!.id).every((u) => u.billingUncertain && u.outcome === "failure"));
  assert.equal((await sessionOf(h2)).status, 'FAILED');
});

test('Concept disabled while a batch is running: existing job still completes', async () => {
  const h = new TestHarness();
  await h.useMockProvider();
  const a = await h.addConcept('A', 'a');
  await h.text(USER, '/new');
  await h.text(USER, 'x');
  await h.text(USER, '/done');
  const an = h.queue.tasks.shift()!;
  await h.orchestrator.runAnalysis(an.id, { executionId: 'a', finalAttempt: false });
  await h.concepts.setEnabled(a.id, false, 'admin');
  await h.drain();
  assert.equal((await sessionOf(h)).status, 'COMPLETED');
});

test('No active concepts: the session fails clearly and the user is told', async () => {
  const h = new TestHarness();
  await h.useMockProvider();
  await h.text(USER, '/new');
  await h.text(USER, 'x');
  await h.text(USER, '/done');
  await h.drain();
  const s = await sessionOf(h);
  assert.equal(s.status, 'FAILED');
  assert.ok(h.telegram.messages(USER).some((m) => m.includes('No image styles are active')));
});

test('Missing AI configuration fails the session without silent fallback', async () => {
  const h = new TestHarness();
  await h.addConcept('A', 'a');
  await h.text(USER, '/new');
  await h.text(USER, 'x');
  await h.text(USER, '/done');
  await h.drain();
  const s = await sessionOf(h);
  assert.equal(s.status, 'FAILED');
  assert.match(s.failureReason ?? '', /No analysis model/);
});

test('Invalid AI analysis output is retried, then falls back to raw user text with a warning', async () => {
  const h = new TestHarness({ hooks: { analysisOutput: () => ({ nonsense: true }) } });
  await h.useMockProvider();
  await h.addConcept('A', 'a');
  await h.text(USER, '/new');
  await h.text(USER, 'red bicycle, 16:9');
  await h.text(USER, '/done');
  await h.drain();
  const s = await sessionOf(h);
  assert.equal(s.status, 'COMPLETED');
  assert.equal(s.analysis?.analysisSource, 'fallback');
  assert.ok(s.analysis?.requirements.description.includes('red bicycle'));
  assert.equal(s.analysis?.requirements.dimensions.aspectRatio, '16:9');
  assert.equal([...h.store.usage.values()].filter((u) => u.operation === 'analysis').length, 3, 'each attempt recorded');
});

test('Conflicting dimensions -> clarification question -> answer resolves it', async () => {
  const h = new TestHarness();
  await h.useMockProvider();
  await h.addConcept('A', 'a');
  await h.text(USER, '/new');
  await h.text(USER, 'poster 50x70cm');
  await h.text(USER, 'make it an Instagram story');
  await h.text(USER, '/done');
  await h.drain();
  let s = await sessionOf(h);
  assert.equal(s.status, 'WAITING_FOR_CLARIFICATION');
  assert.equal((await h.store.listJobs({ sessionId: s.id })).length, 0, 'no generation before clarification');
  assert.ok(h.telegram.messages(USER).some((m) => m.includes('conflicting size')));

  await h.text(USER, '9:16 please');
  await h.drain();
  s = await sessionOf(h);
  assert.equal(s.status, 'COMPLETED');
  assert.equal(s.analysis?.requirements.dimensions.aspectRatio, '9:16');
});

test('Delivery: transient Telegram failure is retried; permanent failure is recorded and summary still sent', async () => {
  const h = new TestHarness();
  await h.useMockProvider();
  await h.addConcept('A', 'a');
  h.telegram.failSends = 1;
  await h.text(USER, '/new');
  await h.text(USER, 'x');
  await h.text(USER, '/done');
  await h.drain();
  const [img] = await h.store.listImages({ sessionId: (await sessionOf(h)).id });
  assert.equal(img!.delivery.status, 'DELIVERED');
  assert.equal(img!.delivery.attempts, 2);

  const h2 = new TestHarness();
  await h2.useMockProvider();
  await h2.addConcept('A', 'a');
  h2.telegram.failSends = 10;
  h2.telegram.failStatus = 403; // bot blocked by the user
  await h2.text(USER, '/new');
  await h2.text(USER, 'x');
  await h2.text(USER, '/done');
  await h2.drain();
  const [img2] = await h2.store.listImages({ sessionId: (await sessionOf(h2)).id });
  assert.equal(img2!.delivery.status, 'FAILED');
  assert.equal(img2!.delivery.attempts, 5);
  assert.equal((await h2.store.getBotSettings()).recentDeliveryFailures.length, 1);
  assert.ok(h2.telegram.messages(USER).some((m) => m.includes('ready')));
});

test('Transient storage failure after a successful provider call is retried in place, without regenerating', async () => {
  const h = new TestHarness();
  await h.useMockProvider();
  await h.addConcept('A', 'a');
  await h.text(USER, '/new');
  await h.text(USER, 'x');
  await h.text(USER, '/done');
  h.storage.failPuts = 1;
  await h.drain();
  const [job] = await h.store.listJobs({ sessionId: (await sessionOf(h)).id });
  assert.equal(job!.status, 'SUCCEEDED');
  assert.equal(job!.attempts, 1, 'the image was not generated (and billed) twice');
  assert.equal(h.telegram.images(USER).length, 1, 'delivered exactly once');
  const [img] = await h.store.listImages({ sessionId: job!.sessionId! });
  assert.equal(img!.delivery.status, 'DELIVERED');
  assert.equal(img!.delivery.attempts, 1, 'sent right after generation, before storage');
});

test('Outputs larger than the storage limit are sent at full quality, then stored re-encoded to fit', async () => {
  const h = new TestHarness();
  await h.useMockProvider();
  await h.addConcept('A', 'a');
  await h.text(USER, '/new');
  await h.text(USER, 'x');
  await h.text(USER, '/done');
  h.storage.maxImageBytes = 60_000; // the mock output PNG is ~110 KB
  await h.drain();
  const s = await sessionOf(h);
  const [job] = await h.store.listJobs({ sessionId: s.id });
  assert.equal(job!.status, 'SUCCEEDED', job!.error?.message);
  const [img] = await h.store.listImages({ sessionId: s.id });
  assert.ok(img!.bytes <= 60_000, `stored copy fits the limit (${img!.bytes} bytes)`);
  assert.ok(h.storage.objects.has(img!.storageKey));
  const [sent] = h.telegram.images(USER);
  assert.ok(sent!.bytes! > img!.bytes, 'the user received the full-quality original, not the reduced copy');
  assert.equal(s.status, 'COMPLETED');
});

test('Storage unavailable: the output is never reported as stored; the job fails clearly after its retries', async () => {
  const h = new TestHarness();
  await h.useMockProvider();
  await h.addConcept('A', 'a');
  await h.text(USER, '/new');
  await h.text(USER, 'x');
  await h.text(USER, '/done');
  h.storage.failPuts = 1000;
  await h.drain();
  const s = await sessionOf(h);
  const [job] = await h.store.listJobs({ sessionId: s.id });
  assert.equal(job!.status, 'FAILED');
  assert.equal(job!.attempts, 1, 'not regenerated: the user already has the image');
  assert.match(job!.error?.message ?? '', /could not be processed or stored: Storage unavailable/);
  assert.ok(job!.error?.deliveredMessageId, 'the failure records that the image reached Telegram');
  assert.equal((await h.store.listImages({ sessionId: s.id })).length, 0, 'no image record without stored bytes');
  assert.equal(h.telegram.images(USER).length, 1, 'the image is sent to the user before storage is attempted');
  assert.equal(s.status, 'FAILED');
  assert.ok(h.telegram.messages(USER).some((m) => m.includes('ready')), 'the summary does not tell the user a delivered image failed');
});

test('Admin test generation: real pipeline, not delivered, not counted as production', async () => {
  const h = new TestHarness();
  await h.useMockProvider();
  const c = await h.concepts.create({ name: 'Draft concept', description: '', prompt: 'DRAFT PROMPT' }, 'admin');
  const v = (await h.store.listVersions(c.id))[0]!;
  const job = await h.orchestrator.createTestGeneration({ conceptId: c.id, versionId: v.id, sampleText: 'a fox, 4:5', references: [await png()], actorId: 'admin' });
  await h.drain();
  const done = (await h.store.getJob(job.id))!;
  assert.equal(done.status, 'SUCCEEDED');
  assert.ok(done.isTest);
  const img = (await h.store.getImageByJob(job.id))!;
  assert.ok(Math.abs(img.width / img.height - 0.8) < 0.01);
  assert.equal(img.delivery.status, 'NOT_APPLICABLE');
  assert.equal(h.telegram.images().length, 0);
  assert.equal((await h.store.getVersion(v.id))!.status, 'draft', 'tests never publish');
  assert.equal((await h.store.getConcept(c.id))!.generationCount, 0);
  assert.ok([...h.store.usage.values()].some((u) => u.operation === 'test_generation'));
});

test('Admin re-run creates a new batch with current configuration', async () => {
  const h = new TestHarness();
  await h.useMockProvider();
  await h.addConcept('A', 'a');
  await h.text(USER, '/new');
  await h.text(USER, 'x');
  await h.text(USER, '/done');
  await h.drain();
  await h.addConcept('B', 'b');
  const s = await sessionOf(h);
  await h.orchestrator.rerunSession(s.id, 'admin');
  await h.drain();
  assert.equal((await h.store.listBatches(s.id)).length, 2);
  assert.equal((await h.store.listJobs({ sessionId: s.id })).length, 3);
  assert.equal((await sessionOf(h)).status, 'COMPLETED');
});
