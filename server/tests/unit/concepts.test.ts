import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TestHarness } from '../support';

test('a concept cannot be enabled without a published version', async () => {
  const h = new TestHarness();
  const c = await h.concepts.create({ name: 'X', description: '', prompt: 'p' }, 'admin');
  await assert.rejects(h.concepts.setEnabled(c.id, true, 'admin'), /Publish a prompt version/);
  const v = (await h.store.listVersions(c.id))[0]!;
  await h.concepts.publish(c.id, v.id, 'admin');
  assert.equal((await h.concepts.setEnabled(c.id, true, 'admin')).enabled, true);
});

test('published versions are immutable; exactly one published version', async () => {
  const h = new TestHarness();
  const c = await h.concepts.create({ name: 'X', description: '', prompt: 'v1' }, 'admin');
  const v1 = (await h.store.listVersions(c.id))[0]!;
  await h.concepts.publish(c.id, v1.id, 'admin');
  await assert.rejects(h.concepts.updateDraft(c.id, v1.id, { prompt: 'changed' }, 'admin'), /Only draft versions/);
  const v2 = await h.concepts.createVersion(c.id, { prompt: 'v2' }, 'admin');
  await h.concepts.updateDraft(c.id, v2.id, { prompt: 'v2 edited' }, 'admin');
  await h.concepts.publish(c.id, v2.id, 'admin');
  const versions = await h.store.listVersions(c.id);
  assert.deepEqual(versions.map((v) => [v.number, v.status]), [[2, 'published'], [1, 'superseded']]);
  assert.equal((await h.store.getConcept(c.id))!.publishedVersionId, v2.id);
  await assert.rejects(h.concepts.publish(c.id, v1.id, 'admin'), /Restore/);
});

test('restore publishes a NEW version derived from the old one', async () => {
  const h = new TestHarness();
  const c = await h.concepts.create({ name: 'X', description: '', prompt: 'original' }, 'admin');
  const v1 = (await h.store.listVersions(c.id))[0]!;
  await h.concepts.publish(c.id, v1.id, 'admin');
  const v2 = await h.concepts.createVersion(c.id, { prompt: 'worse' }, 'admin');
  await h.concepts.publish(c.id, v2.id, 'admin');
  const v3 = await h.concepts.restoreVersion(c.id, v1.id, 'admin');
  assert.equal(v3.number, 3);
  assert.equal(v3.prompt, 'original');
  assert.equal(v3.derivedFromVersionId, v1.id);
  assert.equal(v3.status, 'published');
});

test('unpublishing disables the concept; archiving keeps history; delete only without history', async () => {
  const h = new TestHarness();
  await h.useMockProvider();
  const c = await h.addConcept('X', 'p');
  await h.concepts.unpublish(c.id, 'admin');
  const after = (await h.store.getConcept(c.id))!;
  assert.equal(after.enabled, false);
  assert.equal(after.publishedVersionId, null);

  const used = await h.addConcept('Used', 'p');
  await h.text(1, '/new');
  await h.text(1, 'x');
  await h.text(1, '/done');
  await h.drain();
  await assert.rejects(h.concepts.delete(used.id, 'admin'), /only be archived/);
  const archived = await h.concepts.archive(used.id, 'admin');
  assert.equal(archived.archived && !archived.enabled, true);
  const jobs = [...h.store.jobs.values()].filter((j) => j.conceptId === used.id);
  assert.equal(jobs.length, 1, 'history still linked to the archived concept');
  await h.concepts.delete(c.id, 'admin');
  assert.equal(await h.store.getConcept(c.id), null);
});

test('duplicate copies prompt and quality into a disabled concept with a draft', async () => {
  const h = new TestHarness();
  const c = await h.addConcept('Orig', 'the prompt');
  await h.concepts.update(c.id, { quality: { qualityPreset: 'high', referenceFidelity: 'high', upscaling: true } }, 'admin');
  const copy = await h.concepts.duplicate(c.id, 'admin');
  assert.equal(copy.enabled, false);
  assert.deepEqual(copy.quality, { qualityPreset: 'high', referenceFidelity: 'high', upscaling: true });
  const [v] = await h.store.listVersions(copy.id);
  assert.equal(v!.status, 'draft');
  assert.equal(v!.prompt, 'the prompt');
});

test('archived versions: published cannot be archived directly', async () => {
  const h = new TestHarness();
  const c = await h.addConcept('X', 'p');
  await assert.rejects(h.concepts.archiveVersion(c.id, c.publishedVersionId!, 'admin'), /Unpublish/);
  const d = await h.concepts.createVersion(c.id, { prompt: 'draft' }, 'admin');
  assert.equal((await h.concepts.archiveVersion(c.id, d.id, 'admin')).status, 'archived');
});
