import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { previewEstimate } from '../../core/batch-plan';
import { createRuntime } from '../../infra';
import { PIXEL_PRESETS } from '../../presets/pixel';
import { SERVICE_IDS, SERVICES } from '../../shared';
import { failScript } from './concept-script-runtime';

export async function main() {
  const { values } = parseArgs({ options: {
    'dry-run': { type: 'boolean' }, apply: { type: 'boolean' }, category: { type: 'string' },
    limit: { type: 'string' }, 'max-budget-usd': { type: 'string' }, regenerate: { type: 'boolean' },
  } });
  if (values['dry-run'] && values.apply) throw new Error('Choose either --dry-run or --apply');
  const category = SERVICE_IDS.find((id) => id === values.category);
  if (values.category && !category) throw new Error('Unknown service category');
  const limit = Number(values.limit ?? (values.apply ? 0 : 33));
  const budget = Number(values['max-budget-usd'] ?? 0);
  if (!Number.isInteger(limit) || limit < 1 || limit > 33) throw new Error('Provide a limit from 1 to 33');
  if (values.apply && (!Number.isFinite(budget) || budget <= 0)) throw new Error('--apply requires a positive --max-budget-usd');
  const presets = PIXEL_PRESETS.filter((p) => !category || p.metadata.category === category);
  if (!values.apply) {
    console.log(JSON.stringify({ dryRun: true, count: Math.min(presets.length, limit), presets: presets.slice(0, limit).map(({ slug }) => slug) }, null, 2));
    return;
  }
  const runtime = await createRuntime('concept-previews');
  try {
    const image = await runtime.ai.forTask('image');
    const price = image.pricing?.perImage;
    if (price == null) throw new Error('Set an estimated per-image price for the configured image model in AI Control');
    const bySlug = new Map((await runtime.store.listConcepts({ includeArchived: false })).map((concept) => [concept.slug, concept]));
    const candidates = [];
    const skipped: string[] = [];
    const failures: string[] = [];
    for (const preset of presets) {
      const concept = bySlug.get(preset.slug);
      if (!concept?.publishedVersionId) {
        skipped.push(`${preset.slug} (no published version)`);
        continue;
      }
      if (!values.regenerate && concept.preview?.versionId === concept.publishedVersionId && await runtime.storage.stat(concept.preview)) {
        skipped.push(`${preset.slug} (valid preview)`);
        continue;
      }
      candidates.push({ preset, concept, versionId: concept.publishedVersionId });
      if (candidates.length === limit) break;
    }
    const estimatedCostUsd = previewEstimate(candidates.length, price, budget);
    console.error(`Estimated cost $ ${estimatedCostUsd.toFixed(2)} for ${candidates.length} image call(s). Budget $ ${budget.toFixed(2)}.`);
    const generated: string[] = [];
    for (const { preset, concept, versionId } of candidates) {
      try {
        const job = await runtime.orchestrator.createTestGeneration({
          conceptId: concept.id, versionId, references: [], actorId: 'preset-preview',
          sampleText: `${preset.evaluationInputs[0]}. Fictional preview brand: Atelier Nova. Omit contact details, addresses and certifications.`,
          outputMode: SERVICES[preset.metadata.category!].mode, dispatch: false, model: image.snapshot,
        });
        if (await runtime.orchestrator.runGeneration(job.id, { executionId: randomUUID(), finalAttempt: true }) !== 'succeeded') throw new Error('Preview generation failed; see its test history');
        const result = await runtime.store.getImageByJob(job.id);
        if (!result?.asset) throw new Error('Preview image is unavailable in storage');
        await runtime.concepts.setPreview(concept.id, {
          id: result.id, asset: result.asset, storageKey: result.storageKey, role: 'design_inspiration',
          description: 'Preset preview', enabled: true, priority: 50, createdAt: new Date(), createdBy: null, versionId,
        }, null);
        generated.push(preset.slug);
      } catch (error) {
        failures.push(`${preset.slug}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    console.log(JSON.stringify({ estimatedCostUsd, generated, skipped, failures }, null, 2));
    if (failures.length) process.exitCode = 1;
  } finally {
    await runtime.close();
  }
}

main().catch(failScript);
