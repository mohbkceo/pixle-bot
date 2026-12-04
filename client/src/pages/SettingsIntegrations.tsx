import { useState, type ReactNode } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Button, Card, ConfirmDialog, ErrorState, Field, Input, Notice, Select, Spinner } from '../components/ui';
import { api } from '../lib/api';
import { ModelPricingSettings } from './AiControlPage';
import { Advanced, TelegramDiagnostics, useSettingsSave } from './SettingsPage';

type Task = 'image' | 'analysis' | 'transcription';
const roles = [
  ['image', 'Image Generation Model', 'Generates commercial designs and mockups.'],
  ['analysis', 'Analysis Model', 'Understands requests and visual references.'],
  ['transcription', 'Audio Transcription Model', 'Interprets Telegram voice messages.'],
] as const;
type Models = Record<Task, string[]>;
type OpenAiStatus = {
  configured: boolean; connected: boolean | null; last4: string | null;
  options: { baseUrl: string | null; organization: string | null; rateLimitPerMinute: number | null };
  roles: Record<Task, { model: string; override: boolean; configured: boolean }>;
};
type TelegramStatus = { configured: boolean; connected: boolean; me: { id: number; username: string; first_name: string } | null };
type TelegramTest = { me: NonNullable<TelegramStatus['me']>; differentBot: boolean };
type CloudStatus = { configured: boolean; connected: boolean; cloudName: string };

export function SettingsIntegrations({ canEdit }: { canEdit: boolean }) {
  return <div className="max-w-3xl space-y-4">
    <Integration title="OpenAI" endpoint="/settings/openai" queryKey="settings-openai">
      {(data: OpenAiStatus) => <><OpenAi initial={data} canEdit={canEdit} /><div className="mt-4"><Advanced label="Model pricing"><ModelPricingSettings canEdit={canEdit} /></Advanced></div></>}
    </Integration>
    <div id="telegram" className="scroll-mt-20">
      <Integration title="Telegram" endpoint="/settings/telegram" queryKey="settings-telegram">
        {(data: TelegramStatus) => <Telegram initial={data} canEdit={canEdit} />}
      </Integration>
    </div>
    <Integration title="Cloudinary" endpoint="/settings/cloudinary" queryKey="settings-cloudinary">
      {(data: CloudStatus) => <Cloudinary initial={data} canEdit={canEdit} />}
    </Integration>
  </div>;
}

function Integration<T extends { configured: boolean; connected: boolean | null }>({ title, endpoint, queryKey, children }: {
  title: string; endpoint: string; queryKey: string; children: (data: T) => ReactNode;
}) {
  const q = useQuery({ queryKey: [queryKey], queryFn: () => api.get<T>(endpoint) });
  return <Card title={title} actions={q.data && <span className="text-sm text-ink-2">{q.data.connected ? 'Connected' : !q.data.configured ? 'Not connected' : q.data.connected === null ? 'Configured' : 'Disconnected'}</span>}>
    {q.isPending ? <Spinner /> : q.isError ? <ErrorState error={q.error} retry={() => q.refetch()} /> : children(q.data)}
  </Card>;
}

function OpenAi({ initial, canEdit }: { initial: OpenAiStatus; canEdit: boolean }) {
  const [key, setKey] = useState('');
  const [options, setOptions] = useState(initial.options);
  const [draft, setDraft] = useState(initial.roles);
  const [keys, setKeys] = useState<Partial<Record<Task, string>>>({});
  const [models, setModels] = useState<Models>();
  const [overrides, setOverrides] = useState<Partial<Models>>({});
  const test = useMutation({
    mutationFn: (task?: Task) => api.post<{ models: Models }>('/settings/openai/test', task ? { apiKey: keys[task], task } : { apiKey: key, options }),
    onSuccess: ({ models: available }, task) => {
      if (task) setOverrides((previous) => ({ ...previous, [task]: available[task] }));
      else setModels(available);
    },
  });
  const save = useSettingsSave(
    () => api.patch('/settings/openai', { apiKey: key, options, roles: Object.fromEntries(roles.map(([task]) => [task, { ...draft[task], apiKey: draft[task].override ? keys[task] : undefined }])) }),
    ['settings-openai', 'models', 'engine'], 'OpenAI settings saved',
  );
  return <form className="space-y-5" onSubmit={(event) => { event.preventDefault(); save.mutate(undefined, { onSuccess: () => { setKey(''); setKeys({}); } }); }}>
    <fieldset className="space-y-5" disabled={!canEdit || save.isPending}>
      <Field label={initial.configured ? 'Replace API key' : 'API key'}><Input type="password" autoComplete="new-password" placeholder={initial.configured ? '••••••••••••' + (initial.last4 ?? '') : 'Enter API key'} value={key}
        onChange={(event) => { setKey(event.target.value); setModels(undefined); test.reset(); }} /></Field>
      {canEdit && <Button type="button" onClick={() => test.mutate(undefined)} loading={test.isPending && !test.variables}>Test connection</Button>}
      {models && <p role="status" className="text-sm text-ink-2">Connection verified. Select models available to this key.</p>}
      {roles.map(([task, label, hint]) => {
        const binding = draft[task];
        const available = (binding.override ? overrides[task] : models?.[task]) ?? [];
        const choices = [...new Set([...(binding.model ? [binding.model] : []), ...available])];
        return <div className="space-y-2 border-t border-line pt-4" key={task}>
          <Field label={label} hint={hint}><Select required value={binding.model} onChange={(event) => setDraft({ ...draft, [task]: { ...binding, model: event.target.value } })}>
            <option value="">{available.length ? 'Select a model' : 'Test connection to load models'}</option>
            {choices.map((model) => <option key={model} value={model}>{model}</option>)}
          </Select></Field>
          <label className="inline-flex items-center gap-2 text-sm"><input type="checkbox" checked={binding.override}
            onChange={(event) => setDraft({ ...draft, [task]: { ...binding, override: event.target.checked } })} /> Use a different API key</label>
          {binding.override && <>
            <Field label={label + ' API key'}><Input type="password" autoComplete="new-password" placeholder={initial.roles[task].override && initial.roles[task].configured ? '••••••••••••' : 'Enter API key'} value={keys[task] ?? ''}
              onChange={(event) => { setKeys({ ...keys, [task]: event.target.value }); setOverrides({ ...overrides, [task]: undefined }); test.reset(); }} /></Field>
            {canEdit && <Button type="button" size="sm" loading={test.isPending && test.variables === task} onClick={() => test.mutate(task)}>Test model key</Button>}
            {overrides[task] && <p className="text-sm text-ink-2" role="status">Connection verified.</p>}
          </>}
        </div>;
      })}
      <Advanced label="Advanced options">
        <Field label="Custom API base URL"><Input type="url" value={options.baseUrl ?? ''} onChange={(event) => { setOptions({ ...options, baseUrl: event.target.value || null }); setModels(undefined); test.reset(); }} /></Field>
        <Field label="Organization ID"><Input value={options.organization ?? ''} onChange={(event) => { setOptions({ ...options, organization: event.target.value || null }); setModels(undefined); test.reset(); }} /></Field>
        <Field label="Provider requests per minute"><Input type="number" min={1} max={10000} value={options.rateLimitPerMinute ?? ''} onChange={(event) => setOptions({ ...options, rateLimitPerMinute: event.target.value ? Number(event.target.value) : null })} /></Field>
      </Advanced>
    </fieldset>
    {test.isError && <ErrorState error={test.error} />}
    {canEdit && <Button type="submit" variant="primary" loading={save.isPending} disabled={test.isPending}>Save changes</Button>}
  </form>;
}

function Telegram({ initial, canEdit }: { initial: TelegramStatus; canEdit: boolean }) {
  const [token, setToken] = useState('');
  const [confirm, setConfirm] = useState<TelegramTest>();
  const test = useMutation({ mutationFn: () => api.post<TelegramTest>('/settings/telegram/test', { token }) });
  const save = useSettingsSave((id?: number) => api.patch('/settings/telegram', { token, confirmBotId: id }),
    ['settings-telegram', 'telegram-diagnostics'], 'Telegram settings saved');
  const me = test.data?.me ?? initial.me;
  function activate(id?: number) {
    save.mutate(id, { onSuccess: () => { setToken(''); setConfirm(undefined); test.reset(); } });
  }
  return <div className="space-y-4">
    <form className="space-y-4" onSubmit={(event) => {
      event.preventDefault();
      if (test.data) setConfirm(test.data);
      else test.mutate(undefined, { onSuccess: (data) => setConfirm(data) });
    }}>
      {me && <p className="text-sm text-ink-2">{me.first_name} · @{me.username}</p>}
      <Field label={initial.configured ? 'Replace bot token' : 'Bot token'}><Input disabled={!canEdit || save.isPending} type="password" autoComplete="new-password" placeholder={initial.configured ? '••••••••••••' : 'Enter bot token'} value={token}
        onChange={(event) => { setToken(event.target.value); test.reset(); }} /></Field>
      {test.data && <Notice tone={test.data.differentBot ? 'warn' : 'good'}>{test.data.differentBot ? 'This token belongs to a different bot. Users will need to open the new bot before it can contact them. Pause new requests and finish current jobs before switching.' : 'Telegram connection verified.'}</Notice>}
      {test.isError && <ErrorState error={test.error} />}
      {canEdit && <div className="flex flex-wrap gap-2">
        <Button type="button" loading={test.isPending} onClick={() => test.mutate()}>Test connection</Button>
        <Button type="submit" variant="primary" loading={save.isPending} disabled={test.isPending || !token.trim()}>Save</Button>
      </div>}
    </form>
    <Advanced label="Webhook and diagnostics"><TelegramDiagnostics canEdit={canEdit} /></Advanced>
    <ConfirmDialog open={!!confirm} onClose={() => { if (!save.isPending) setConfirm(undefined); }} onConfirm={() => activate(confirm?.me.id)}
      loading={save.isPending} title={confirm?.differentBot ? 'Switch Telegram bot?' : 'Replace bot token?'} confirmLabel="Save token">
      {confirm?.differentBot ? 'Existing conversations stay with the previous bot. Share new registration links and ask users to start the new bot.' : 'Use the validated token for @' + confirm?.me.username + '.'}
    </ConfirmDialog>
  </div>;
}

function Cloudinary({ initial, canEdit }: { initial: CloudStatus; canEdit: boolean }) {
  const [cloudName, setName] = useState(initial.cloudName);
  const [apiKey, setKey] = useState('');
  const [apiSecret, setSecret] = useState('');
  const test = useMutation({ mutationFn: () => api.post('/settings/cloudinary/test', { cloudName, apiKey, apiSecret }) });
  const save = useSettingsSave(() => api.patch('/settings/cloudinary', { cloudName, apiKey, apiSecret }), ['settings-cloudinary'], 'Cloudinary settings saved');
  return <form className="space-y-4" onSubmit={(event) => {
    event.preventDefault();
    save.mutate(undefined, { onSuccess: () => { setKey(''); setSecret(''); test.reset(); } });
  }}>
    <fieldset className="space-y-4" disabled={!canEdit || save.isPending}>
      <Field label="Cloud name" hint={initial.configured ? 'Use the original cloud to keep access to existing images.' : undefined}><Input required value={cloudName} onChange={(event) => { setName(event.target.value); test.reset(); }} /></Field>
      <Field label="API key"><Input type="password" autoComplete="new-password" placeholder={initial.configured ? '••••••••••••' : 'Enter API key'} value={apiKey} onChange={(event) => { setKey(event.target.value); test.reset(); }} /></Field>
      <Field label="API secret"><Input type="password" autoComplete="new-password" placeholder={initial.configured ? '••••••••••••' : 'Enter API secret'} value={apiSecret} onChange={(event) => { setSecret(event.target.value); test.reset(); }} /></Field>
    </fieldset>
    {test.isSuccess && <Notice tone="good">Cloudinary connection verified.</Notice>}
    {test.isError && <ErrorState error={test.error} />}
    {canEdit && <div className="flex flex-wrap gap-2"><Button type="button" loading={test.isPending} onClick={() => test.mutate()}>Test connection</Button><Button type="submit" variant="primary" loading={save.isPending} disabled={test.isPending}>Save</Button></div>}
  </form>;
}
