import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { AppError, conceptCreateSchema, conceptUpdateSchema, objectIdSchema, versionCreateSchema, versionUpdateSchema } from '../../shared';
import { GenerationJob } from '../../database';
import { norm } from '../../database';
import type { JobRec } from '../../core';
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
