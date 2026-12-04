import { useState, type ReactNode } from 'react';
import { Link, Navigate, useParams, useSearchParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { DEFAULT_ONBOARDING, type BotConfig, type GenerationSettings, type Limits } from '@nb/shared';
import { Button, Card, ErrorState, Field, Input, Kv, PageHeader, Select, Spinner, Switch, Textarea, useToast } from '../components/ui';
import { api, errorText } from '../lib/api';
import type { BotStatus } from '../lib/types';
import { SettingsUsers } from './SettingsUsers';
import { SettingsIntegrations } from './SettingsIntegrations';
import { EngineTab } from './AiControlPage';
import { RoutingControl } from './RoutingControl';

const tabs = [
  ['general', 'General'],
  ['users', 'Users'],
  ['integrations', 'API Keys & Models'],
  ['generation', 'Generation'],
] as const;

export function LegacySettings({ mode }: { mode: 'bot' | 'ai' }) {
  const [params] = useSearchParams();
  const previous = params.get('tab');
  const tab = mode === 'bot' ? previous === 'users' ? 'users' : previous === 'limits' ? 'generation' : 'general'
    : previous === 'engine' || previous === 'routing' ? 'generation' : 'integrations';
  const user = mode === 'bot' && tab === 'users' ? params.get('user') : null;
  return <Navigate to={'/settings/' + tab + (user ? '?user=' + encodeURIComponent(user) : '')} replace />;
}

export function SettingsPage({ canEdit }: { canEdit: boolean }) {
  const { tab } = useParams();
  if (!tabs.some(([key]) => key === tab)) return <Navigate to="/settings/general" replace />;
  return <>
    <PageHeader title="Settings" />
    <nav aria-label="Settings" className="mb-6 flex flex-wrap gap-x-3 gap-y-1 border-b border-line sm:gap-x-5">
      {tabs.map(([key, label]) => <Link key={key} to={'/settings/' + key} aria-current={key === tab ? 'page' : undefined}
        className={'border-b-2 px-1 py-2.5 text-sm font-medium transition-colors ' + (key === tab ? 'border-accent text-ink' : 'border-transparent text-ink-3 hover:text-ink')}>{label}</Link>)}
    </nav>
    {tab === 'general' && <General canEdit={canEdit} />}
    {tab === 'users' && <SettingsUsers canEdit={canEdit} />}
    {tab === 'integrations' && <SettingsIntegrations canEdit={canEdit} />}
    {tab === 'generation' && <Generation canEdit={canEdit} />}
  </>;
}

export function useSettingsSave<T>(save: (value: T) => Promise<unknown>, keys: string[], message = 'Changes saved') {
  const query = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: save,
    onSuccess: async () => {
      toast('good', message);
      await Promise.all(keys.map((key) => query.invalidateQueries({ queryKey: [key] })));
    },
    onError: (error) => toast('bad', errorText(error)),
  });
}

export function Advanced({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return <details className="rounded-lg border border-line px-4 py-3" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer text-sm font-medium text-ink-2">{label}</summary>
    {open && <div className="mt-4 space-y-4">{children}</div>}
  </details>;
}

function General({ canEdit }: { canEdit: boolean }) {
  const query = useQuery({ queryKey: ['settings-general'], queryFn: () => api.get<BotConfig>('/settings/general') });
  if (query.isPending) return <Spinner />;
  if (query.isError) return <ErrorState error={query.error} retry={() => query.refetch()} />;
  return <GeneralForm initial={query.data} canEdit={canEdit} />;
}

function GeneralForm({ initial, canEdit }: { initial: BotConfig; canEdit: boolean }) {
  const [draft, setDraft] = useState(initial);
  const save = useSettingsSave(({ acceptRequests, language, welcomeMessage, supportContact, maintenanceMessage }: BotConfig) => api.patch('/settings/general', { acceptRequests, language, welcomeMessage, supportContact, maintenanceMessage }), ['settings-general']);
  const connection = useQuery({ queryKey: ['settings-telegram'], queryFn: () => api.get<Pick<BotStatus, 'configured' | 'connected' | 'me'>>('/settings/telegram') });
  return <div className="max-w-3xl space-y-4">
    <Card>
      <form className="space-y-5" onSubmit={(event) => { event.preventDefault(); save.mutate(draft); }}>
        <fieldset className="space-y-5" disabled={!canEdit || save.isPending}>
          <div className="flex items-center justify-between gap-3">
            <span className="font-medium">Accept new design requests</span>
            <Switch label="Accept new design requests" checked={draft.acceptRequests !== false} disabled={!canEdit} onChange={(acceptRequests) => setDraft({ ...draft, acceptRequests })} />
          </div>
          {draft.acceptRequests === false && <Field label="Maintenance message"><Textarea required rows={3} maxLength={1000} value={draft.maintenanceMessage ?? DEFAULT_ONBOARDING.maintenanceMessage} onChange={(event) => setDraft({ ...draft, maintenanceMessage: event.target.value })} /></Field>}
          <Field label="Bot language"><Select value={draft.language ?? 'automatic'} onChange={(event) => setDraft({ ...draft, language: event.target.value as BotConfig['language'] })}>
            <option value="automatic">Automatic</option><option value="ar">Arabic</option><option value="fr">French</option><option value="en">English</option>
          </Select></Field>
          <Field label="Welcome message"><Textarea rows={3} maxLength={1000} placeholder="Welcome to PIXEL. Send your design request or a reference image to get started." value={draft.welcomeMessage ?? ''} onChange={(event) => setDraft({ ...draft, welcomeMessage: event.target.value || null })} /></Field>
          <Field label="Support contact"><Input maxLength={300} placeholder="@username or https://…" value={draft.supportContact ?? ''} onChange={(event) => setDraft({ ...draft, supportContact: event.target.value || null })} /></Field>
        </fieldset>
        {canEdit && <Button type="submit" variant="primary" loading={save.isPending}>Save changes</Button>}
      </form>
    </Card>
    <div className="flex flex-wrap items-center justify-between gap-2 px-1">
      <p className="font-medium">Telegram connection</p>
      <span className="text-sm text-ink-2">{connection.isPending ? 'Checking…' : connection.isError ? 'Unavailable' : !connection.data.configured ? 'Configuration required' : connection.data.connected ? 'Connected' : 'Disconnected'}</span>
    </div>
    <Advanced label="Connection diagnostics"><TelegramDiagnostics canEdit={canEdit} /></Advanced>
  </div>;
}

export function TelegramDiagnostics({ canEdit }: { canEdit: boolean }) {
  const q = useQuery({ queryKey: ['telegram-diagnostics'], queryFn: () => api.get<BotStatus>('/bot') });
  const register = useSettingsSave(() => api.post('/bot/webhook'), ['telegram-diagnostics', 'settings-telegram'], 'Webhook registered');
  const validate = useMutation({ mutationFn: () => api.post<{ checks: { name: string; ok: boolean; detail: string }[] }>('/bot/webhook/validate') });
  if (q.isPending) return <Spinner />;
  if (q.isError) return <ErrorState error={q.error} retry={() => q.refetch()} />;
  const bot = q.data;
  return <>
    <Kv items={[
      ['Webhook', bot.webhook?.url || 'Unregistered'], ['Expected webhook', bot.expectedWebhookUrl ?? 'Public URL required'],
      ['Pending updates', bot.webhook?.pending_update_count ?? '—'], ['Last error', bot.webhook?.last_error_message ?? bot.error ?? 'None'],
    ]} />
    {bot.recentDeliveryFailures.length > 0 && <ul className="space-y-1 text-sm text-ink-3">
      {bot.recentDeliveryFailures.slice(0, 5).map((failure, index) => <li key={index}>{failure.error}</li>)}
    </ul>}
    <div className="flex flex-wrap gap-2">
      {canEdit && bot.configured && <Button loading={register.isPending} onClick={() => register.mutate(undefined)}>{bot.webhook?.url ? 'Repair connection' : 'Register webhook'}</Button>}
      {canEdit && <Button loading={validate.isPending} onClick={() => validate.mutate()}>Validate configuration</Button>}
      <Link className="self-center text-sm text-accent hover:underline" to="/settings/integrations#telegram">Connection settings</Link>
    </div>
    {validate.isError && <ErrorState error={validate.error} />}
    {validate.data && <Kv items={validate.data.checks.map((check) => [check.name, (check.ok ? 'Passed · ' : 'Review · ') + check.detail])} />}
  </>;
}

function Generation({ canEdit }: { canEdit: boolean }) {
  const query = useQuery({ queryKey: ['settings-generation'], queryFn: () => api.get<GenerationSettings>('/settings/generation') });
  if (query.isPending) return <Spinner />;
  if (query.isError) return <ErrorState error={query.error} retry={() => query.refetch()} />;
  return <GenerationForm initial={query.data} canEdit={canEdit} />;
}

function GenerationForm({ initial, canEdit }: { initial: GenerationSettings; canEdit: boolean }) {
  const [draft, setDraft] = useState(initial);
  const save = useSettingsSave((value: GenerationSettings) => api.patch('/settings/generation', value), ['settings-generation', 'limits', 'users']);
  return <div className="max-w-3xl space-y-4">
    <Card>
      <form className="space-y-5" onSubmit={(event) => { event.preventDefault(); save.mutate(draft); }}>
        <fieldset disabled={!canEdit || save.isPending} className="grid gap-5 sm:grid-cols-2">
          <Field label="Designs per request"><Select value={draft.designsPerRequest} onChange={(event) => setDraft({ ...draft, designsPerRequest: Number(event.target.value) })}>{[1, 2, 3, 4].map((n) => <option key={n}>{n}</option>)}</Select></Field>
          <Field label="Default image quality" hint={draft.qualityPreset === 'standard' ? 'Faster and more economical.' : 'Professional visual quality.'}><Select value={draft.qualityPreset} onChange={(event) => setDraft({ ...draft, qualityPreset: event.target.value as GenerationSettings['qualityPreset'] })}><option value="standard">Standard</option><option value="high">High</option></Select></Field>
          <Field label="Reference accuracy"><Select value={draft.referenceFidelity} onChange={(event) => setDraft({ ...draft, referenceFidelity: event.target.value as GenerationSettings['referenceFidelity'] })}><option value="flexible">Flexible</option><option value="balanced">Balanced</option><option value="strict">High fidelity</option></Select></Field>
          <Field label="Default aspect ratio"><Select value={draft.aspectRatio} onChange={(event) => setDraft({ ...draft, aspectRatio: event.target.value as GenerationSettings['aspectRatio'] })}><option value="automatic">Automatic</option><option value="1:1">Square — 1:1</option><option value="16:9">Landscape — 16:9</option><option value="9:16">Portrait — 9:16</option></Select></Field>
          <Field label="Daily generation limit" hint="Images per user. Resets at midnight UTC."><Input required type="number" min={1} max={10000} disabled={draft.dailyGenerationQuota === 0 || !canEdit} value={draft.dailyGenerationQuota || ''} onChange={(event) => setDraft({ ...draft, dailyGenerationQuota: event.target.value === '' ? Number.NaN : Number(event.target.value) })} /></Field>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={draft.dailyGenerationQuota === 0} onChange={(event) => setDraft({ ...draft, dailyGenerationQuota: event.target.checked ? 0 : 30 })} /> Unlimited</label>
        </fieldset>
        {canEdit && <Button type="submit" variant="primary" loading={save.isPending}>Save changes</Button>}
      </form>
    </Card>
    <Advanced label="Advanced generation settings"><Budget canEdit={canEdit} /><RoutingControl canEdit={canEdit} /><EngineTab canEdit={canEdit} /></Advanced>
  </div>;
}

function Budget({ canEdit }: { canEdit: boolean }) {
  const q = useQuery({ queryKey: ['limits'], queryFn: () => api.get<Limits>('/limits') });
  const [draft, setDraft] = useState<string>();
  const save = useSettingsSave((value: number | null) => api.patch('/settings/generation/budget', { dailyCostBudgetUsd: value }), ['limits']);
  if (q.isPending) return <Spinner />;
  if (q.isError) return <ErrorState error={q.error} retry={() => q.refetch()} />;
  const value = draft ?? String(q.data.dailyCostBudgetUsd ?? '');
  return <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); save.mutate(value === '' ? null : Number(value)); }}>
    <Field label="Daily cost budget per user (USD)" hint="Leave blank for no cost budget."><Input disabled={!canEdit} type="number" min="0" max="100000" step="0.01" value={value} onChange={(event) => setDraft(event.target.value)} /></Field>
    {canEdit && <Button type="submit" loading={save.isPending}>Save budget</Button>}
  </form>;
}
