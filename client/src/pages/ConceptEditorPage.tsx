import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Archive, ArchiveRestore, Copy, FilePlus2, FlaskConical, GitCompare, History, ImagePlus, Lock, Pencil, RotateCcw, Rocket, Save, Trash2, Undo2, X } from 'lucide-react';
import type { QualitySettings } from '@nb/shared';
import { api, errorText } from '../lib/api';
import { dateTime, duration, money, relative } from '../lib/format';
import { diffLines } from '../lib/diff';
import { ConceptCommercialSettings, ConceptReferences } from './ConceptCommercialPanels';
import type { ConceptDetail, ConceptVersion, ImageCaps, Job, ModelsResponse } from '../lib/types';
import { Badge, Button, Card, ConfirmDialog, Dialog, ErrorState, Field, Input, Notice, Segmented, Select, Spinner, StatusBadge, Switch, Textarea, cx, useToast } from '../components/ui';

const VERSION_TONE = { draft: 'neutral', published: 'good', superseded: 'neutral', archived: 'neutral' } as const;

export function ConceptEditorPage({ canEdit }: { canEdit: boolean }) {
  const { id = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const q = useQuery({ queryKey: ['concept', id], queryFn: () => api.get<ConceptDetail>(`/concepts/${id}`) });
  const models = useQuery({ queryKey: ['models'], queryFn: () => api.get<ModelsResponse>('/ai/models') });

  const selectedId = params.get('v');
  const versions = useMemo(() => (q.data?.versions ?? []).filter((v) => params.get('archived') === '1' || v.status !== 'archived'), [q.data, params]);
  const selected = useMemo(() => {
    const all = q.data?.versions ?? [];
    return all.find((v) => v.id === selectedId) ?? all.find((v) => v.status === 'draft') ?? q.data?.publishedVersion ?? all[0] ?? null;
  }, [q.data, selectedId]);
  const select = (v: ConceptVersion) => setParams((p) => { p.set('v', v.id); return p; }, { replace: true });

  const [editDetails, setEditDetails] = useState(false);
  const [compare, setCompare] = useState(false);
  const [confirm, setConfirm] = useState<null | 'archive' | 'delete' | 'unpublish' | { publish: ConceptVersion } | { restore: ConceptVersion }>(null);
  const testRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (params.get('panel') === 'test' && q.data) testRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [params, q.data]);

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['concept', id] });
    qc.invalidateQueries({ queryKey: ['concepts'] });
  };
  const act = useMutation({
    mutationFn: async (a: { path: string; method?: 'post' | 'del' }) => (a.method === 'del' ? api.del(a.path) : api.post<ConceptVersion | unknown>(a.path)),
    onError: (e) => toast('bad', errorText(e)),
  });
  const run = (path: string, msg: string, after?: (r: unknown) => void, method?: 'post' | 'del') =>
    act.mutate({ path, method }, { onSuccess: (r) => { toast('good', msg); setConfirm(null); refresh(); after?.(r); } });

  if (q.isPending) return <Spinner />;
  if (q.isError) return <ErrorState error={q.error} retry={() => q.refetch()} />;
  const { concept, publishedVersion } = q.data;
  const canEnable = !!publishedVersion && !concept.archived;

  return (
    <>
      <Link to="/concepts" className="mb-4 inline-flex items-center gap-1.5 text-[13px] text-ink-2 hover:text-ink">
        <ArrowLeft className="size-4" /> My Concepts
      </Link>

      <div className="mb-6 flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-[22px] font-bold tracking-[-0.01em]">{concept.name}</h1>
            {concept.archived ? <Badge>Archived</Badge> : concept.enabled ? <Badge tone="good">Enabled</Badge> : <Badge>Disabled</Badge>}
            {canEdit && !concept.archived && (
              <button onClick={() => setEditDetails(true)} className="rounded-md p-1.5 text-ink-3 hover:bg-sunken hover:text-ink" aria-label="Edit name and description">
                <Pencil className="size-4" />
              </button>
            )}
          </div>
          <p className="mt-1 text-ink-2">{concept.description || 'No description'}</p>
          <p className="mt-1 text-[12.5px] text-ink-3">
            {concept.generationCount} generations · last modified {relative(concept.updatedAt)}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {!concept.archived && (
            <label className="mr-2 flex items-center gap-2 text-[13px] font-medium" title={!canEnable ? 'Publish a version first' : undefined}>
              <Switch checked={concept.enabled} disabled={!canEdit || (!concept.enabled && !canEnable) || act.isPending} onChange={(v) => run(`/concepts/${id}/${v ? 'enable' : 'disable'}`, v ? 'Concept enabled' : 'Concept disabled')} label="Enabled" />
              {concept.enabled ? 'Available for routing' : 'Disabled'}
            </label>
          )}
          {canEdit && (
            <>
              <Button size="sm" icon={<Copy className="size-3.5" />} onClick={() => run(`/concepts/${id}/duplicate`, 'Duplicated', (r) => navigate(`/concepts/${(r as { id: string }).id}`))}>
                Duplicate
              </Button>
              {concept.archived ? (
                <Button size="sm" icon={<ArchiveRestore className="size-3.5" />} onClick={() => run(`/concepts/${id}/restore`, 'Concept restored')}>Restore</Button>
              ) : (
                <Button size="sm" icon={<Archive className="size-3.5" />} onClick={() => setConfirm('archive')}>Archive</Button>
              )}
              <Button size="sm" variant="ghost" icon={<Trash2 className="size-3.5" />} disabled={concept.generationCount > 0} title={concept.generationCount > 0 ? 'Has generation history — archive instead' : undefined} onClick={() => setConfirm('delete')}>
                Delete
              </Button>
            </>
          )}
        </div>
      </div>

      {!publishedVersion && !concept.archived && <div className="mb-5"><Notice tone="warn" title="Not published">This concept has no published prompt, so it cannot be enabled. Publish a draft below.</Notice></div>}

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="min-w-0 space-y-5">
          <ConceptCommercialSettings key={concept.id} concept={concept} canEdit={canEdit && !concept.archived} refresh={refresh} />
          {selected ? (
            <PromptEditor key={selected.id} conceptId={id} version={selected} published={publishedVersion} canEdit={canEdit && !concept.archived} onChanged={refresh} onSelect={select} onPublish={(v) => setConfirm({ publish: v })} />
          ) : (
            <Card>
              <div className="flex flex-col items-center py-10 text-center">
                <p className="font-semibold">No prompt yet</p>
                <p className="mt-1 text-ink-2">Create the first version of this concept’s prompt.</p>
                {canEdit && <NewVersionButton conceptId={id} from={null} onCreated={(v) => { refresh(); select(v); }} />}
              </div>
            </Card>
          )}
          <ConceptReferences concept={concept} canEdit={canEdit && !concept.archived} refresh={refresh} />
          <div ref={testRef}>
            <TestPanel conceptId={id} versions={q.data.versions} defaultVersionId={selected?.id ?? null} canEdit={canEdit && !concept.archived} />
          </div>
        </div>

        <div className="space-y-5">
          <Card
            title={<span className="flex items-center gap-2"><History className="size-4 text-ink-3" />Versions</span>}
            padded={false}
            actions={
              <>
                {q.data.versions.length >= 2 && <Button size="sm" variant="ghost" icon={<GitCompare className="size-3.5" />} onClick={() => setCompare(true)}>Compare</Button>}
                {canEdit && !concept.archived && <NewVersionButton conceptId={id} from={publishedVersion ?? selected} compact onCreated={(v) => { refresh(); select(v); }} />}
              </>
            }
          >
            <ul className="max-h-[420px] divide-y divide-line overflow-y-auto">
              {versions.map((v) => (
                <li key={v.id}>
                  <button onClick={() => select(v)} className={cx('flex w-full items-start gap-3 px-4 py-3 text-left hover:bg-sunken/60', selected?.id === v.id && 'bg-sunken')}>
                    <span className="mt-0.5 w-8 shrink-0 text-[13px] font-semibold tabular-nums text-ink-2">v{v.number}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-medium">{v.label}</span>
                      <span className="block text-[12px] text-ink-3">{v.status === 'published' ? `Published ${relative(v.publishedAt)}` : `Edited ${relative(v.updatedAt)}`}</span>
                    </span>
                    <Badge tone={VERSION_TONE[v.status]}>{v.status === 'published' ? 'Live' : v.status}</Badge>
                  </button>
                  {selected?.id === v.id && canEdit && !concept.archived && (
                    <div className="flex flex-wrap gap-1 px-4 pb-3 pl-[60px]">
                      <Button size="sm" variant="ghost" icon={<Copy className="size-3.5" />} onClick={() => run(`/concepts/${id}/versions/${v.id}/duplicate`, `Draft created from v${v.number}`, (r) => select(r as ConceptVersion))}>Duplicate</Button>
                      {(v.status === 'superseded' || v.status === 'archived') && (
                        <Button size="sm" variant="ghost" icon={<RotateCcw className="size-3.5" />} onClick={() => setConfirm({ restore: v })}>Restore</Button>
                      )}
                      {(v.status === 'draft' || v.status === 'superseded') && (
                        <Button size="sm" variant="ghost" icon={<Archive className="size-3.5" />} onClick={() => run(`/concepts/${id}/versions/${v.id}/archive`, `v${v.number} archived`)}>Archive</Button>
                      )}
                      {v.status === 'published' && (
                        <Button size="sm" variant="ghost" icon={<Undo2 className="size-3.5" />} onClick={() => setConfirm('unpublish')}>Unpublish</Button>
                      )}
                    </div>
                  )}
                </li>
              ))}
            </ul>
            {q.data.versions.some((v) => v.status === 'archived') && (
              <button className="w-full border-t border-line px-4 py-2 text-left text-[12.5px] text-ink-3 hover:text-ink" onClick={() => setParams((p) => { if (p.get('archived') === '1') p.delete('archived'); else p.set('archived', '1'); return p; })}>
                {params.get('archived') === '1' ? 'Hide archived versions' : 'Show archived versions'}
              </button>
            )}
          </Card>

          <QualityCard conceptId={id} quality={concept.quality} inherited={concept.inheritGenerationDefaults === true} caps={models.data?.imageCapabilities ?? null} canEdit={canEdit && !concept.archived} onSaved={refresh} />
        </div>
      </div>

      {editDetails && <DetailsDialog id={id} name={concept.name} description={concept.description} onClose={() => setEditDetails(false)} onSaved={refresh} />}
      {compare && <CompareDialog versions={q.data.versions} initialB={selected?.id} onClose={() => setCompare(false)} />}

      <ConfirmDialog open={confirm === 'archive'} onClose={() => setConfirm(null)} loading={act.isPending} title="Archive concept?" confirmLabel="Archive" onConfirm={() => run(`/concepts/${id}/archive`, 'Concept archived')}>
        The concept is disabled and hidden from the main list. Past generations stay linked to it. You can restore it later.
      </ConfirmDialog>
      <ConfirmDialog open={confirm === 'delete'} onClose={() => setConfirm(null)} loading={act.isPending} danger title="Delete concept permanently?" confirmLabel="Delete" onConfirm={() => run(`/concepts/${id}`, 'Concept deleted', () => navigate('/concepts'), 'del')}>
        All versions of “{concept.name}” are deleted. This cannot be undone.
      </ConfirmDialog>
      <ConfirmDialog open={confirm === 'unpublish'} onClose={() => setConfirm(null)} loading={act.isPending} title="Unpublish the live version?" confirmLabel="Unpublish" onConfirm={() => run(`/concepts/${id}/unpublish`, 'Version unpublished; concept disabled')}>
        Without a published prompt the concept is disabled and stops generating for new sessions. Jobs already queued keep their snapshot.
      </ConfirmDialog>
      <ConfirmDialog
        open={!!confirm && typeof confirm === 'object' && 'publish' in confirm}
        onClose={() => setConfirm(null)}
        loading={act.isPending}
        title={confirm && typeof confirm === 'object' && 'publish' in confirm ? `Publish v${confirm.publish.number}?` : ''}
        confirmLabel="Publish"
        onConfirm={() => confirm && typeof confirm === 'object' && 'publish' in confirm && run(`/concepts/${id}/versions/${confirm.publish.id}/publish`, `v${confirm.publish.number} is now live`)}
      >
        {publishedVersion ? `v${publishedVersion.number} will be replaced.` : 'This becomes the first live version.'} New sessions will use it{concept.enabled ? '' : ' once the concept is enabled'}. Published versions can no longer be edited; jobs already queued keep the prompt they were created with.
      </ConfirmDialog>
      <ConfirmDialog
        open={!!confirm && typeof confirm === 'object' && 'restore' in confirm}
        onClose={() => setConfirm(null)}
        loading={act.isPending}
        title={confirm && typeof confirm === 'object' && 'restore' in confirm ? `Restore v${confirm.restore.number}?` : ''}
        confirmLabel="Restore and publish"
        onConfirm={() => confirm && typeof confirm === 'object' && 'restore' in confirm && run(`/concepts/${id}/versions/${confirm.restore.id}/restore`, 'Restored as a new published version', (r) => select(r as ConceptVersion))}
      >
        A new version is created from v{confirm && typeof confirm === 'object' && 'restore' in confirm ? confirm.restore.number : ''} and published. History is kept intact.
      </ConfirmDialog>
    </>
  );
}

// ------------------------------------------------------------------ prompt editor

function PromptEditor({ conceptId, version, published, canEdit, onChanged, onSelect, onPublish }: { conceptId: string; version: ConceptVersion; published: ConceptVersion | null; canEdit: boolean; onChanged: () => void; onSelect: (v: ConceptVersion) => void; onPublish: (v: ConceptVersion) => void }) {
  const toast = useToast();
  const [prompt, setPrompt] = useState(version.prompt);
  const [label, setLabel] = useState(version.label);
  const isDraft = version.status === 'draft';
  const dirty = isDraft && (prompt !== version.prompt || label !== version.label);
  const save = useMutation({
    mutationFn: () => api.patch<ConceptVersion>(`/concepts/${conceptId}/versions/${version.id}`, { prompt, label }),
    onSuccess: () => {
      toast('good', 'Draft saved');
      onChanged();
    },
    onError: (e) => toast('bad', errorText(e)),
  });
  const edit = useMutation({
    mutationFn: () => api.post<ConceptVersion>(`/concepts/${conceptId}/versions/${version.id}/duplicate`),
    onSuccess: (v) => {
      toast('good', `Draft v${v.number} created`);
      onChanged();
      onSelect(v);
    },
    onError: (e) => toast('bad', errorText(e)),
  });
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => dirty && e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  // Ctrl/Cmd+S saves the draft.
  const onKey = (e: KeyboardEvent) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 's' && dirty) {
      e.preventDefault();
      save.mutate();
    }
  };

  return (
    <section className="rounded-xl border border-line bg-surface" onKeyDown={onKey}>
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-3">
        <div className="flex min-w-0 items-center gap-2">
          <span className="text-[15px] font-semibold">Prompt · v{version.number}</span>
          <Badge tone={VERSION_TONE[version.status]}>{version.status === 'published' ? 'Live' : version.status}</Badge>
          {dirty && <span className="text-[12.5px] text-warn-ink">Unsaved changes</span>}
        </div>
        <div className="flex flex-wrap gap-2">
          {isDraft && canEdit && (
            <>
              <Button size="sm" icon={<Save className="size-3.5" />} disabled={!dirty || !prompt.trim()} loading={save.isPending} onClick={() => save.mutate()}>Save draft</Button>
              <Button size="sm" variant="primary" icon={<Rocket className="size-3.5" />} disabled={dirty || !version.prompt.trim()} title={dirty ? 'Save the draft first' : undefined} onClick={() => onPublish(version)}>Publish</Button>
            </>
          )}
          {!isDraft && canEdit && version.status !== 'archived' && (
            <Button size="sm" icon={<Pencil className="size-3.5" />} loading={edit.isPending} onClick={() => edit.mutate()}>Edit as new draft</Button>
          )}
        </div>
      </header>
      <div className="space-y-3 p-4">
        {!isDraft && (
          <Notice>
            <span className="inline-flex items-center gap-1.5"><Lock className="size-3.5" />{version.status === 'published' ? 'This is the live prompt. Published versions are immutable — edit a copy as a new draft.' : 'Read-only historical version.'}</span>
          </Notice>
        )}
        {isDraft && (
          <Field label="Version label">
            <Input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={80} disabled={!canEdit} />
          </Field>
        )}
        <div>
          <Textarea
            aria-label="Concept prompt"
            value={isDraft ? prompt : version.prompt}
            onChange={(e) => setPrompt(e.target.value)}
            readOnly={!isDraft || !canEdit}
            rows={16}
            maxLength={20000}
            spellCheck
            className={cx('min-h-[320px] resize-y font-mono text-[13px]', !isDraft && 'bg-sunken text-ink-2')}
            placeholder="Describe this image’s creative treatment: subject handling, composition, style, lighting, typography and constraints. Do not specify an aspect ratio — it always comes from the user."
          />
          <div className="mt-1.5 flex flex-wrap justify-between gap-2 text-[12px] text-ink-3">
            <span>The user’s requirements and size are always applied with higher priority than this prompt.</span>
            <span className="tabular-nums">{(isDraft ? prompt : version.prompt).length.toLocaleString()} / 20,000</span>
          </div>
        </div>
        {isDraft && published && (
          <details className="rounded-lg border border-line">
            <summary className="cursor-pointer px-3 py-2 text-[13px] text-ink-2">Changes compared with live v{published.number}</summary>
            <Diff a={published.prompt} b={prompt} />
          </details>
        )}
      </div>
    </section>
  );
}

function NewVersionButton({ conceptId, from, compact, onCreated }: { conceptId: string; from: ConceptVersion | null; compact?: boolean; onCreated: (v: ConceptVersion) => void }) {
  const toast = useToast();
  const m = useMutation({
    mutationFn: () => api.post<ConceptVersion>(`/concepts/${conceptId}/versions`, from ? { prompt: from.prompt, fromVersionId: from.id } : { prompt: 'Describe the creative treatment of this image.' }),
    onSuccess: (v) => {
      toast('good', `Draft v${v.number} created`);
      onCreated(v);
    },
    onError: (e) => toast('bad', errorText(e)),
  });
  return (
    <Button size="sm" variant={compact ? 'ghost' : 'primary'} className={compact ? '' : 'mt-4'} icon={<FilePlus2 className="size-3.5" />} loading={m.isPending} onClick={() => m.mutate()}>
      New version
    </Button>
  );
}

function Diff({ a, b }: { a: string; b: string }) {
  const lines = useMemo(() => diffLines(a, b), [a, b]);
  const changed = lines.some((l) => l.kind !== 'same');
  if (!changed) return <p className="px-3 pb-3 text-[13px] text-ink-3">No differences.</p>;
  return (
    <pre className="max-h-[420px] overflow-auto whitespace-pre-wrap break-words px-3 pb-3 font-mono text-[12.5px] leading-relaxed">
      {lines.map((l, i) => (
        <div key={i} className={cx(l.kind === 'add' && 'bg-good-soft text-good-ink', l.kind === 'del' && 'bg-bad-soft text-bad-ink line-through decoration-bad/40')}>
          <span className="mr-2 select-none text-ink-3">{l.kind === 'add' ? '+' : l.kind === 'del' ? '−' : ' '}</span>
          {l.text || ' '}
        </div>
      ))}
    </pre>
  );
}

function CompareDialog({ versions, initialB, onClose }: { versions: ConceptVersion[]; initialB?: string; onClose: () => void }) {
  const sorted = [...versions].sort((x, y) => y.number - x.number);
  const [b, setB] = useState(initialB ?? sorted[0]?.id ?? '');
  const [a, setA] = useState(sorted.find((v) => v.id !== (initialB ?? sorted[0]?.id))?.id ?? '');
  const va = versions.find((v) => v.id === a);
  const vb = versions.find((v) => v.id === b);
  return (
    <Dialog open onClose={onClose} title="Compare versions" wide>
      <div className="mb-4 grid gap-3 sm:grid-cols-2">
        <Field label="From">
          <Select value={a} onChange={(e) => setA(e.target.value)}>
            {sorted.map((v) => <option key={v.id} value={v.id}>v{v.number} · {v.label} ({v.status})</option>)}
          </Select>
        </Field>
        <Field label="To">
          <Select value={b} onChange={(e) => setB(e.target.value)}>
            {sorted.map((v) => <option key={v.id} value={v.id}>v{v.number} · {v.label} ({v.status})</option>)}
          </Select>
        </Field>
      </div>
      <div className="rounded-lg border border-line pt-3">{va && vb ? <Diff a={va.prompt} b={vb.prompt} /> : null}</div>
    </Dialog>
  );
}

function DetailsDialog({ id, name, description, onClose, onSaved }: { id: string; name: string; description: string; onClose: () => void; onSaved: () => void }) {
  const [n, setN] = useState(name);
  const [d, setD] = useState(description);
  const m = useMutation({ mutationFn: () => api.patch(`/concepts/${id}`, { name: n, description: d }), onSuccess: () => { onSaved(); onClose(); } });
  return (
    <Dialog open onClose={onClose} title="Edit concept" footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={!n.trim()} loading={m.isPending} onClick={() => m.mutate()}>Save</Button></>}>
      <div className="space-y-4">
        {m.isError && <Notice tone="bad">{errorText(m.error)}</Notice>}
        <Field label="Name"><Input value={n} maxLength={80} onChange={(e) => setN(e.target.value)} /></Field>
        <Field label="Short description"><Input value={d} maxLength={300} onChange={(e) => setD(e.target.value)} /></Field>
      </div>
    </Dialog>
  );
}

// ------------------------------------------------------------------ quality

function QualityCard({ conceptId, quality, inherited, caps, canEdit, onSaved }: { conceptId: string; quality: QualitySettings; inherited: boolean; caps: ImageCaps | null; canEdit: boolean; onSaved: () => void }) {
  const toast = useToast();
  const [q, setQ] = useState(quality);
  const [inherit, setInherit] = useState(inherited);
  useEffect(() => { setQ(quality); setInherit(inherited); }, [quality, inherited]);
  const dirty = inherit !== inherited || JSON.stringify(q) !== JSON.stringify(quality);
  const m = useMutation({
    mutationFn: () => api.patch(`/concepts/${conceptId}`, { quality: q, inheritGenerationDefaults: inherit }),
    onSuccess: () => { toast('good', 'Quality settings saved (applies to new jobs)'); onSaved(); },
    onError: (e) => toast('bad', errorText(e)),
  });
  const fidelityNote = !caps
    ? 'Select an image model in Settings to see how this is applied.'
    : !caps.referenceImages.supported
      ? 'The current image model does not accept reference images; fidelity has no effect.'
      : caps.inputFidelity.supported
        ? `Sent as input_fidelity=${q.referenceFidelity === 'low' ? 'low' : 'high'}, plus matching prompt wording. Not a guaranteed numeric effect.`
        : 'Applied through prompt wording only — the current model has no native fidelity control.';
  return (
    <Card title="Quality settings" description="Choose whether this concept inherits image quality and reference accuracy." actions={canEdit && <Button size="sm" variant="primary" disabled={!dirty} loading={m.isPending} onClick={() => m.mutate()}>Save</Button>}>
      <div className="space-y-5">
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" disabled={!canEdit} checked={inherit} onChange={(event) => setInherit(event.target.checked)} /> Use global generation defaults</label>
        {!inherit && <>
        <div className="space-y-1.5">
          <p className="text-[13px] font-medium">Quality preset</p>
          <Segmented label="Quality preset" value={q.qualityPreset} onChange={(v) => canEdit && setQ({ ...q, qualityPreset: v })} options={[{ value: 'standard', label: 'Standard' }, { value: 'high', label: 'High' }]} />
          <p className="text-[12.5px] text-ink-3">{caps ? `Provider quality “${caps.qualityMap[q.qualityPreset] ?? 'default'}”, and a larger render size where the model allows.` : '—'}</p>
        </div>
        <div className="space-y-1.5">
          <p className="text-[13px] font-medium">Reference fidelity</p>
          <Segmented label="Reference fidelity" value={q.referenceFidelity} onChange={(v) => canEdit && setQ({ ...q, referenceFidelity: v })} options={[{ value: 'low', label: 'Low' }, { value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }]} />
          <p className="text-[12.5px] text-ink-3">{fidelityNote}</p>
        </div>
        </>}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <p className="text-[13px] font-medium">Upscaling</p>
            <Switch checked={q.upscaling} disabled={!canEdit} onChange={(v) => setQ({ ...q, upscaling: v })} label="Upscaling" />
          </div>
          <p className="text-[12.5px] text-ink-3">Up to 2× Lanczos resampling after generation (max 4096 px). It increases pixel dimensions but does not add detail like AI super-resolution.</p>
        </div>
      </div>
    </Card>
  );
}

// ------------------------------------------------------------------ test generation

function TestPanel({ conceptId, versions, defaultVersionId, canEdit }: { conceptId: string; versions: ConceptVersion[]; defaultVersionId: string | null; canEdit: boolean }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [versionId, setVersionId] = useState(defaultVersionId ?? '');
  const [text, setText] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [jobId, setJobId] = useState<string | null>(null);
  useEffect(() => { if (defaultVersionId) setVersionId(defaultVersionId); }, [defaultVersionId]);
  const usable = versions.filter((v) => v.status !== 'archived').sort((a, b) => b.number - a.number);

  const routingTest = useMutation({
    mutationFn: () => api.post<{ primaryService: string; outputMode: string | null; selected: string[]; conceptDiagnostic?: { exclusion?: string; score: number | null } }>(`/concepts/${conceptId}/route-test`, { sampleText: text }),
    onError: (error) => toast('bad', errorText(error)),
  });
  const start = useMutation({
    mutationFn: () => {
      const fd = new FormData();
      fd.set('versionId', versionId);
      fd.set('sampleText', text);
      files.forEach((f) => fd.append('images', f));
      return api.post<Job>(`/concepts/${conceptId}/test`, fd);
    },
    onSuccess: (j) => { setJobId(j.id); qc.invalidateQueries({ queryKey: ['tests', conceptId] }); },
    onError: (e) => toast('bad', errorText(e)),
  });
  const job = useQuery({
    queryKey: ['job', jobId],
    queryFn: () => api.get<Job>(`/generations/jobs/${jobId}`),
    enabled: !!jobId,
    refetchInterval: (query) => (query.state.data && ['SUCCEEDED', 'FAILED', 'CANCELLED'].includes(query.state.data.status) ? false : 2000),
  });
  const history = useQuery({ queryKey: ['tests', conceptId], queryFn: () => api.get<Job[]>(`/concepts/${conceptId}/tests`) });
  const running = !!job.data && !['SUCCEEDED', 'FAILED', 'CANCELLED'].includes(job.data.status);
  useEffect(() => { if (job.data && !running) qc.invalidateQueries({ queryKey: ['tests', conceptId] }); }, [running, job.data, qc, conceptId]);

  return (
    <Card title={<span className="flex items-center gap-2"><FlaskConical className="size-4 text-ink-3" />Test generation</span>} description="Runs the real pipeline for this concept only. Never published, never sent to Telegram; marked as a test in usage.">
      <div className="grid gap-5 lg:grid-cols-2">
        <div className="space-y-4">
          <Field label="Version">
            <Select value={versionId} onChange={(e) => setVersionId(e.target.value)} disabled={!canEdit}>
              {usable.map((v) => <option key={v.id} value={v.id}>v{v.number} · {v.label} ({v.status === 'published' ? 'live' : v.status})</option>)}
            </Select>
          </Field>
          <Field label="Sample user request" hint="Include a size such as “1080x1350” or “50x70cm” to test aspect-ratio handling.">
            <Textarea rows={4} value={text} onChange={(e) => setText(e.target.value)} maxLength={4000} disabled={!canEdit} placeholder="A launch poster for our new citrus soda “Zest”, 50x70cm" />
          </Field>
          <div>
            <p className="mb-1.5 text-[13px] font-medium">Reference images <span className="font-normal text-ink-3">(optional, up to 4)</span></p>
            <div className="flex flex-wrap gap-2">
              {files.map((f, i) => (
                <div key={i} className="relative">
                  <FileThumb file={f} />
                  <button className="absolute -right-1.5 -top-1.5 rounded-full border border-line bg-surface p-0.5" aria-label={`Remove ${f.name}`} onClick={() => setFiles(files.filter((_, j) => j !== i))}><X className="size-3" /></button>
                </div>
              ))}
              {files.length < 4 && canEdit && (
                <label className="flex size-16 cursor-pointer items-center justify-center rounded-lg border border-dashed border-line-strong text-ink-3 hover:bg-sunken">
                  <ImagePlus className="size-5" />
                  <input type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" multiple onChange={(e) => setFiles([...files, ...Array.from((e.target as HTMLInputElement).files ?? [])].slice(0, 4))} />
                </label>
              )}
            </div>
          </div>
          {canEdit && <div className="flex flex-wrap gap-2">
            <Button variant="primary" icon={<FlaskConical className="size-4" />} disabled={!versionId || !text.trim() || running} loading={start.isPending || running} onClick={() => start.mutate()}>{running ? 'Generating…' : 'Run test'}</Button>
            <Button disabled={!text.trim()} loading={routingTest.isPending} onClick={() => routingTest.mutate()}>Test routing</Button>
          </div>}
          {routingTest.data && <Notice tone="neutral" title={routingTest.data.selected.includes(conceptId) ? 'Selected for this request' : 'Outside the selected proposals'}>
            {routingTest.data.primaryService.replaceAll('_', ' ')} · {routingTest.data.outputMode?.replaceAll('_', ' ') ?? 'legacy output'}
            {routingTest.data.conceptDiagnostic?.exclusion ? ` · ${routingTest.data.conceptDiagnostic.exclusion.replaceAll('_', ' ')}` : routingTest.data.conceptDiagnostic?.score != null ? ` · score ${routingTest.data.conceptDiagnostic.score}` : ''}
          </Notice>}
        </div>
        <div className="min-h-[220px] rounded-xl bg-sunken p-3">
          {!jobId ? (
            <p className="flex h-full min-h-[200px] items-center justify-center text-center text-[13px] text-ink-3">The test result appears here.</p>
          ) : !job.data ? (
            <Spinner />
          ) : (
            <TestResult job={job.data} />
          )}
        </div>
      </div>
      {(history.data?.length ?? 0) > 0 && (
        <div className="mt-5 border-t border-line pt-4">
          <p className="mb-2 text-[13px] font-medium">Recent tests</p>
          <div className="flex gap-2 overflow-x-auto pb-1">
            {history.data!.map((t) => (
              <button key={t.id} onClick={() => setJobId(t.id)} className={cx('shrink-0 rounded-lg border p-1 text-left', t.id === jobId ? 'border-ink' : 'border-line')} title={`v${t.concept.versionNumber} · ${t.status}`}>
                {t.imageId ? <img src={`/api/v1/generations/images/${t.imageId}/thumb`} alt="" className="size-16 rounded-md object-cover" /> : <div className="flex size-16 items-center justify-center rounded-md bg-sunken text-[11px] text-ink-3">{t.status.toLowerCase()}</div>}
                <span className="mt-1 block text-center text-[11px] text-ink-3">v{t.concept.versionNumber}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </Card>
  );
}

function TestResult({ job }: { job: Job }) {
  const img = job.image;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <StatusBadge status={job.status} />
        <span className="text-[12.5px] text-ink-2">v{job.concept.versionNumber} · {job.model.model}{job.model.providerType === 'mock' ? ' (mock)' : ''}</span>
      </div>
      {img && (
        <a href={`/api/v1/generations/images/${img.id}/content`} target="_blank" rel="noreferrer" className="block">
          <img src={`/api/v1/generations/images/${img.id}/content`} alt="Test result" className="mx-auto max-h-[360px] rounded-lg border border-line bg-surface object-contain" />
        </a>
      )}
      {job.error && <Notice tone="bad" title={job.error.code}>{job.error.message}</Notice>}
      <div className="grid grid-cols-2 gap-2 text-[12.5px]">
        <span className="text-ink-3">Duration</span><span>{duration(job.durationMs)}</span>
        <span className="text-ink-3">Cost</span><span>{money(job.cost)} {job.costSource === 'unpriced' ? '(no pricing)' : job.cost != null ? '(estimated)' : ''}</span>
        {img && <><span className="text-ink-3">Output</span><span>{img.width}×{img.height} · {img.dimensions.aspectRatio}</span></>}
        {img && <><span className="text-ink-3">Size handling</span><span>{img.adjustment.note}</span></>}
        <span className="text-ink-3">Started</span><span>{dateTime(job.startedAt)}</span>
      </div>
    </div>
  );
}

function FileThumb({ file }: { file: File }) {
  const url = useMemo(() => URL.createObjectURL(file), [file]);
  useEffect(() => () => URL.revokeObjectURL(url), [url]);
  return <img src={url} alt={file.name} className="size-16 rounded-lg border border-line object-cover" />;
}
