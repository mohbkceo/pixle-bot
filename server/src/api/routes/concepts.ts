import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import multer from 'multer';
import sharp from 'sharp';
import { z } from 'zod';
import { AppError, DEFAULT_ROUTING, REFERENCE_ROLES, fallbackBrief, sniffMedia, conceptCreateSchema, conceptUpdateSchema, objectIdSchema, versionCreateSchema, versionUpdateSchema } from '../../shared';
import { GenerationJob } from '../../database';
import { norm } from '../../database';
import { routeConcepts } from '../../core/concept-router';
import type { ConceptMedia, JobRec } from '../../core';
import type { Runtime } from '../../infra';
import { h, ok, param, parse } from '../http';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 4 } });

export function conceptsRouter(rt: Runtime): Router {
  const r = Router();
  const svc = rt.concepts;
  const actor = (req: { admin?: { id: string } }) => req.admin!.id;

  async function detail(id: string) {
    const concept = await rt.store.getConcept(id);
    if (!concept) throw new AppError('NOT_FOUND', 'Concept not found');
    const versions = await rt.store.listVersions(id);
    return { concept, versions, publishedVersion: versions.find((v) => v.id === concept.publishedVersionId) ?? null };
  }

  r.get(
    '/',
    h(async (req, res) => {
      const includeArchived = req.query.includeArchived === '1' || req.query.includeArchived === 'true';
      const concepts = await rt.store.listConcepts({ includeArchived });
      const out = await Promise.all(
        concepts.map(async (c) => {
          const versions = await rt.store.listVersions(c.id);
          const pub = versions.find((v) => v.id === c.publishedVersionId);
          return {
            ...c,
            publishedVersion: pub ? { id: pub.id, number: pub.number, label: pub.label } : null,
            draftCount: versions.filter((v) => v.status === 'draft').length,
            versionCount: versions.length,
            promptPreview: (pub ?? versions[0])?.prompt.slice(0, 160) ?? '',
          };
        }),
      );
      ok(res, out);
    }),
  );

  r.post('/', h(async (req, res) => ok(res, await detail((await svc.create(parse(conceptCreateSchema, req.body), actor(req))).id), 201)));
  r.get('/:id', h(async (req, res) => ok(res, await detail(param(req, 'id')))));
  r.patch('/:id', h(async (req, res) => ok(res, await svc.update(param(req, 'id'), parse(conceptUpdateSchema, req.body), actor(req)))));
  r.delete(
    '/:id',
    h(async (req, res) => {
      await svc.delete(param(req, 'id'), actor(req));
      ok(res, { deleted: true });
    }),
  );
  r.post('/:id/enable', h(async (req, res) => ok(res, await svc.setEnabled(param(req, 'id'), true, actor(req)))));
  r.post('/:id/disable', h(async (req, res) => ok(res, await svc.setEnabled(param(req, 'id'), false, actor(req)))));
  r.post('/:id/duplicate', h(async (req, res) => ok(res, await svc.duplicate(param(req, 'id'), actor(req)), 201)));
  r.post('/:id/archive', h(async (req, res) => ok(res, await svc.archive(param(req, 'id'), actor(req)))));
  r.post('/:id/restore', h(async (req, res) => ok(res, await svc.restore(param(req, 'id'), actor(req)))));
  r.post('/:id/unpublish', h(async (req, res) => ok(res, await svc.unpublish(param(req, 'id'), actor(req)))));

  const mediaInfo = z.object({ role: z.enum(REFERENCE_ROLES).default('design_inspiration'), description: z.string().trim().max(300).default('') });
  const mediaPatch = z.object({
    role: z.enum(REFERENCE_ROLES).optional(), description: z.string().trim().max(300).optional(),
    enabled: z.boolean().optional(), priority: z.number().int().min(0).max(100).optional(),
  }).strict();
  const mediaId = z.string().regex(/^(?:[a-f0-9]{24}|[a-f0-9-]{36})$/i);
  const mediaTarget = z.enum(['preview', 'gallery']);

  r.post('/:id/media/:target', upload.single('image'), h(async (req, res) => {
    const id = param(req, 'id');
    const target = parse(mediaTarget, req.params.target);
    const { concept } = await detail(id);
    if (concept.archived) throw new AppError('CONFLICT', 'Restore the concept before editing its media');
    if (target === 'gallery' && (concept.gallery?.length ?? 0) >= 16) throw new AppError('LIMIT_EXCEEDED', 'A concept can store up to 16 references');
    const input = req.file?.buffer;
    if (!input || sniffMedia(input).category !== 'image') throw new AppError('UNSUPPORTED_MEDIA', 'Upload an image');
    const data = await sharp(input, { failOn: 'error', limitInputPixels: 36_000_000 }).rotate()
      .resize(1600, 1600, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 92 }).toBuffer()
      .catch(() => { throw new AppError('UNSUPPORTED_MEDIA', 'The file is not a decodable image'); });
    const imageId = randomUUID();
    const storageKey = `concepts/${id}/${imageId}.webp`;
    const metadata = parse(mediaInfo, req.body);
    const asset = await rt.storage.put(storageKey, data, 'image/webp');
    const entry: ConceptMedia = {
      ...metadata, id: imageId, storageKey, asset, enabled: true, priority: 50,
      createdBy: actor(req), createdAt: new Date(),
      ...(target === 'preview' && concept.publishedVersionId ? { versionId: concept.publishedVersionId } : {}),
    };
    if (target === 'preview') await svc.setPreview(id, entry, actor(req));
    else await svc.changeGallery(id, actor(req), (gallery) => {
      if (gallery.length >= 16) throw new AppError('LIMIT_EXCEEDED', 'A concept can store up to 16 references');
      return [...gallery, entry];
    });
    ok(res, { id: imageId }, 201);
  }));

  r.get('/:id/media/:mediaId', h(async (req, res) => {
    const { concept } = await detail(param(req, 'id'));
    const id = parse(mediaId, req.params.mediaId);
    const entry = [concept.preview, ...(concept.gallery ?? [])].find((item) => item?.id === id);
    if (!entry) throw new AppError('NOT_FOUND', 'Concept media not found');
    const data = await rt.storage.get(entry);
    res.set({ 'Content-Type': entry.asset.format === 'webp' ? 'image/webp' : entry.asset.format === 'png' ? 'image/png' : 'image/jpeg',
      'Cache-Control': 'private, max-age=300', 'X-Content-Type-Options': 'nosniff' });
    res.end(data);
  }));

  r.patch('/:id/gallery/:item', h(async (req, res) => {
    const item = parse(mediaId, req.params.item);
    const fields = parse(mediaPatch, req.body);
    const concept = await svc.changeGallery(param(req, 'id'), actor(req), (gallery) => {
      if (!gallery.some((entry) => entry.id === item)) throw new AppError('NOT_FOUND', 'Gallery reference not found');
      return gallery.map((entry) => entry.id === item ? { ...entry, ...fields } : entry);
    });
    ok(res, concept.gallery);
  }));

  r.put('/:id/gallery/order', h(async (req, res) => {
    const { ids } = parse(z.object({ ids: z.array(mediaId).max(16) }), req.body);
    const concept = await svc.changeGallery(param(req, 'id'), actor(req), (gallery) => {
      const indexed = new Map(gallery.map((entry) => [entry.id, entry]));
      if (ids.length !== gallery.length || new Set(ids).size !== ids.length || ids.some((id) => !indexed.has(id))) throw new AppError('CONFLICT', 'Gallery contents changed; reload and try again');
      return ids.map((id) => indexed.get(id)!);
    });
    ok(res, concept.gallery);
  }));

  r.delete('/:id/gallery/:item', h(async (req, res) => {
    const item = parse(mediaId, req.params.item);
    // The immutable batch plans may still contain this asset. Remove its association only.
    await svc.changeGallery(param(req, 'id'), actor(req), (gallery) => gallery.filter((entry) => entry.id !== item));
    ok(res, { deleted: true });
  }));
  r.delete('/:id/preview', h(async (req, res) => {
    await svc.setPreview(param(req, 'id'), null, actor(req));
    ok(res, { deleted: true });
  }));

  r.post('/:id/route-test', h(async (req, res) => {
    const id = param(req, 'id');
    await detail(id);
    const { sampleText } = parse(z.object({ sampleText: z.string().trim().min(1).max(4000) }), req.body);
    const [{ routing = DEFAULT_ROUTING }, concepts] = await Promise.all([rt.store.getAiSettings(), rt.store.listConcepts({ includeArchived: true })]);
    const candidates = await Promise.all(concepts.map(async (concept) => ({
      concept, version: concept.publishedVersionId ? await rt.store.getVersion(concept.publishedVersionId) : null,
    })));
    const { decision } = routeConcepts(fallbackBrief(sampleText), candidates, routing, {}, sampleText);
    ok(res, { ...decision, conceptDiagnostic: decision.candidates.find((candidate) => candidate.conceptId === id) });
  }));

  // ---------------------------------------------------------------- versions
  r.get('/:id/versions', h(async (req, res) => ok(res, await rt.store.listVersions(param(req, 'id')))));
  r.post('/:id/versions', h(async (req, res) => ok(res, await svc.createVersion(param(req, 'id'), parse(versionCreateSchema, req.body), actor(req)), 201)));
  r.patch('/:id/versions/:vid', h(async (req, res) => ok(res, await svc.updateDraft(param(req, 'id'), param(req, 'vid'), parse(versionUpdateSchema, req.body), actor(req)))));
  r.post('/:id/versions/:vid/publish', h(async (req, res) => ok(res, await svc.publish(param(req, 'id'), param(req, 'vid'), actor(req)))));
  r.post('/:id/versions/:vid/duplicate', h(async (req, res) => ok(res, await svc.duplicateVersion(param(req, 'id'), param(req, 'vid'), actor(req)), 201)));
  r.post('/:id/versions/:vid/restore', h(async (req, res) => ok(res, await svc.restoreVersion(param(req, 'id'), param(req, 'vid'), actor(req)))));
  r.post('/:id/versions/:vid/archive', h(async (req, res) => ok(res, await svc.archiveVersion(param(req, 'id'), param(req, 'vid'), actor(req)))));

  // ---------------------------------------------------------------- test generation
  r.post(
    '/:id/test',
    upload.array('images', 4),
    h(async (req, res) => {
      const id = param(req, 'id');
      const body = parse(z.object({ versionId: objectIdSchema, sampleText: z.string().trim().min(1, 'Sample text is required').max(4000) }), req.body);
      const files = (req.files as Express.Multer.File[] | undefined) ?? [];
      const job = await rt.orchestrator.createTestGeneration({ conceptId: id, versionId: body.versionId, sampleText: body.sampleText, references: files.map((f) => f.buffer), actorId: actor(req) });
      ok(res, job, 202);
    }),
  );

  r.get(
    '/:id/tests',
    h(async (req, res) => {
      const id = param(req, 'id');
      const jobs = norm<JobRec[]>(await GenerationJob.find({ conceptId: id, isTest: true }).sort({ createdAt: -1 }).limit(12).lean());
      ok(res, jobs.map((j) => ({ ...j, finalPrompt: undefined })));
    }),
  );

  return r;
}
