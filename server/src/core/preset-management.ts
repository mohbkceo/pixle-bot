import { createHash } from 'node:crypto';
import { AppError, DEFAULT_ROUTING, conceptCreateSchema, conceptMetadataSchema, normalizeCommercialText } from '../shared';
import { PIXEL_PRESETS } from '../presets/pixel';
import type { ConceptService } from './concepts';
import type { Store } from './ports';
import type { ConceptRec } from './records';

type Preset = typeof PIXEL_PRESETS[number];
const promptHash = (prompt: string) => createHash('sha256').update(prompt).digest('hex');
const versionLabel = (preset: Preset) => `PIXEL preset revision ${preset.revision}`;

function fingerprint(concept: Pick<ConceptRec, 'name' | 'description' | 'metadata' | 'quality'>) {
  return createHash('sha256').update(JSON.stringify([concept.name, concept.description, concept.metadata, concept.quality])).digest('hex');
}

export function validatePresets(presets = PIXEL_PRESETS) {
  const slugs = new Set<string>();
  const ids = new Set<string>();
  for (const preset of presets) {
    conceptCreateSchema.parse(preset);
    if (!preset.prompt.trim() || !preset.metadata.category || preset.evaluationInputs.length < 3 || slugs.has(preset.slug) || ids.has(preset.id)) {
      throw new Error(`Invalid or duplicate preset: ${preset.slug}`);
    }
    slugs.add(preset.slug);
    ids.add(preset.id);
  }
  if (slugs.size !== 33 || presets.filter((p) => p.metadata.category === 'general').length !== 1) {
    throw new Error('Expected 32 specialized PIXEL presets and one general fallback');
  }
}

export async function seedPresets(store: Store, service: ConceptService, options: { publish: boolean; enable: boolean }, presets = PIXEL_PRESETS) {
  validatePresets(presets);
  const routing = (await store.getAiSettings()).routing ?? DEFAULT_ROUTING;
  if (options.enable && (!options.publish || routing.mode !== 'automatic' || routing.maxCount > 3 || routing.fallbackSlug !== 'general-commercial-design')) {
    throw new AppError('CONFLICT', 'Enable the library with --publish in automatic mode, a maximum of three proposals, and the PIXEL fallback');
  }
  const result = { created: [], existing: [], updated: [], drafts: [], published: [], enabled: [], conflicts: [], errors: [] } as Record<'created' | 'existing' | 'updated' | 'drafts' | 'published' | 'enabled' | 'conflicts' | 'errors', string[]>;
  const ordered = [...presets].sort((a, b) => Number(b.slug === routing.fallbackSlug) - Number(a.slug === routing.fallbackSlug));
  for (const preset of ordered) {
    try {
      await store.withUserQuota(`preset-${preset.slug}`, async () => {
        let concept = (await store.listConcepts({ includeArchived: true })).find((entry) => entry.slug === preset.slug);
        const identity = { id: preset.id, origin: 'pixel' as const, revision: preset.revision, baseline: fingerprint(preset), promptHash: promptHash(preset.prompt), evaluationInputs: preset.evaluationInputs };
        if (!concept) {
          concept = await service.create(conceptCreateSchema.parse({ ...preset, prompt: undefined }), null, identity);
          result.created.push(preset.slug);
        } else {
          result.existing.push(preset.slug);
          if (concept.preset?.id !== preset.id || concept.archived || concept.preset.baseline !== fingerprint(concept) || concept.preset.revision > preset.revision) {
            result.conflicts.push(preset.slug);
            return;
          }
        }
        const versions = await store.listVersions(concept.id);
        const managed = versions.find((v) => v.prompt === preset.prompt && v.label === versionLabel(preset) && ['published', 'draft'].includes(v.status));
        const previousLabel = `PIXEL preset revision ${concept.preset?.revision}`;
        const previousHash = concept.preset?.promptHash;
        const adminVersion = versions.some((v) => !/^PIXEL preset revision \d+$/.test(v.label)
          || (v.label === versionLabel(preset) && v.prompt !== preset.prompt)
          || (v.label === previousLabel && previousHash && promptHash(v.prompt) !== previousHash));
        if ((!managed && adminVersion) || (options.publish && adminVersion)) {
          result.conflicts.push(preset.slug);
          return;
        }
        const version = managed ?? versions.find((v) => v.prompt === preset.prompt && ['published', 'draft'].includes(v.status))
          ?? await service.createVersion(concept.id, { prompt: preset.prompt, label: versionLabel(preset) }, null);
        if (!versions.some((v) => v.id === version.id)) result.drafts.push(preset.slug);
        if (concept.preset?.revision !== preset.revision || fingerprint(concept) !== identity.baseline) {
          await service.update(concept.id, { name: preset.name, description: preset.description, metadata: preset.metadata, quality: preset.quality }, null, identity);
          result.updated.push(preset.slug);
        }
        if (options.publish && version.status !== 'published') {
          await service.publish(concept.id, version.id, null);
          result.published.push(preset.slug);
        }
        if (options.enable && !concept.enabled) {
          await service.setEnabled(concept.id, true, null);
          result.enabled.push(preset.slug);
        }
      });
    } catch (error) {
      result.errors.push(`${preset.slug}: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (options.enable && preset.slug === routing.fallbackSlug && (result.errors.length || result.conflicts.length)) {
      throw new AppError('CONFLICT', 'The configured fallback could not be enabled. Resolve its preset conflict before bulk activation.');
    }
  }
  return result;
}

export async function migrateConcepts(store: Store, apply: boolean) {
  const concepts = await store.listConcepts({ includeArchived: true });
  const taken = new Set(concepts.flatMap(({ slug }) => slug ? [slug] : []));
  const changes: Array<{ id: string; slug: string }> = [];
  const unclassified: string[] = [];
  for (const concept of concepts.sort((a, b) => a.id.localeCompare(b.id))) {
    if (!concept.metadata?.category) unclassified.push(concept.id);
    if (concept.slug && concept.metadata) continue;
    const base = normalizeCommercialText(concept.name).replace(/[^a-z0-9 ]/g, '').trim().replace(/ +/g, '-').slice(0, 66).replace(/-$/, '') || 'concept';
    let slug = concept.slug ?? `legacy-${base}-${concept.id}`;
    for (let suffix = 1; !concept.slug && taken.has(slug); suffix++) slug = `legacy-${base.slice(0, 56)}-${concept.id}-${suffix}`;
    taken.add(slug);
    changes.push({ id: concept.id, slug });
    if (apply) await store.updateConcept(concept.id, { slug, metadata: concept.metadata ?? conceptMetadataSchema.parse({}) });
  }
  return { apply, total: concepts.length, changes, unclassified };
}
