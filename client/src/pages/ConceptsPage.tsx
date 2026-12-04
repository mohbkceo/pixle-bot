import { useMemo, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { SERVICE_IDS, SERVICES } from '@nb/shared';
import { conceptMediaUrl } from './ConceptCommercialPanels';
import { Archive, ArchiveRestore, Copy, FlaskConical, MoreHorizontal, Plus, Search, Sparkles, Trash2 } from 'lucide-react';
import { api, errorText } from '../lib/api';
import { num, relative } from '../lib/format';
import type { ConceptDetail, ConceptListItem } from '../lib/types';
import { Badge, Button, ConfirmDialog, Dialog, EmptyState, ErrorState, Field, Input, Notice, PageHeader, Select, Segmented, Spinner, Switch, Textarea, cx, useToast } from '../components/ui';

type Filter = 'active' | 'enabled' | 'disabled' | 'archived';

export const QUALITY_LABEL = {
  preset: { standard: 'Standard', high: 'High' },
  fidelity: { low: 'Low', medium: 'Medium', high: 'High' },
};

export function ConceptsPage({ canEdit }: { canEdit: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [filter, setFilter] = useState<Filter>('active');
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  const [selection, setSelection] = useState('');
  const [compact, setCompact] = useState(false);
  const [creating, setCreating] = useState(false);
  const [confirm, setConfirm] = useState<{ kind: 'archive' | 'delete'; c: ConceptListItem } | null>(null);
  const q = useQuery({ queryKey: ['concepts', 'all'], queryFn: () => api.get<ConceptListItem[]>('/concepts?includeArchived=1') });
  const invalidate = () => qc.invalidateQueries({ queryKey: ['concepts'] });

  const toggle = useMutation({
    mutationFn: (c: ConceptListItem) => api.post(`/concepts/${c.id}/${c.enabled ? 'disable' : 'enable'}`),
    onMutate: async (c) => {
      // Optimistic toggle with rollback.
      await qc.cancelQueries({ queryKey: ['concepts', 'all'] });
      const prev = qc.getQueryData<ConceptListItem[]>(['concepts', 'all']);
      qc.setQueryData<ConceptListItem[]>(['concepts', 'all'], (xs) => xs?.map((x) => (x.id === c.id ? { ...x, enabled: !x.enabled } : x)));
      return { prev };
    },
    onError: (e, _c, ctx) => {
      if (ctx?.prev) qc.setQueryData(['concepts', 'all'], ctx.prev);
      toast('bad', errorText(e));
    },
    onSettled: invalidate,
  });
  const action = useMutation({
    mutationFn: ({ c, kind }: { c: ConceptListItem; kind: 'duplicate' | 'archive' | 'restore' | 'delete' }) => (kind === 'delete' ? api.del(`/concepts/${c.id}`) : api.post(`/concepts/${c.id}/${kind}`)),
    onSuccess: (_d, v) => {
      toast('good', { duplicate: 'Concept duplicated (disabled, with a draft)', archive: 'Concept archived', restore: 'Concept restored', delete: 'Concept deleted' }[v.kind]);
      setConfirm(null);
      invalidate();
    },
    onError: (e) => toast('bad', errorText(e)),
  });

  const items = useMemo(() => {
    const s = search.trim().toLowerCase();
    return (q.data ?? [])
      .filter((c) => (filter === 'archived' ? c.archived : !c.archived && (filter === 'active' || c.enabled === (filter === 'enabled'))))
      .filter((c) => !category || (c.metadata?.category ?? 'unclassified') === category)
      .filter((c) => !selection || !!c.metadata?.automatic === (selection === 'auto'))
      .filter((c) => !s || c.name.toLowerCase().includes(s) || c.description.toLowerCase().includes(s) || c.metadata?.style.toLowerCase().includes(s));
  }, [q.data, filter, search, category, selection]);
  const counts = useMemo(() => {
    const all = q.data ?? [];
    return { active: all.filter((c) => !c.archived).length, enabled: all.filter((c) => c.enabled && !c.archived).length, archived: all.filter((c) => c.archived).length };
  }, [q.data]);

  return (
    <>
      <PageHeader
        title="My Concepts"
        description="Manage the creative directions available for commercial design requests."
        actions={canEdit && <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setCreating(true)}>New concept</Button>}
      />

      <div className="mb-5 flex flex-wrap items-center gap-3">
        <Segmented<Filter>
          label="Filter concepts"
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'active', label: `All · ${counts.active}` },
            { value: 'enabled', label: `Enabled · ${counts.enabled}` },
            { value: 'disabled', label: 'Disabled' },
            { value: 'archived', label: `Archived · ${counts.archived}` },
          ]}
        />
        <div className="relative w-full max-w-xs">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-3" />
          <Input aria-label="Search concepts" placeholder="Search" value={search} onChange={(e) => setSearch(e.target.value)} className="h-9 pl-9" />
        </div>
        <Select className="w-auto" aria-label="Category" value={category} onChange={(event) => setCategory(event.target.value)}>
          <option value="">All categories</option>
          {SERVICE_IDS.map((id) => <option key={id} value={id}>{SERVICES[id].label.en}</option>)}
          <option value="unclassified">Unclassified</option>
        </Select>
        <Select className="w-auto" aria-label="Selection eligibility" value={selection} onChange={(event) => setSelection(event.target.value)}>
          <option value="">All selection modes</option><option value="auto">Automatic</option><option value="manual">Manual</option>
        </Select>
        <Button size="sm" onClick={() => setCompact(!compact)}>{compact ? 'Card view' : 'List view'}</Button>
      </div>

      {q.isPending ? (
        <Spinner />
      ) : q.isError ? (
        <ErrorState error={q.error} retry={() => q.refetch()} />
      ) : items.length === 0 ? (
        <div className="rounded-xl border border-dashed border-line-strong bg-surface">
          <EmptyState icon={<Sparkles className="size-5" />} title={filter === 'archived' ? 'No archived concepts' : search || category || selection ? 'No matching concepts' : 'No concepts yet'} action={canEdit && filter !== 'archived' && !search && <Button variant="primary" onClick={() => setCreating(true)}>Create your first concept</Button>}>
            {filter !== 'archived' && !search && 'A concept is a versioned prompt that describes one image treatment, e.g. “Minimal product poster”.'}
          </EmptyState>
        </div>
      ) : (
        <div className={cx('grid gap-4', !compact && 'md:grid-cols-2 xl:grid-cols-3')}>
          {items.map((c) => (
            <ConceptCard
              key={c.id}
              c={c}
              compact={compact}
              canEdit={canEdit}
              onToggle={() => toggle.mutate(c)}
              onAction={(kind) => (kind === 'archive' || kind === 'delete' ? setConfirm({ kind, c }) : action.mutate({ c, kind }))}
            />
          ))}
        </div>
      )}

      {creating && <CreateConceptDialog onClose={() => setCreating(false)} />}
      <ConfirmDialog
        open={!!confirm}
        onClose={() => setConfirm(null)}
        onConfirm={() => confirm && action.mutate({ c: confirm.c, kind: confirm.kind })}
        loading={action.isPending}
        danger={confirm?.kind === 'delete'}
        title={confirm?.kind === 'delete' ? 'Delete concept?' : 'Archive concept?'}
        confirmLabel={confirm?.kind === 'delete' ? 'Delete permanently' : 'Archive'}
      >
        {confirm?.kind === 'delete'
          ? `“${confirm.c.name}” and all its versions will be permanently deleted. This is only possible because it has no generation history.`
          : `“${confirm?.c.name}” will be disabled and hidden from the main list. Its ${confirm?.c.generationCount ?? 0} past generations stay linked to it, and you can restore it later.`}
      </ConfirmDialog>
    </>
  );
}

function ConceptCard({ c, compact, canEdit, onToggle, onAction }: { c: ConceptListItem; compact: boolean; canEdit: boolean; onToggle: () => void; onAction: (k: 'duplicate' | 'archive' | 'restore' | 'delete') => void }) {
  const [menu, setMenu] = useState(false);
  const navigate = useNavigate();
  const canEnable = !!c.publishedVersion && !c.archived;
  return (
    <article className={cx('group flex flex-col rounded-xl border bg-surface transition-colors hover:border-line-strong', 'border-line')}>
      {c.preview && !compact && <Link to={`/concepts/${c.id}`}><img src={conceptMediaUrl(c.id, c.preview.id)} alt="" loading="lazy" className="aspect-[16/8] w-full rounded-t-xl object-cover" /></Link>}
      <div className="flex items-start justify-between gap-3 p-4 pb-3">
        <Link to={`/concepts/${c.id}`} className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className={cx('size-2 shrink-0 rounded-full', c.archived ? 'bg-ink-3' : c.enabled ? 'bg-good' : 'bg-line-strong')} aria-hidden />
            <h3 className="truncate font-semibold group-hover:underline">{c.name}</h3>
          </div>
          <p className="mt-1 text-xs text-ink-3">{c.metadata?.category ? SERVICES[c.metadata.category].label.en : 'Unclassified'}{c.metadata?.style ? ` · ${c.metadata.style}` : ''}</p>
          <p className="mt-1 line-clamp-2 text-[13px] text-ink-2">{c.description || <span className="text-ink-3">No description</span>}</p>
        </Link>
        {!c.archived && (
          <Switch
            checked={c.enabled}
            onChange={onToggle}
            disabled={!canEdit || (!c.enabled && !canEnable)}
            label={`${c.enabled ? 'Disable' : 'Enable'} ${c.name}`}
            title={!canEnable && !c.enabled ? 'Publish a prompt version before enabling' : c.enabled ? 'Enabled for routing' : 'Disabled — creates no jobs'}
          />
        )}
      </div>

      <div className="flex flex-wrap items-center gap-1.5 px-4 pt-3">
        {c.archived ? <Badge>Archived</Badge> : c.enabled ? <Badge tone="good">Enabled</Badge> : <Badge>Disabled</Badge>}
        {c.publishedVersion ? <Badge tone="accent">v{c.publishedVersion.number} published</Badge> : <Badge tone="warn">No published version</Badge>}
        {c.draftCount > 0 && <Badge>{c.draftCount} draft{c.draftCount > 1 ? 's' : ''}</Badge>}
      </div>
      <div className="flex flex-wrap gap-x-3 gap-y-1 px-4 pt-2 text-[12px] text-ink-3">
        <span>Quality: {QUALITY_LABEL.preset[c.quality.qualityPreset]}</span>
        <span>Reference fidelity: {QUALITY_LABEL.fidelity[c.quality.referenceFidelity]}</span>
        <span>Upscaling: {c.quality.upscaling ? 'On' : 'Off'}</span>
      </div>

      <div className="mt-auto flex items-center justify-between border-t border-line px-4 py-2.5 mt-4 text-[12.5px] text-ink-3">
        <span>
          {num(c.generationCount)} generations · edited {relative(c.updatedAt)}
        </span>
        <div className="relative flex items-center gap-1">
          <Button size="sm" variant="ghost" onClick={() => navigate(`/concepts/${c.id}`)}>
            Open editor
          </Button>
          {canEdit && (
            <>
              <button className="rounded-md p-1.5 text-ink-2 hover:bg-sunken" aria-label={`More actions for ${c.name}`} aria-expanded={menu} onClick={() => setMenu((v) => !v)}>
                <MoreHorizontal className="size-4" />
              </button>
              {menu && (
                <>
                  <div className="fixed inset-0 z-10" onClick={() => setMenu(false)} />
                  <div className="animate-in absolute bottom-9 right-0 z-20 w-48 rounded-lg border border-line bg-surface p-1 text-[13px] text-ink shadow-[0_8px_24px_rgba(0,0,0,0.08)]" role="menu">
                    <MenuItem icon={<FlaskConical className="size-4" />} onClick={() => navigate(`/concepts/${c.id}?panel=test`)}>Test concept</MenuItem>
                    <MenuItem icon={<Copy className="size-4" />} onClick={() => { setMenu(false); onAction('duplicate'); }}>Duplicate</MenuItem>
                    {c.archived ? (
                      <MenuItem icon={<ArchiveRestore className="size-4" />} onClick={() => { setMenu(false); onAction('restore'); }}>Restore</MenuItem>
                    ) : (
                      <MenuItem icon={<Archive className="size-4" />} onClick={() => { setMenu(false); onAction('archive'); }}>Archive</MenuItem>
                    )}
                    <MenuItem icon={<Trash2 className="size-4" />} disabled={c.generationCount > 0} title={c.generationCount > 0 ? 'Has generation history — archive instead' : undefined} onClick={() => { setMenu(false); onAction('delete'); }}>Delete</MenuItem>
                  </div>
                </>
              )}
            </>
          )}
        </div>
      </div>
    </article>
  );
}

function MenuItem({ icon, children, onClick, disabled, title }: { icon: ReactNode; children: ReactNode; onClick: () => void; disabled?: boolean; title?: string }) {
  return (
    <button role="menuitem" disabled={disabled} title={title} onClick={onClick} className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left hover:bg-sunken disabled:cursor-not-allowed disabled:text-ink-3 disabled:hover:bg-transparent">
      {icon}
      {children}
    </button>
  );
}

const createForm = z.object({
  name: z.string().trim().min(1, 'Name is required').max(80),
  description: z.string().trim().max(300),
  prompt: z.string().trim().max(20000),
});

function CreateConceptDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { register, handleSubmit, formState } = useForm<z.infer<typeof createForm>>({ resolver: zodResolver(createForm), defaultValues: { name: '', description: '', prompt: '' } });
  const create = useMutation({
    mutationFn: (v: z.infer<typeof createForm>) => api.post<ConceptDetail>('/concepts', { name: v.name, description: v.description, ...(v.prompt ? { prompt: v.prompt } : {}) }),
    onSuccess: (d) => {
      qc.invalidateQueries({ queryKey: ['concepts'] });
      navigate(`/concepts/${d.concept.id}`);
    },
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title="New concept"
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={create.isPending} onClick={handleSubmit((v) => create.mutate(v))}>Create</Button>
        </>
      }
    >
      <form className="space-y-4" onSubmit={handleSubmit((v) => create.mutate(v))}>
        {create.isError && <Notice tone="bad">{errorText(create.error)}</Notice>}
        <Field label="Name" error={formState.errors.name?.message}>
          <Input placeholder="e.g. Minimal product poster" {...register('name')} />
        </Field>
        <Field label="Short description" error={formState.errors.description?.message}>
          <Input {...register('description')} />
        </Field>
        <Field label="Initial prompt" hint="Optional. Saved as draft v1 — publish it in the editor before enabling the concept.">
          <Textarea rows={6} placeholder="Describe the creative treatment, composition and constraints of this image…" {...register('prompt')} />
        </Field>
      </form>
    </Dialog>
  );
}
