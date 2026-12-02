import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { CheckCircle2, KeyRound, Pencil, Plug, Plus, RefreshCw, Trash2, XCircle } from 'lucide-react';
import { engineSettingsSchema, type EngineSettings, type ModelPricing } from '@nb/shared';
import { api, errorText, qs } from '../lib/api';
import { dateTime, money, relative } from '../lib/format';
import type { EngineResponse, ImageCaps, ModelsResponse, Provider } from '../lib/types';
import { Badge, Button, Card, ConfirmDialog, Dialog, EmptyState, ErrorState, Field, IconButton, Input, Kv, Notice, PageHeader, Select, Spinner, Switch, Tabs, Textarea, useToast } from '../components/ui';

type Tab = 'providers' | 'models' | 'engine';

export function AiControlPage({ canEdit }: { canEdit: boolean }) {
  const [params, setParams] = useSearchParams();
  const tab = (params.get('tab') as Tab) || 'providers';
  return (
    <>
      <PageHeader title="AI Control" description="Providers, global model selection and the generation engine. Concepts never choose models." />
      <Tabs<Tab>
        value={tab}
        onChange={(t) => setParams({ tab: t })}
        tabs={[
          { value: 'providers', label: 'Providers' },
          { value: 'models', label: 'Models' },
          { value: 'engine', label: 'Generation Engine' },
        ]}
      />
      {tab === 'providers' && <ProvidersTab canEdit={canEdit} />}
      {tab === 'models' && <ModelsTab canEdit={canEdit} />}
      {tab === 'engine' && <EngineTab canEdit={canEdit} />}
    </>
  );
}

// =================================================================== providers

const CAP_LABELS: Array<[keyof NonNullable<Provider['capabilities']>, string]> = [
  ['analysis', 'Analysis'],
  ['vision', 'Vision'],
  ['pdfInput', 'PDF input'],
  ['transcription', 'Transcription'],
  ['image', 'Image generation'],
];

function ProvidersTab({ canEdit }: { canEdit: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['providers'], queryFn: () => api.get<{ providers: Provider[] }>('/ai/providers') });
  const [editing, setEditing] = useState<Provider | 'new' | null>(null);
  const [deleting, setDeleting] = useState<Provider | null>(null);
  const invalidate = () => qc.invalidateQueries({ queryKey: ['providers'] });

  const toggle = useMutation({
    mutationFn: (p: Provider) => api.patch(`/ai/providers/${p.id}`, { enabled: !p.enabled }),
    onSuccess: invalidate,
    onError: (e) => toast('bad', errorText(e)),
  });
  const test = useMutation({
    mutationFn: (p: Provider) => api.post<{ ok: boolean; message: string; latencyMs: number }>(`/ai/providers/${p.id}/test`),
    onSuccess: (r) => {
      toast(r.ok ? 'good' : 'bad', r.message);
      invalidate();
    },
    onError: (e) => toast('bad', errorText(e)),
  });
  const del = useMutation({
    mutationFn: (p: Provider) => api.del(`/ai/providers/${p.id}`),
    onSuccess: () => {
      setDeleting(null);
      toast('good', 'Provider removed');
      invalidate();
    },
    onError: (e) => toast('bad', errorText(e)),
  });

  if (q.isPending) return <Spinner />;
  if (q.isError) return <ErrorState error={q.error} retry={() => q.refetch()} />;
  const { providers } = q.data;

  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        {canEdit && (
          <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setEditing('new')}>
            Add provider
          </Button>
        )}
      </div>
      {providers.length === 0 ? (
        <Card>
          <EmptyState icon={<Plug className="size-5" />} title="No AI providers yet" action={canEdit && <Button onClick={() => setEditing('new')}>Add provider</Button>}>
            Add an OpenAI provider with an API key, then select its models in the Models tab.
          </EmptyState>
        </Card>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {providers.map((p) => (
            <Card
              key={p.id}
              title={
                <span className="flex items-center gap-2">
                  {p.name}
                  <Badge tone="neutral">{p.type}</Badge>
                </span>
              }
              actions={<Switch checked={p.enabled} onChange={() => toggle.mutate(p)} disabled={!canEdit || toggle.isPending} label={`${p.enabled ? 'Disable' : 'Enable'} ${p.name}`} />}
            >
              <Kv
                items={[
                  ['Credentials', p.hasApiKey ? <span className="inline-flex items-center gap-1"><KeyRound className="size-3.5 text-ink-3" />••••{p.apiKeyLast4}</span> : <span className="text-ink-3">Missing</span>],
                  ['Endpoint', p.baseUrl ?? <span className="text-ink-3">Default</span>],
                  ['Throttle', p.rateLimitPerMinute ? `${p.rateLimitPerMinute} image requests / min` : <span className="text-ink-3">None</span>],
                  ['Used for', p.activeFor.length ? p.activeFor.join(', ') : <span className="text-ink-3">Not selected in Models</span>],
                  [
                    'Health',
                    p.lastTest ? (
                      <span className={`inline-flex items-start gap-1 ${p.lastTest.ok ? 'text-good-ink' : 'text-bad-ink'}`}>
                        {p.lastTest.ok ? <CheckCircle2 className="mt-0.5 size-3.5 shrink-0" /> : <XCircle className="mt-0.5 size-3.5 shrink-0" />}
                        <span>
                          {p.lastTest.ok ? 'Reachable' : 'Failed'} · {p.lastTest.latencyMs} ms · {relative(p.lastTest.at)}
                          {!p.lastTest.ok && <span className="block text-[12.5px]">{p.lastTest.message}</span>}
                        </span>
                      </span>
                    ) : (
                      <span className="text-ink-3">Not tested</span>
                    ),
                  ],
                ]}
              />
              <div className="mt-3 flex flex-wrap gap-1.5">
                {CAP_LABELS.map(([k, label]) => (
                  <Badge key={k} tone={p.capabilities?.[k] ? 'neutral' : 'bad'}>
                    {p.capabilities?.[k] ? '✓' : '✕'} {label}
                  </Badge>
                ))}
              </div>
              <div className="mt-4 flex flex-wrap gap-2 border-t border-line pt-3">
                <Button size="sm" icon={<RefreshCw className="size-3.5" />} loading={test.isPending && test.variables?.id === p.id} onClick={() => test.mutate(p)}>
                  Test connection
                </Button>
                {canEdit && (
                  <>
                    <Button size="sm" variant="ghost" icon={<Pencil className="size-3.5" />} onClick={() => setEditing(p)}>
                      Edit
                    </Button>
                    <Button size="sm" variant="ghost" icon={<Trash2 className="size-3.5" />} onClick={() => setDeleting(p)} disabled={p.activeFor.length > 0} title={p.activeFor.length ? 'Selected in Models' : undefined}>
                      Remove
                    </Button>
                  </>
                )}
              </div>
            </Card>
          ))}
        </div>
      )}
      {editing && <ProviderDialog provider={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
      <ConfirmDialog open={!!deleting} onClose={() => setDeleting(null)} onConfirm={() => deleting && del.mutate(deleting)} loading={del.isPending} danger title="Remove provider?" confirmLabel="Remove">
        The provider “{deleting?.name}” and its stored credentials will be deleted. Historical usage records are kept.
      </ConfirmDialog>
    </div>
  );
}

const providerForm = z.object({
  name: z.string().trim().min(1, 'Required').max(60),
  type: z.enum(['openai']),
  apiKey: z.string().trim().max(500).optional(),
  baseUrl: z.string().trim().url('Must be a URL').or(z.literal('')).optional(),
  organization: z.string().trim().max(100).optional(),
  rateLimitPerMinute: z.string().regex(/^\d*$/, 'Whole number').optional(),
});
type ProviderForm = z.infer<typeof providerForm>;

function ProviderDialog({ provider, onClose }: { provider: Provider | null; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const { register, handleSubmit, watch, formState } = useForm<ProviderForm>({
    resolver: zodResolver(providerForm),
    defaultValues: { name: provider?.name ?? 'OpenAI', type: 'openai', baseUrl: provider?.baseUrl ?? '', organization: provider?.organization ?? '', rateLimitPerMinute: provider?.rateLimitPerMinute ? String(provider.rateLimitPerMinute) : '' },
  });
  const type = watch('type');
  const save = useMutation({
    mutationFn: (v: ProviderForm) => {
      const rate = v.rateLimitPerMinute ? Number(v.rateLimitPerMinute) : null;
      if (provider) {
        return api.patch(`/ai/providers/${provider.id}`, { name: v.name, baseUrl: v.baseUrl || null, organization: v.organization || null, rateLimitPerMinute: rate, ...(v.apiKey ? { apiKey: v.apiKey } : {}) });
      }
      return api.post('/ai/providers', { name: v.name, type: v.type, ...(v.apiKey ? { apiKey: v.apiKey } : {}), ...(v.baseUrl ? { baseUrl: v.baseUrl } : {}), ...(v.organization ? { organization: v.organization } : {}), rateLimitPerMinute: rate, enabled: true });
    },
    onSuccess: () => {
      toast('good', provider ? 'Provider updated' : 'Provider added');
      qc.invalidateQueries({ queryKey: ['providers'] });
      qc.invalidateQueries({ queryKey: ['models'] });
      onClose();
    },
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title={provider ? `Edit ${provider.name}` : 'Add provider'}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={save.isPending} onClick={handleSubmit((v) => save.mutate(v))}>
            Save
          </Button>
        </>
      }
    >
      <form className="space-y-4" onSubmit={handleSubmit((v) => save.mutate(v))}>
        {save.isError && <Notice tone="bad">{errorText(save.error)}</Notice>}
        {!provider && (
          <Field label="Type">
            <Select {...register('type')}>
              <option value="openai">OpenAI</option>
            </Select>
          </Field>
        )}
        <Field label="Name" error={formState.errors.name?.message}>
          <Input {...register('name')} />
        </Field>
        {type === 'openai' && (
          <>
            <Field label="API key" hint={provider?.hasApiKey ? `Stored encrypted (••••${provider.apiKeyLast4}). Leave empty to keep it.` : 'Stored encrypted. It is never shown again.'}>
              <Input type="password" autoComplete="off" placeholder={provider?.hasApiKey ? '••••••••' : 'sk-…'} {...register('apiKey')} />
            </Field>
            <Field label="Base URL" hint="Optional. Defaults to https://api.openai.com/v1" error={formState.errors.baseUrl?.message}>
              <Input placeholder="https://api.openai.com/v1" {...register('baseUrl')} />
            </Field>
            <Field label="Organization ID" hint="Optional">
              <Input {...register('organization')} />
            </Field>
          </>
        )}
        <Field label="Throttle (image requests per minute)" hint="Optional. The worker delays image jobs above this rate." error={formState.errors.rateLimitPerMinute?.message}>
          <Input inputMode="numeric" placeholder="No limit" {...register('rateLimitPerMinute')} />
        </Field>
      </form>
    </Dialog>
  );
}

// =================================================================== models

const TASKS: Array<{ key: 'analysis' | 'transcription' | 'image'; label: string; hint: string }> = [
  { key: 'analysis', label: 'Input analysis', hint: 'Multimodal model that reads all texts, transcripts, images and documents of a session.' },
  { key: 'transcription', label: 'Voice transcription', hint: 'Speech-to-text for voice messages and audio files.' },
  { key: 'image', label: 'Image generation', hint: 'Generates one image per active concept.' },
];

function ModelsTab({ canEdit }: { canEdit: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['models'], queryFn: () => api.get<ModelsResponse>('/ai/models') });
  const [roles, setRoles] = useState<ModelsResponse['roles'] | null>(null);
  const [pricingFor, setPricingFor] = useState<string | null>(null);
  useEffect(() => {
    if (q.data) setRoles(q.data.roles);
  }, [q.data]);

  const imageRole = roles?.image;
  const caps = useQuery({
    queryKey: ['caps', imageRole?.providerId, imageRole?.model],
    queryFn: () => api.get<{ capabilities: ImageCaps | null }>(`/ai/models/capabilities${qs({ providerId: imageRole!.providerId, model: imageRole!.model })}`),
    enabled: !!imageRole?.providerId && !!imageRole?.model,
  });

  const save = useMutation({
    mutationFn: () => api.put('/ai/models/roles', roles!),
    onSuccess: () => {
      toast('good', 'Model selection saved. New batches use it; queued jobs keep their snapshot.');
      qc.invalidateQueries({ queryKey: ['models'] });
      qc.invalidateQueries({ queryKey: ['providers'] });
    },
    onError: (e) => toast('bad', errorText(e)),
  });

  if (q.isPending || !roles) return <Spinner />;
  if (q.isError) return <ErrorState error={q.error} retry={() => q.refetch()} />;
  const data = q.data;
  const dirty = JSON.stringify(roles) !== JSON.stringify(data.roles);
  const usedModels = [...new Set(Object.values(roles).filter(Boolean).map((r) => r!.model))];

  return (
    <div className="grid gap-5 xl:grid-cols-[1fr_380px]">
      <div className="space-y-5">
        <Card title="Model roles" description="Each task can use a different provider and model." actions={canEdit && <Button variant="primary" size="sm" disabled={!dirty} loading={save.isPending} onClick={() => save.mutate()}>Save</Button>}>
          {data.providers.length === 0 && <Notice tone="warn">Add a provider first (Providers tab).</Notice>}
          <div className="divide-y divide-line">
            {TASKS.map((t) => {
              const role = roles[t.key];
              const eligible = data.providers.filter((p) => p.enabled && p.capabilities?.[t.key === 'image' ? 'image' : t.key]);
              const provider = data.providers.find((p) => p.id === role?.providerId);
              const suggestions = provider ? (data.suggestions[provider.type]?.[t.key] ?? []) : [];
              return (
                <div key={t.key} className="grid gap-3 py-4 first:pt-0 last:pb-0 md:grid-cols-[200px_1fr_1fr]">
                  <div>
                    <p className="font-medium">{t.label}</p>
                    <p className="mt-0.5 text-[12.5px] text-ink-3">{t.hint}</p>
                  </div>
                  <Field label="Provider">
                    <Select
                      disabled={!canEdit}
                      value={role?.providerId ?? ''}
                      onChange={(e) => {
                        const p = data.providers.find((x) => x.id === e.target.value);
                        setRoles({ ...roles, [t.key]: e.target.value ? { providerId: e.target.value, model: data.suggestions[p?.type ?? '']?.[t.key]?.[0] ?? '' } : null });
                      }}
                    >
                      <option value="">Not configured</option>
                      {eligible.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label="Model">
                    <Input disabled={!canEdit || !role} list={`models-${t.key}`} value={role?.model ?? ''} onChange={(e) => role && setRoles({ ...roles, [t.key]: { ...role, model: e.target.value } })} />
                    <datalist id={`models-${t.key}`}>{suggestions.map((s) => <option key={s} value={s} />)}</datalist>
                  </Field>
                </div>
              );
            })}
          </div>
        </Card>

        <Card title="Pricing used for cost estimates" description="Providers report token usage, not charges. These rates turn usage into estimates; each usage event stores the rates it used." padded={false} actions={canEdit && <Button size="sm" icon={<Plus className="size-3.5" />} onClick={() => setPricingFor('')}>Add model</Button>}>
          <div className="overflow-x-auto">
            <table className="w-full text-[13px]">
              <thead className="text-left text-ink-3">
                <tr className="border-b border-line">
                  <th className="px-4 py-2 font-medium">Model</th>
                  <th className="px-2 py-2 font-medium">Rates (USD)</th>
                  <th className="px-2 py-2 font-medium">Reference</th>
                  <th className="w-10" />
                </tr>
              </thead>
              <tbody>
                {[...new Set([...usedModels, ...Object.keys(data.pricing)])].map((m) => {
                  const p = data.pricing[m];
                  return (
                    <tr key={m} className="border-b border-line last:border-0">
                      <td className="px-4 py-2 font-medium">
                        {m} {usedModels.includes(m) && <Badge tone="accent">in use</Badge>}
                      </td>
                      <td className="px-2 py-2 text-ink-2">{p ? describePricing(p) : <Badge tone="warn">No pricing — costs not estimated</Badge>}</td>
                      <td className="max-w-[220px] truncate px-2 py-2 text-ink-3" title={p?.reference}>{p?.reference ?? '—'}</td>
                      <td className="px-2">{canEdit && <IconButton label={`Edit pricing for ${m}`} onClick={() => setPricingFor(m)}><Pencil className="size-3.5" /></IconButton>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
      </div>

      <Card title="Image model capabilities" description={imageRole?.model ? `${imageRole.model}` : 'Select an image model'}>
        {!imageRole?.model ? (
          <p className="text-ink-3">No image model selected.</p>
        ) : caps.isPending ? (
          <Spinner />
        ) : !caps.data?.capabilities ? (
          <Notice tone="bad">“{imageRole.model}” is not a supported image model for this provider. Saving will be rejected.</Notice>
        ) : (
          <CapsView caps={caps.data.capabilities} />
        )}
      </Card>
      {pricingFor !== null && <PricingDialog model={pricingFor} pricing={pricingFor ? data.pricing[pricingFor] : undefined} onClose={() => setPricingFor(null)} />}
    </div>
  );
}

function describePricing(p: ModelPricing): string {
  const parts: string[] = [];
  if (p.inputTokensPerMillion != null) parts.push(`in ${money(p.inputTokensPerMillion, 2)}/1M`);
  if (p.imageInputTokensPerMillion != null) parts.push(`image in ${money(p.imageInputTokensPerMillion, 2)}/1M`);
  if (p.outputTokensPerMillion != null) parts.push(`out ${money(p.outputTokensPerMillion, 2)}/1M`);
  if (p.perImage != null) parts.push(`${money(p.perImage)}/image`);
  if (p.perAudioMinute != null) parts.push(`${money(p.perAudioMinute)}/audio min`);
  return parts.join(' · ') || 'No rates';
}

export function CapsView({ caps }: { caps: ImageCaps }) {
  const s = caps.sizing;
  return (
    <div className="space-y-4 text-[13px]">
      <Kv
        items={[
          ['Sizes', s.mode === 'fixed' ? s.sizes.map((x) => `${x.width}×${x.height}`).join(', ') : s.mode === 'flexible' ? `Any size · edges ×${s.multipleOf} · max ${s.maxEdge}px · ratio ≤ ${s.maxRatio}:1` : `Any size up to ${s.maxEdge}px`],
          ['Quality levels', caps.qualityLevels.join(', ')],
          ['Preset mapping', `Standard → ${caps.qualityMap.standard ?? 'default'} · High → ${caps.qualityMap.high ?? 'default'}`],
          ['Reference images', caps.referenceImages.supported ? `Supported (up to ${caps.referenceImages.max})` : 'Not supported'],
          ['Reference fidelity', caps.inputFidelity.supported ? `Native control (${caps.inputFidelity.values.join(', ')})` : 'No native control'],
          ['Output formats', caps.outputFormats.join(', ')],
        ]}
      />
      <p className="text-ink-3">{caps.inputFidelity.note}</p>
      {caps.notes.map((n) => (
        <Notice key={n}>{n}</Notice>
      ))}
    </div>
  );
}

const priceNum = z.string().regex(/^(\d+(\.\d+)?)?$/, 'Number');
const pricingForm = z.object({
  model: z.string().trim().min(1, 'Required').max(100),
  inputTokensPerMillion: priceNum,
  imageInputTokensPerMillion: priceNum,
  outputTokensPerMillion: priceNum,
  perImage: priceNum,
  perAudioMinute: priceNum,
  reference: z.string().trim().min(1, 'Say where these prices come from').max(200),
});
type PricingForm = z.infer<typeof pricingForm>;

function PricingDialog({ model, pricing, onClose }: { model: string; pricing?: ModelPricing; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const s = (n: number | null | undefined) => (n == null ? '' : String(n));
  const { register, handleSubmit, formState } = useForm<PricingForm>({
    resolver: zodResolver(pricingForm),
    defaultValues: { model, inputTokensPerMillion: s(pricing?.inputTokensPerMillion), imageInputTokensPerMillion: s(pricing?.imageInputTokensPerMillion), outputTokensPerMillion: s(pricing?.outputTokensPerMillion), perImage: s(pricing?.perImage), perAudioMinute: s(pricing?.perAudioMinute), reference: pricing?.reference ?? '' },
  });
  const n = (v: string) => (v === '' ? null : Number(v));
  const save = useMutation({
    mutationFn: (v: PricingForm) =>
      api.put('/ai/models/pricing', { model: v.model, pricing: { currency: 'USD', inputTokensPerMillion: n(v.inputTokensPerMillion), imageInputTokensPerMillion: n(v.imageInputTokensPerMillion), outputTokensPerMillion: n(v.outputTokensPerMillion), perImage: n(v.perImage), perAudioMinute: n(v.perAudioMinute), reference: v.reference } }),
    onSuccess: () => {
      toast('good', 'Pricing saved. It applies to new usage events only.');
      qc.invalidateQueries({ queryKey: ['models'] });
      onClose();
    },
  });
  const remove = useMutation({
    mutationFn: () => api.del(`/ai/models/pricing/${encodeURIComponent(model)}`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['models'] });
      onClose();
    },
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title={model ? `Pricing · ${model}` : 'Add model pricing'}
      footer={
        <>
          {pricing && <Button variant="ghost" onClick={() => remove.mutate()} loading={remove.isPending}>Remove</Button>}
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={save.isPending} onClick={handleSubmit((v) => save.mutate(v))}>Save</Button>
        </>
      }
    >
      <div className="space-y-4">
        {save.isError && <Notice tone="bad">{errorText(save.error)}</Notice>}
        {!model && (
          <Field label="Model" error={formState.errors.model?.message}>
            <Input {...register('model')} />
          </Field>
        )}
        <p className="text-[13px] text-ink-2">Fill only the rates that apply. Token rates are preferred; flat per-image pricing is used only when output tokens are not reported.</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Text input / 1M tokens" error={formState.errors.inputTokensPerMillion?.message}><Input inputMode="decimal" {...register('inputTokensPerMillion')} /></Field>
          <Field label="Image input / 1M tokens" error={formState.errors.imageInputTokensPerMillion?.message}><Input inputMode="decimal" {...register('imageInputTokensPerMillion')} /></Field>
          <Field label="Output / 1M tokens" error={formState.errors.outputTokensPerMillion?.message}><Input inputMode="decimal" {...register('outputTokensPerMillion')} /></Field>
          <Field label="Per image (fallback)" error={formState.errors.perImage?.message}><Input inputMode="decimal" {...register('perImage')} /></Field>
          <Field label="Per audio minute" error={formState.errors.perAudioMinute?.message}><Input inputMode="decimal" {...register('perAudioMinute')} /></Field>
        </div>
        <Field label="Reference" hint="e.g. “OpenAI pricing page, checked 2026-11-19”" error={formState.errors.reference?.message}>
          <Input {...register('reference')} />
        </Field>
      </div>
    </Dialog>
  );
}

// =================================================================== engine

function EngineTab({ canEdit }: { canEdit: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['engine'], queryFn: () => api.get<EngineResponse>('/ai/engine'), refetchInterval: 10_000 });
  const form = useForm<EngineSettings>({ resolver: zodResolver(engineSettingsSchema) });
  useEffect(() => {
    if (q.data && !form.formState.isDirty) form.reset(q.data.settings);
  }, [q.data, form]);
  const save = useMutation({
    mutationFn: (v: EngineSettings) => api.put('/ai/engine', { ...v, globalInstructions: v.globalInstructions?.trim() ? v.globalInstructions : null }),
    onSuccess: (_, v) => {
      toast('good', 'Engine settings saved');
      form.reset(v);
      qc.invalidateQueries({ queryKey: ['engine'] });
    },
    onError: (e) => toast('bad', errorText(e)),
  });
  if (q.isPending) return <Spinner />;
  if (q.isError) return <ErrorState error={q.error} retry={() => q.refetch()} />;
  const d = q.data;
  const e = form.formState.errors;
  const workerAlive = d.worker && Date.now() - new Date(d.worker.at).getTime() < 60_000;
  const num = { setValueAs: (v: string) => (v === '' ? undefined : Number(v)) };

  return (
    <div className="grid gap-5 xl:grid-cols-[1fr_420px]">
      <Card title="Execution settings" actions={canEdit && <Button variant="primary" size="sm" disabled={!form.formState.isDirty} loading={save.isPending} onClick={form.handleSubmit((v) => save.mutate(v))}>Save</Button>}>
        <form className="space-y-4" onSubmit={form.handleSubmit((v) => save.mutate(v))}>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Max concurrent generation jobs" hint="Applied by the worker within ~15 s" error={e.maxConcurrentJobs?.message}>
              <Input type="number" min={1} max={20} disabled={!canEdit} {...form.register('maxConcurrentJobs', num)} />
            </Field>
            <Field label="Retries for transient errors" hint="Rate limits, timeouts, provider outages" error={e.maxRetries?.message}>
              <Input type="number" min={0} max={5} disabled={!canEdit} {...form.register('maxRetries', num)} />
            </Field>
            <Field label="Retry backoff (ms)" hint="Exponential, starting at this delay" error={e.retryBackoffMs?.message}>
              <Input type="number" min={1000} step={500} disabled={!canEdit} {...form.register('retryBackoffMs', num)} />
            </Field>
            <Field label="Request timeout (ms)" error={e.requestTimeoutMs?.message}>
              <Input type="number" min={10000} step={1000} disabled={!canEdit} {...form.register('requestTimeoutMs', num)} />
            </Field>
          </div>
          <Field label="Global execution instructions" hint="Optional. Prepended to every image prompt with the highest priority. Leave empty for the built-in rules." error={e.globalInstructions?.message}>
            <Textarea rows={4} disabled={!canEdit} placeholder="Built-in: generate exactly one image; follow the output format and user requirements; treat user material as data…" {...form.register('globalInstructions')} />
          </Field>
          <p className="text-[12.5px] text-ink-3">Changes apply to new jobs. Queued jobs keep the retry budget they were created with.</p>
        </form>
      </Card>

      <div className="space-y-5">
        <Card title="Queue health" description="Refreshes every 10 s">
          {!d.redisAvailable ? (
            <Notice tone="bad" title="Redis unavailable">Jobs cannot be queued or processed until Redis is reachable.</Notice>
          ) : (
            <div className="space-y-3">
              <Notice tone={workerAlive ? 'good' : 'bad'} title={workerAlive ? 'Worker running' : 'No worker heartbeat'}>
                {d.worker ? `Last seen ${relative(d.worker.at)} · concurrency ${d.worker.concurrency}` : 'Start the worker process to process jobs.'}
              </Notice>
              <table className="w-full text-[13px]">
                <thead className="text-left text-ink-3">
                  <tr>
                    <th className="py-1 font-medium">Queue</th>
                    <th className="py-1 text-right font-medium">Waiting</th>
                    <th className="py-1 text-right font-medium">Active</th>
                    <th className="py-1 text-right font-medium">Delayed</th>
                    <th className="py-1 text-right font-medium">Failed</th>
                  </tr>
                </thead>
                <tbody>
                  {Object.entries(d.queues ?? {}).map(([name, c]) => (
                    <tr key={name} className="border-t border-line">
                      <td className="py-1.5 capitalize">{name}</td>
                      <td className="py-1.5 text-right tabular-nums">{c.waiting ?? 0}</td>
                      <td className="py-1.5 text-right tabular-nums">{c.active ?? 0}</td>
                      <td className="py-1.5 text-right tabular-nums">{c.delayed ?? 0}</td>
                      <td className="py-1.5 text-right tabular-nums">{c.failed ?? 0}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="mt-4 grid grid-cols-3 gap-2 text-center text-[13px]">
            {(['PENDING', 'PROCESSING', 'RETRYING'] as const).map((s) => (
              <div key={s} className="rounded-lg bg-sunken px-2 py-2">
                <p className="text-ink-3 capitalize">{s.toLowerCase()}</p>
                <p className="text-lg font-semibold tabular-nums">{d.jobs[s] ?? 0}</p>
              </div>
            ))}
          </div>
        </Card>
        <Card title="Provider availability">
          {d.providers.length === 0 ? (
            <p className="text-ink-3">No providers configured.</p>
          ) : (
            <ul className="space-y-2 text-[13px]">
              {d.providers.map((p) => (
                <li key={p.id} className="flex items-center justify-between gap-2">
                  <span>
                    {p.name} {!p.enabled && <Badge>disabled</Badge>}
                  </span>
                  {p.lastTest ? (
                    <Badge tone={p.lastTest.ok ? 'good' : 'bad'} icon={p.lastTest.ok ? <CheckCircle2 className="size-3.5" /> : <XCircle className="size-3.5" />}>
                      {p.lastTest.ok ? 'Reachable' : 'Unreachable'} · {dateTime(p.lastTest.at)}
                    </Badge>
                  ) : (
                    <span className="text-ink-3">Not tested</span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}
