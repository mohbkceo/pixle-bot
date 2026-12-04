import { useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Download, FileText, Image as ImageIcon, MessageSquare, Mic, RefreshCw, Send, TerminalSquare } from 'lucide-react';
import { api, errorText } from '../lib/api';
import { bytes, dateTime, duration, money, num, shortId } from '../lib/format';
import type { GenerationDetail, Job, SessionInput } from '../lib/types';
import { Badge, Button, Card, ConfirmDialog, Dialog, ErrorState, Kv, Notice, Spinner, StatusBadge, cx, useToast } from '../components/ui';

const ACTIVE = ['FINALIZING', 'ANALYZING', 'QUEUED', 'GENERATING'];

export function GenerationDetailPage({ canEdit }: { canEdit: boolean }) {
  const { id = '' } = useParams();
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({
    queryKey: ['generation', id],
    queryFn: () => api.get<GenerationDetail>(`/generations/${id}`),
    refetchInterval: (query) => (query.state.data && (ACTIVE.includes(query.state.data.session.status) || query.state.data.jobs.some((j) => ['PENDING', 'PROCESSING', 'RETRYING'].includes(j.status))) ? 3000 : false),
  });
  const [rerun, setRerun] = useState(false);
  const [prompt, setPrompt] = useState<Job | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['generation', id] });
  const m = useMutation({
    mutationFn: (a: { path: string; msg: string }) => api.post(a.path).then(() => a.msg),
    onSuccess: (msg) => { toast('good', msg); setRerun(false); refresh(); },
    onError: (e) => toast('bad', errorText(e)),
  });

  if (q.isPending) return <Spinner />;
  if (q.isError) return <ErrorState error={q.error} retry={() => q.refetch()} />;
  const { session: s, user, inputs, jobs, usage, totals, batches } = q.data;
  const req = s.analysis?.requirements;
  const terminal = ['COMPLETED', 'PARTIALLY_COMPLETED', 'FAILED'].includes(s.status);
  const succeeded = jobs.filter((j) => j.status === 'SUCCEEDED').length;

  return (
    <>
      <Link to="/generations" className="mb-4 inline-flex items-center gap-1.5 text-[13px] text-ink-2 hover:text-ink"><ArrowLeft className="size-4" /> Generations</Link>
      <div className="mb-6 flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-[22px] font-bold">Session <span className="font-mono">{shortId(s.id)}</span></h1>
            <StatusBadge status={s.status} />
          </div>
          <p className="mt-1 text-ink-2">
            {user ? <Link className="hover:underline" to={`/settings/users?user=${user.id}`}>{user.username ? `@${user.username}` : user.displayName}</Link> : 'Unknown user'} · started {dateTime(s.startedAt)}
          </p>
        </div>
        {canEdit && terminal && s.analysis && (
          <Button icon={<RefreshCw className="size-4" />} onClick={() => setRerun(true)}>Re-run with current configuration</Button>
        )}
      </div>

      <div className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-5">
        {[
          ['Inputs', num(s.finalInputCount ?? s.inputCount)],
          ['Concepts', num(jobs.length)],
          ['Images', `${succeeded} / ${jobs.length}`],
          ['Duration', duration(s.durationMs)],
          ['Cost (est.)', money(totals.cost)],
        ].map(([k, v]) => (
          <div key={k} className="rounded-xl border border-line bg-surface px-4 py-3">
            <p className="text-[12.5px] text-ink-3">{k}</p>
            <p className="mt-0.5 text-lg font-bold tabular-nums">{v}</p>
          </div>
        ))}
      </div>

      {s.failureReason && <div className="mb-5"><Notice tone="bad" title="Failure reason">{s.failureReason}</Notice></div>}
      {s.clarification && s.status === 'WAITING_FOR_CLARIFICATION' && <div className="mb-5"><Notice tone="warn" title="Waiting for the user">{s.clarification.question}</Notice></div>}
      {(totals.unpricedCalls > 0 || totals.uncertainCalls > 0) && (
        <div className="mb-5">
          <Notice tone="warn">
            {totals.unpricedCalls > 0 && `${totals.unpricedCalls} AI call(s) have no configured pricing. `}
            {totals.uncertainCalls > 0 && `${totals.uncertainCalls} call(s) failed after the request may already have been billed by the provider.`}
          </Notice>
        </div>
      )}

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_400px]">
        <div className="min-w-0 space-y-5">
          {batches.some((batch) => batch.routing) && <Card title="Routing decisions">
            <div className="space-y-3">
              {batches.filter((batch) => batch.routing).map((batch) => <details key={batch.id} className="rounded-md border border-line p-3">
                <summary className="cursor-pointer capitalize">{batch.routing!.primaryService.replaceAll('_', ' ')} · {batch.jobCount} selected{batch.routing!.fallbackUsed ? ' · fallback' : ''}</summary>
                <p className="mt-2 text-xs text-ink-3">Classification confidence {Math.round(batch.routing!.classificationConfidence * 100)}%{batch.outputMode ? ` · ${batch.outputMode.replaceAll('_', ' ')}` : ''}</p>
                {batch.parentImageId && <a className="text-sm underline" href={`/api/v1/generations/images/${batch.parentImageId}/content`}>Original design</a>}
                <ul className="mt-2 max-h-60 space-y-1 overflow-auto text-xs">{batch.routing!.candidates.map((candidate) => <li key={candidate.conceptId}>{candidate.slug ?? candidate.conceptId} · {candidate.exclusion?.replaceAll('_', ' ') ?? candidate.score}{batch.routing!.selected.includes(candidate.conceptId) ? ' · selected' : ''}</li>)}</ul>
              </details>)}
            </div>
          </Card>}
          <Card title="Generation jobs" description={batches.length > 1 ? `${batches.length} batches (initial + re-runs). Status is derived from the latest batch.` : 'One generation job per selected concept.'} padded={false}>
            {jobs.length === 0 ? (
              <p className="p-4 text-ink-3">{ACTIVE.includes(s.status) || s.status === 'COLLECTING' ? 'Jobs are created after the analysis completes.' : 'No jobs were created.'}</p>
            ) : (
              <ul className="divide-y divide-line">
                {jobs.map((j) => (
                  <JobRow key={j.id} job={j} canEdit={canEdit} batchKind={batches.find((b) => b.id === j.batchId)?.kind} onPrompt={() => setPrompt(j)} onAction={(path, msg) => m.mutate({ path, msg })} busy={m.isPending} />
                ))}
              </ul>
            )}
          </Card>

          <Card title="Inputs" description={`${inputs.length} input(s) in the order they were sent${s.attachmentsPurgedAt ? ' · attachments deleted by retention policy' : ''}`} padded={false}>
            <ol className="divide-y divide-line">
              {inputs.map((i) => <InputRow key={i.id} input={i} purged={!!s.attachmentsPurgedAt} />)}
            </ol>
          </Card>
        </div>

        <div className="space-y-5">
          <Card title="Analysis" description={s.analysis ? `${s.analysis.analysisSource === 'ai' ? `AI · ${s.analysis.analysisModel}` : 'Fallback (raw user text)'} · ${dateTime(s.analysis.completedAt)}` : undefined}>
            {!req ? (
              <p className="text-ink-3">{s.status === 'COLLECTING' ? 'Analysis starts when the user sends /done.' : 'No analysis available.'}</p>
            ) : (
              <div className="space-y-4 text-[13px]">
                <div>
                  <p className="mb-1 font-medium">Request</p>
                  <p className="whitespace-pre-wrap text-ink-2">{req.description || '—'}</p>
                </div>
                <List title="Content requirements" items={req.contentRequirements} />
                <List title="Constraints" items={req.constraints} />
                <List title="Visual references" items={req.visualReferences.map((r) => `${r.useAsReference ? 'Used' : 'Not used'} · ${r.role}`)} />
                <div>
                  <p className="mb-1.5 font-medium">Dimensions</p>
                  <Kv
                    items={[
                      ['Aspect ratio', <span className="font-semibold">{req.dimensions.aspectRatio} · {req.dimensions.orientation}</span>],
                      ['Requested', req.dimensions.originalWidth ? `${req.dimensions.originalWidth} × ${req.dimensions.originalHeight} ${req.dimensions.originalUnit}` : '—'],
                      ['Physical', req.dimensions.physical ? `${req.dimensions.physical.widthMm} × ${req.dimensions.physical.heightMm} mm` : '—'],
                      ['Pixels', req.dimensions.pixels ? `${req.dimensions.pixels.width} × ${req.dimensions.pixels.height} px` : '—'],
                      ['Source', <>{req.dimensions.source.matchedText ? <code className="rounded bg-sunken px-1">{req.dimensions.source.matchedText}</code> : 'default'} <span className="text-ink-3">· {req.dimensions.source.rule}</span></>],
                    ]}
                  />
                </div>
                {req.warnings.length > 0 && (
                  <div className="space-y-1.5">
                    <p className="font-medium">Warnings</p>
                    {req.warnings.map((w, i) => <Notice key={i} tone="warn">{w}</Notice>)}
                  </div>
                )}
                <List title="Missing information" items={req.missingRequirements} />
              </div>
            )}
          </Card>

          <Card title="AI usage" padded={false}>
            {usage.length === 0 ? (
              <p className="p-4 text-ink-3">No AI calls yet.</p>
            ) : (
              <ul className="divide-y divide-line text-[13px]">
                {usage.map((u) => (
                  <li key={u.id} className="px-4 py-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium">{u.operation.replace(/_/g, ' ')}</span>
                      <span className="tabular-nums">{money(u.costActual ?? u.costEstimated)}</span>
                    </div>
                    <div className="mt-0.5 flex flex-wrap gap-x-2 text-[12px] text-ink-3">
                      <span>{u.model}{u.isMock ? ' (mock)' : ''}</span>
                      {u.inputTokens != null && <span>in {num(u.inputTokens)}</span>}
                      {u.imageInputTokens ? <span>img in {num(u.imageInputTokens)}</span> : null}
                      {u.outputTokens != null && <span>out {num(u.outputTokens)}</span>}
                      <span>{duration(u.durationMs)}</span>
                      <span>{u.costSource === 'estimated' ? 'estimated' : u.costSource === 'unpriced' ? 'no pricing' : 'provider'}</span>
                      {u.outcome === 'failure' && <Badge tone="bad">failed{u.errorKind ? ` · ${u.errorKind}` : ''}</Badge>}
                      {u.billingUncertain && <Badge tone="warn">possibly billed</Badge>}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>

      <ConfirmDialog open={rerun} onClose={() => setRerun(false)} loading={m.isPending} title="Re-run this session?" confirmLabel="Re-run" onConfirm={() => m.mutate({ path: `/generations/${id}/rerun`, msg: 'New batch queued' })}>
        A new batch is created from the stored analysis, using the concepts and models that are active now. Existing results are kept. New images are sent to the user and will incur AI costs.
      </ConfirmDialog>
      {prompt && (
        <Dialog open onClose={() => setPrompt(null)} title={`Final prompt · ${prompt.concept.conceptName} v${prompt.concept.versionNumber}`} wide>
          <pre className="max-h-[60vh] overflow-auto whitespace-pre-wrap rounded-lg bg-sunken p-3 font-mono text-[12.5px] leading-relaxed">{prompt.finalPrompt ?? 'The prompt is composed when the job starts.'}</pre>
        </Dialog>
      )}
    </>
  );
}

function List({ title, items }: { title: string; items: string[] }) {
  if (!items.length) return null;
  return (
    <div>
      <p className="mb-1 font-medium">{title}</p>
      <ul className="list-disc space-y-0.5 pl-5 text-ink-2">{items.map((x, i) => <li key={i}>{x}</li>)}</ul>
    </div>
  );
}

function JobRow({ job: j, canEdit, batchKind, onPrompt, onAction, busy }: { job: Job; canEdit: boolean; batchKind?: string; onPrompt: () => void; onAction: (path: string, msg: string) => void; busy: boolean }) {
  const img = j.image;
  return (
    <li className="flex flex-col gap-4 p-4 sm:flex-row">
      <div className="w-full shrink-0 sm:w-40">
        {img ? (
          <a href={`/api/v1/generations/images/${img.id}/content`} target="_blank" rel="noreferrer">
            <img src={`/api/v1/generations/images/${img.id}/thumb`} alt={`${j.concept.conceptName} result`} className="aspect-square w-full rounded-lg border border-line bg-sunken object-contain" loading="lazy" />
          </a>
        ) : (
          <div className="flex aspect-square w-full items-center justify-center rounded-lg border border-dashed border-line-strong bg-sunken text-[12px] text-ink-3">
            {j.status === 'FAILED' ? 'No image' : 'Pending'}
          </div>
        )}
      </div>
      <div className="min-w-0 flex-1 space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-semibold">{j.concept.conceptName}</span>
          <Badge tone="accent">v{j.concept.versionNumber}</Badge>
          <StatusBadge status={j.status} />
          {batchKind === 'rerun' && <Badge>re-run</Badge>}
          {j.manualRetries > 0 && <Badge>retried ×{j.manualRetries}</Badge>}
        </div>
        <div className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[12.5px]">
          <span className="text-ink-3">Model</span><span>{j.model.model}{j.model.providerType === 'mock' ? ' (mock)' : ''}</span>
          <span className="text-ink-3">Attempts</span><span>{j.attempts} of {j.maxAttempts}</span>
          <span className="text-ink-3">Duration</span><span>{duration(j.durationMs)}</span>
          <span className="text-ink-3">Cost</span><span>{money(j.cost)}{j.costSource === 'unpriced' ? ' (no pricing)' : j.cost != null ? ' (est.)' : ''}</span>
          <span className="text-ink-3">Quality</span><span>{j.concept.quality.qualityPreset} · fidelity {j.concept.quality.referenceFidelity} · upscaling {j.concept.quality.upscaling ? 'on' : 'off'}</span>
          {img && (
            <>
              <span className="text-ink-3">Output</span>
              <span>{img.width}×{img.height} px · {bytes(img.bytes)}{img.upscaled ? ` · upscaled ×${img.upscaled.factor}` : ''}{img.effectiveDpi ? ` · ${img.effectiveDpi} DPI at requested size` : ''}</span>
              <span className="text-ink-3">Size handling</span><span>{img.adjustment.note}</span>
              <span className="text-ink-3">Delivery</span>
              <span className="flex flex-wrap items-center gap-1.5"><StatusBadge status={img.delivery.status} />{img.delivery.attempts > 1 && <span className="text-ink-3">{img.delivery.attempts} attempts</span>}{img.delivery.error && <span className="text-bad-ink">{img.delivery.error}</span>}</span>
            </>
          )}
        </div>
        {j.error && (
          <Notice tone={j.status === 'FAILED' ? 'bad' : 'warn'} title={`${j.error.code}${j.error.retryable ? ' · transient' : ''}`}>
            {j.error.message}
            {j.error.billingUncertain && <span className="block">The provider may have billed this request.</span>}
          </Notice>
        )}
        <div className="flex flex-wrap gap-2 pt-1">
          <Button size="sm" variant="ghost" icon={<TerminalSquare className="size-3.5" />} onClick={onPrompt}>Prompt</Button>
          {img && <a href={`/api/v1/generations/images/${img.id}/content?download=1`}><Button size="sm" variant="ghost" icon={<Download className="size-3.5" />}>Download</Button></a>}
          {canEdit && j.status === 'FAILED' && <Button size="sm" icon={<RefreshCw className="size-3.5" />} disabled={busy} onClick={() => onAction(`/generations/jobs/${j.id}/retry`, `Retrying ${j.concept.conceptName}`)}>Retry this job</Button>}
          {canEdit && img && img.delivery.status === 'FAILED' && <Button size="sm" icon={<Send className="size-3.5" />} disabled={busy} onClick={() => onAction(`/generations/images/${img.id}/redeliver`, 'Delivery queued')}>Resend to Telegram</Button>}
        </div>
      </div>
    </li>
  );
}

const KIND_ICON: Record<string, ReactNode> = {
  text: <MessageSquare className="size-4" />,
  voice: <Mic className="size-4" />,
  audio: <Mic className="size-4" />,
  photo: <ImageIcon className="size-4" />,
  image_document: <ImageIcon className="size-4" />,
  document: <FileText className="size-4" />,
};

function InputRow({ input: i, purged }: { input: SessionInput; purged: boolean }) {
  const url = `/api/v1/generations/inputs/${i.id}/content`;
  const isImage = i.kind === 'photo' || i.kind === 'image_document';
  return (
    <li className="flex gap-3 px-4 py-3">
      <span className={cx('mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg bg-sunken text-ink-2')}>{KIND_ICON[i.kind]}</span>
      <div className="min-w-0 flex-1 text-[13px]">
        <div className="flex flex-wrap items-center gap-2 text-[12px] text-ink-3">
          <span>#{i.seq}</span>
          <span>{i.kind.replace('_', ' ')}</span>
          <span>{dateTime(i.telegramDate)}</span>
          {i.isClarification && <Badge tone="accent">clarification answer</Badge>}
          {i.file && <span>{bytes(i.file.bytes)}</span>}
        </div>
        {i.text && <p className="mt-1 whitespace-pre-wrap break-words">{i.text}</p>}
        {i.caption && <p className="mt-1 whitespace-pre-wrap text-ink-2">Caption: {i.caption}</p>}
        {(i.kind === 'voice' || i.kind === 'audio') && (
          <div className="mt-1.5 space-y-1.5">
            {!purged && <audio controls preload="none" src={url} className="h-8 w-full max-w-sm" />}
            <p className="rounded-lg bg-sunken px-3 py-2 text-ink-2">{i.transcript ? <>“{i.transcript.text}” <span className="text-[12px] text-ink-3">— {i.transcript.model}</span></> : <span className="text-ink-3">Not transcribed{i.file?.durationSec ? ` (${i.file.durationSec}s)` : ''}</span>}</p>
          </div>
        )}
        {isImage && !purged && (
          <a href={url} target="_blank" rel="noreferrer" className="mt-1.5 inline-block">
            <img src={url} alt={`Input ${i.seq}`} className="max-h-40 rounded-lg border border-line" loading="lazy" />
          </a>
        )}
        {i.kind === 'document' && (
          <p className="mt-1">
            {purged ? <span className="text-ink-3">{i.file?.originalName}</span> : <a className="text-accent hover:underline" href={url} target="_blank" rel="noreferrer">{i.file?.originalName ?? 'Open document'}</a>}
            {i.extractedText && <span className="mt-1 line-clamp-3 block rounded-lg bg-sunken px-3 py-2 text-ink-2">{i.extractedText}</span>}
          </p>
        )}
      </div>
    </li>
  );
}
