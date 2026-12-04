import { useState, useEffect } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { CheckCircle2, Pencil, Plus, XCircle } from 'lucide-react';
import { engineSettingsSchema, type EngineSettings, type ModelPricing } from '@nb/shared';
import { api, errorText } from '../lib/api';
import { dateTime, money, relative } from '../lib/format';
import type { EngineResponse, ImageCaps, ModelsResponse } from '../lib/types';
import { Badge, Button, Card, Dialog, ErrorState, Field, IconButton, Input, Kv, Notice, Spinner, Textarea, useToast } from '../components/ui';

export function ModelPricingSettings({ canEdit }: { canEdit: boolean }) {
  const q = useQuery({ queryKey: ['models'], queryFn: () => api.get<ModelsResponse>('/ai/models') });
  const [pricingFor, setPricingFor] = useState<string | null>(null);
  if (q.isPending) return <Spinner />;
  if (q.isError) return <ErrorState error={q.error} retry={() => q.refetch()} />;
  const data = q.data;
  const usedModels = [...new Set(Object.values(data.roles).flatMap((role) => role ? [role.model] : []))];
  return <>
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
    {pricingFor !== null && <PricingDialog model={pricingFor} pricing={data.pricing[pricingFor]} onClose={() => setPricingFor(null)} />}
  </>;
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

export function EngineTab({ canEdit }: { canEdit: boolean }) {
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
