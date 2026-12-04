import { randomUUID } from 'node:crypto';
import {
  AppError,
  DEFAULT_QUALITY_SETTINGS,
  type ConceptCreateInput,
  type ConceptUpdateInput,
  type VersionCreateInput,
} from '../shared';
import type { Clock, Store } from './ports';
import type { ConceptMedia, ConceptRec, ConceptVersionRec } from './records';

/**
 * Concept & prompt-version lifecycle.
 *  - A Concept is primarily one versioned prompt plus at most three quality settings.
 *  - Exactly one published version per Concept; published versions are immutable.
 *  - Editing a published prompt creates a new draft. Restoring = new version derived from an old one.
 *  - A Concept can only be enabled when it has a published version.
 *  - Running/queued jobs carry a snapshot, so version changes never alter them.
 */
export class ConceptService {
  constructor(
    private readonly store: Store,
    private readonly clock: Clock,
  ) {}

  private async mustConcept(id: string): Promise<ConceptRec> {
    const c = await this.store.getConcept(id);
    if (!c) throw new AppError('NOT_FOUND', 'Concept not found');
    return c;
  }

  private async mustVersion(conceptId: string, versionId: string): Promise<ConceptVersionRec> {
    const v = await this.store.getVersion(versionId);
    if (!v || v.conceptId !== conceptId) throw new AppError('NOT_FOUND', 'Version not found');
    return v;
  }

  async create(input: ConceptCreateInput, actorId: string | null, preset?: ConceptRec['preset']): Promise<ConceptRec> {
    const concept = await this.store.createConcept({
      name: input.name,
      slug: input.slug ?? `concept-${randomUUID()}`,
      metadata: input.metadata,
      preset,
      description: input.description ?? '',
      enabled: false,
      archived: false,
      publishedVersionId: null,
      latestVersionNumber: 0,
      quality: input.quality ?? DEFAULT_QUALITY_SETTINGS,
      inheritGenerationDefaults: !input.quality,
      generationCount: 0,
    });
    if (input.prompt) await this.createVersion(concept.id, { prompt: input.prompt, label: 'Initial version' }, actorId);
    await this.store.audit({ actorId, action: 'concept.create', targetType: 'concept', targetId: concept.id, details: { name: concept.name } }, this.clock.now());
    return (await this.store.getConcept(concept.id))!;
  }

  async update(id: string, input: ConceptUpdateInput, actorId: string | null, preset?: ConceptRec['preset']): Promise<ConceptRec> {
    const c = await this.mustConcept(id);
    if (c.archived) throw new AppError('CONFLICT', 'Archived concepts cannot be edited. Restore it first.');
    const patch = { ...input, ...(input.quality && input.inheritGenerationDefaults === undefined ? { inheritGenerationDefaults: false } : {}), ...(preset ? { preset } : {}) };
    const updated = await this.store.updateConcept(id, patch);
    await this.store.audit({ actorId, action: 'concept.update', targetType: 'concept', targetId: id, details: { fields: Object.keys(input) } }, this.clock.now());
    return updated!;
  }

  async setPreview(id: string, preview: ConceptMedia | null, actorId: string | null) {
    return this.changeMedia(id, actorId, 'preview', () => ({ preview }));
  }

  async changeGallery(id: string, actorId: string | null, change: (entries: ConceptMedia[]) => ConceptMedia[]) {
    return this.changeMedia(id, actorId, 'gallery', (concept) => ({ gallery: change(concept.gallery ?? []) }));
  }

  private async changeMedia(id: string, actorId: string | null, feature: 'gallery' | 'preview', change: (concept: ConceptRec) => Partial<ConceptRec>) {
    return this.store.withUserQuota(`concept-media-${id}`, async () => {
      const concept = await this.mustConcept(id);
      if (concept.archived) throw new AppError('CONFLICT', 'Restore the concept before editing its media');
      const updated = await this.store.updateConcept(id, change(concept));
      await this.store.audit({ actorId, action: `concept.${feature}.update`, targetType: 'concept', targetId: id, details: {} }, this.clock.now());
      return updated!;
    });
  }

  async setEnabled(id: string, enabled: boolean, actorId: string | null): Promise<ConceptRec> {
    const c = await this.mustConcept(id);
    if (enabled) {
      if (c.archived) throw new AppError('CONFLICT', 'Archived concepts cannot be enabled');
      if (c.preset && (await this.store.getAiSettings()).routing?.mode === 'legacy') throw new AppError('CONFLICT', 'PIXEL library presets require automatic or manual routing');
      if (!c.publishedVersionId) throw new AppError('CONCEPT_HAS_NO_PUBLISHED_VERSION', 'Publish a prompt version before enabling this concept');
    }
    const updated = await this.store.updateConcept(id, { enabled });
    await this.store.audit({ actorId, action: enabled ? 'concept.enable' : 'concept.disable', targetType: 'concept', targetId: id }, this.clock.now());
    return updated!;
  }

  async duplicate(id: string, actorId: string | null): Promise<ConceptRec> {
    const c = await this.mustConcept(id);
    const versions = await this.store.listVersions(id);
    const source = versions.find((v) => v.id === c.publishedVersionId) ?? versions.sort((a, b) => b.number - a.number)[0];
    const copy = await this.store.createConcept({
      name: `${c.name} (copy)`.slice(0, 80),
      slug: `concept-${randomUUID()}`,
      metadata: c.metadata ? { ...c.metadata, automatic: false } : undefined,
      description: c.description,
      enabled: false,
      archived: false,
      publishedVersionId: null,
      latestVersionNumber: 0,
      quality: { ...c.quality },
      inheritGenerationDefaults: c.inheritGenerationDefaults,
      generationCount: 0,
    });
    if (source) {
      await this.createVersion(copy.id, { prompt: source.prompt, label: `Copied from ${c.name} v${source.number}` }, actorId);
    }
    await this.store.audit({ actorId, action: 'concept.duplicate', targetType: 'concept', targetId: copy.id, details: { sourceId: id } }, this.clock.now());
    return (await this.store.getConcept(copy.id))!;
  }

  async archive(id: string, actorId: string | null): Promise<ConceptRec> {
    await this.mustConcept(id);
    const updated = await this.store.updateConcept(id, { archived: true, enabled: false });
    await this.store.audit({ actorId, action: 'concept.archive', targetType: 'concept', targetId: id }, this.clock.now());
    return updated!;
  }

  async restore(id: string, actorId: string | null): Promise<ConceptRec> {
    await this.mustConcept(id);
    const updated = await this.store.updateConcept(id, { archived: false });
    await this.store.audit({ actorId, action: 'concept.unarchive', targetType: 'concept', targetId: id }, this.clock.now());
    return updated!;
  }

  /** Hard delete is only allowed for concepts that never produced jobs; otherwise archive (history must stay valid). */
  async delete(id: string, actorId: string | null): Promise<void> {
    await this.mustConcept(id);
    if ((await this.store.countJobsForConcept(id)) > 0) {
      throw new AppError('CONFLICT', 'This concept has generation history and can only be archived');
    }
    await this.store.deleteConcept(id);
    await this.store.audit({ actorId, action: 'concept.delete', targetType: 'concept', targetId: id }, this.clock.now());
  }

  async createVersion(conceptId: string, input: VersionCreateInput, actorId: string | null): Promise<ConceptVersionRec> {
    const c = await this.mustConcept(conceptId);
    if (c.archived) throw new AppError('CONFLICT', 'Archived concepts cannot get new versions');
    if (input.fromVersionId) await this.mustVersion(conceptId, input.fromVersionId);
    const number = await this.store.nextVersionNumber(conceptId);
    const v = await this.store.createVersion({
      conceptId,
      number,
      label: input.label || `Version ${number}`,
      prompt: input.prompt,
      status: 'draft',
      derivedFromVersionId: input.fromVersionId ?? null,
      publishedAt: null,
      createdBy: actorId,
    });
    await this.store.audit({ actorId, action: 'version.create', targetType: 'concept_version', targetId: v.id, details: { conceptId, number } }, this.clock.now());
    return v;
  }

  async updateDraft(conceptId: string, versionId: string, patch: { prompt?: string; label?: string }, actorId: string | null): Promise<ConceptVersionRec> {
    const v = await this.mustVersion(conceptId, versionId);
    if (v.status !== 'draft') throw new AppError('VERSION_IMMUTABLE', 'Only draft versions can be edited. Create a new version instead.');
    const updated = await this.store.updateVersion(versionId, patch, ['draft']);
    if (!updated) throw new AppError('VERSION_IMMUTABLE', 'This version was published meanwhile and can no longer be edited');
    await this.store.audit({ actorId, action: 'version.update', targetType: 'concept_version', targetId: versionId }, this.clock.now());
    return updated;
  }

  async duplicateVersion(conceptId: string, versionId: string, actorId: string | null): Promise<ConceptVersionRec> {
    const v = await this.mustVersion(conceptId, versionId);
    return this.createVersion(conceptId, { prompt: v.prompt, label: `Copy of v${v.number}`, fromVersionId: v.id }, actorId);
  }

  async publish(conceptId: string, versionId: string, actorId: string | null): Promise<ConceptVersionRec> {
    const c = await this.mustConcept(conceptId);
    if (c.archived) throw new AppError('CONFLICT', 'Archived concepts cannot publish versions');
    const v = await this.mustVersion(conceptId, versionId);
    if (v.status === 'published') return v;
    if (v.status !== 'draft') {
      throw new AppError('CONCEPT_NOT_PUBLISHABLE', 'Only drafts can be published. Use "Restore" to republish an earlier version.');
    }
    if (!v.prompt.trim()) throw new AppError('CONCEPT_NOT_PUBLISHABLE', 'Cannot publish an empty prompt');
    const published = await this.store.publishVersion(conceptId, versionId, this.clock.now());
    await this.store.audit({ actorId, action: 'version.publish', targetType: 'concept_version', targetId: versionId, details: { conceptId, number: v.number } }, this.clock.now());
    return published;
  }

  /** Restore an earlier version by publishing a NEW version derived from it (history stays linear). */
  async restoreVersion(conceptId: string, versionId: string, actorId: string | null): Promise<ConceptVersionRec> {
    const v = await this.mustVersion(conceptId, versionId);
    const draft = await this.createVersion(conceptId, { prompt: v.prompt, label: `Restored from v${v.number}`, fromVersionId: v.id }, actorId);
    return this.publish(conceptId, draft.id, actorId);
  }

  /** Deactivate the published version. The concept is disabled because it no longer has a usable prompt. */
  async unpublish(conceptId: string, actorId: string | null): Promise<ConceptRec> {
    const c = await this.mustConcept(conceptId);
    if (!c.publishedVersionId) throw new AppError('CONFLICT', 'This concept has no published version');
    await this.store.unpublishConcept(conceptId);
    await this.store.audit({ actorId, action: 'version.unpublish', targetType: 'concept', targetId: conceptId }, this.clock.now());
    return (await this.store.getConcept(conceptId))!;
  }

  async archiveVersion(conceptId: string, versionId: string, actorId: string | null): Promise<ConceptVersionRec> {
    const v = await this.mustVersion(conceptId, versionId);
    if (v.status === 'published') throw new AppError('CONFLICT', 'Unpublish or replace the published version before archiving it');
    const updated = await this.store.updateVersion(versionId, { status: 'archived' }, ['draft', 'superseded']);
    if (!updated) throw new AppError('CONFLICT', 'Version state changed; reload and try again');
    await this.store.audit({ actorId, action: 'version.archive', targetType: 'concept_version', targetId: versionId }, this.clock.now());
    return updated;
  }
}
