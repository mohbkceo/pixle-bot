import { useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { BotConfig, LimitOverride } from '@nb/shared';
import { Button, Card, Dialog, Drawer, EmptyState, ErrorState, Field, Input, Kv, Pagination, Select, Spinner, useToast } from '../components/ui';
import { api, errorText, qs } from '../lib/api';
import { dateTime } from '../lib/format';
import type { Session, TelegramUser } from '../lib/types';

type Invite = { id: string; displayName: string; limitOverride: LimitOverride; expiresAt: string };
type Credentials = { link: string; key: string };
type Editable = { displayName: string; limitOverride: LimitOverride };
type Target = { kind: 'new' } | { kind: 'user'; user: TelegramUser } | { kind: 'invite'; invite: Invite };

const statuses = { active: 'Authorized', pending: 'Pending approval', blocked: 'Blocked' };

export function SettingsUsers({ canEdit }: { canEdit: boolean }) {
  const [params, setParams] = useSearchParams();
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('');
  const [page, setPage] = useState(1);
  const [target, setTarget] = useState<Target>();
  const [result, setResult] = useState<{ title: string; credentials: Credentials }>();
  const [copyLink, setCopyLink] = useState<string>();
  const query = useQueryClient();
  const toast = useToast();
  const refresh = () => Promise.all(['users', 'registration-list', 'user-summary', 'user-activity'].map((key) => query.invalidateQueries({ queryKey: [key] })));

  const users = useQuery({ queryKey: ['users', filter, search, page], queryFn: () => api.page<TelegramUser>('/users' + qs({ status: filter, search, page })) });
  const invites = useQuery({
    queryKey: ['registration-list', search],
    queryFn: () => api.get<Invite[]>('/registrations' + qs({ search })),
    enabled: filter === '' || filter === 'pending',
  });
  const summary = useQuery({ queryKey: ['user-summary'], queryFn: () => api.get<{ total: number; authorized: number }>('/users/summary') });
  const general = useQuery({ queryKey: ['settings-general'], queryFn: () => api.get<BotConfig>('/settings/general') });
  const policy = useMutation({
    mutationFn: (newUserPolicy: BotConfig['newUserPolicy']) => api.patch<BotConfig>('/settings/general', { newUserPolicy }),
    onSuccess: (config) => { query.setQueryData(['settings-general'], config); toast('good', 'Registration policy saved'); },
    onError: (error) => toast('bad', errorText(error)),
  });
  const save = useMutation({
    mutationFn: async (values: Editable) => {
      if (!target) return;
      if (target.kind === 'new') return api.post<Credentials>('/registrations', values);
      const path = target.kind === 'user' ? '/users/' + target.user.id : '/registrations/' + target.invite.id;
      await api.patch(path, values);
    },
    onSuccess: async (credentials) => {
      setTarget(undefined);
      if (credentials) setResult({ title: 'User created successfully', credentials });
      else toast('good', 'User saved');
      await refresh();
    },
    onError: (error) => toast('bad', errorText(error)),
  });
  const act = useMutation({
    mutationFn: ({ path, body }: { path: string; body?: Record<string, unknown> }) => api.post<Partial<Credentials>>(path, body),
    onSuccess: async (data, variables) => {
      if (data.link && data.key) setResult({ title: 'Registration key replaced', credentials: { link: data.link, key: data.key } });
      else if (data.link) {
        if (!await copy(data.link, 'Link copied')) setCopyLink(data.link);
      } else toast('good', 'Changes saved');
      if (!variables.path.endsWith('/link')) await refresh();
    },
    onError: (error) => toast('bad', errorText(error)),
  });

  async function copy(value: string, feedback: string) {
    try {
      await navigator.clipboard.writeText(value);
      toast('good', feedback);
      return true;
    } catch {
      toast('bad', 'Clipboard unavailable. Select and copy the value.');
      return false;
    }
  }

  const selectUser = (id?: string) => setParams(id ? { user: id } : {});
  const selected = params.get('user');
  const rows = users.data?.data ?? [];
  const invitationRows = (filter === '' || filter === 'pending') && page === 1 ? invites.data ?? [] : [];

  return <div className="space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex gap-6 text-sm text-ink-3">
        <span><strong className="mr-1 text-ink">{summary.data?.total ?? '—'}</strong> Total users</span>
        <span><strong className="mr-1 text-ink">{summary.data?.authorized ?? '—'}</strong> Authorized users</span>
      </div>
      {canEdit && <Button variant="primary" onClick={() => { save.reset(); setTarget({ kind: 'new' }); }}>Add User</Button>}
    </div>
    {summary.isError && <ErrorState error={summary.error} retry={() => summary.refetch()} />}
    <Card>
      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <Field label="Search users"><Input type="search" maxLength={80} placeholder="Name or username" value={search} onChange={(event) => { setSearch(event.target.value); setPage(1); }} /></Field>
        <Field label="Status"><Select value={filter} onChange={(event) => { setFilter(event.target.value); setPage(1); }}><option value="">All</option><option value="active">Authorized</option><option value="pending">Pending</option><option value="blocked">Blocked</option></Select></Field>
        <Field label="Registration policy"><Select disabled={!canEdit || !general.data || policy.isPending} value={general.data?.newUserPolicy ?? ''} onChange={(event) => policy.mutate(event.target.value as BotConfig['newUserPolicy'])}>
          {!general.data && <option value="">Loading…</option>}<option value="auto_approve">Public</option><option value="require_approval">Approval required</option><option value="invitation_only">Invitation only</option>
        </Select></Field>
      </div>
      {general.isError && <ErrorState error={general.error} retry={() => general.refetch()} />}
      {users.isPending ? <Spinner /> : users.isError ? <ErrorState error={users.error} retry={() => users.refetch()} /> : <>
        <ul className="divide-y divide-line border-y border-line">
          {rows.map((user) => <li key={user.id} className="grid items-center gap-2 py-3 sm:grid-cols-[minmax(0,1fr)_11rem_9rem_auto]">
            <div className="min-w-0"><p className="break-words font-medium">{user.displayName}</p>{user.username && <p className="break-words text-sm text-ink-3">@{user.username}</p>}</div>
            <span className="text-sm text-ink-2">{statuses[user.status]}</span>
            <span className="text-sm text-ink-2">{user.dailyUsage ?? 0} / {user.dailyLimit || 'Unlimited'} today</span>
            <Field label="Actions"><Select aria-label={'Actions for ' + user.displayName} value="" disabled={act.isPending} onChange={(event) => {
              const choice = event.target.value;
              if (choice === 'edit') { save.reset(); setTarget({ kind: 'user', user }); }
              else if (choice === 'activity') selectUser(user.id);
              else if (choice) act.mutate({ path: '/users/' + user.id + '/status', body: { status: choice } });
            }}><option value="">Choose…</option><option value="activity">View activity</option>{canEdit && <>
              <option value="edit">Edit</option>
              {user.status !== 'active' && <option value="active">{user.status === 'blocked' ? 'Unblock' : 'Authorize'}</option>}
              {user.status !== 'blocked' && <option value="blocked">Block</option>}
            </>}</Select></Field>
          </li>)}
          {invitationRows.map((invite) => <li key={invite.id} className="grid items-center gap-2 py-3 sm:grid-cols-[minmax(0,1fr)_11rem_9rem_auto]">
            <p className="break-words font-medium">{invite.displayName}</p>
            <span className="text-sm text-ink-2">Awaiting registration</span>
            <span className="text-sm text-ink-3">{new Date(invite.expiresAt) < new Date() ? 'Link expired' : '—'}</span>
            {canEdit && <Field label="Actions"><Select aria-label={'Actions for ' + invite.displayName} value="" disabled={act.isPending} onChange={(event) => {
              const choice = event.target.value;
              if (choice === 'edit') { save.reset(); setTarget({ kind: 'invite', invite }); }
              else if (choice) act.mutate({ path: '/registrations/' + invite.id + '/' + choice });
            }}><option value="">Choose…</option><option value="edit">Edit</option><option value="link">Copy registration link</option><option value="replace-key">Replace registration key</option><option value="cancel">Cancel registration</option></Select></Field>}
          </li>)}
        </ul>
        {invites.isError && <ErrorState error={invites.error} retry={() => invites.refetch()} />}
        {(filter === '' || filter === 'pending') && invites.isPending && <Spinner />}
        {!rows.length && !invitationRows.length && !invites.isFetching && <EmptyState title="No users found" />}
        {!!users.data.meta && <Pagination page={page} totalPages={users.data.meta.totalPages} onPage={setPage} />}
      </>}
    </Card>
    {target && <UserForm target={target} onClose={() => setTarget(undefined)} busy={save.isPending} error={save.error} onSave={(value) => save.mutate(value)} />}
    {result && <Dialog open title={result.title} onClose={() => setResult(undefined)} footer={<Button variant="primary" onClick={() => setResult(undefined)}>Done</Button>}>
      <div className="space-y-4">
        <Field label="Registration link"><Input readOnly value={result.credentials.link} onFocus={(event) => event.target.select()} /></Field>
        <Button onClick={() => copy(result.credentials.link, 'Link copied')}>Copy Link</Button>
        <Field label="Authorization key"><Input readOnly value={result.credentials.key} onFocus={(event) => event.target.select()} /></Field>
        <Button onClick={() => copy(result.credentials.key, 'Key copied')}>Copy Key</Button>
      </div>
    </Dialog>}
    {copyLink && <Dialog open title="Registration link" onClose={() => setCopyLink(undefined)}><Input readOnly value={copyLink} onFocus={(event) => event.target.select()} /></Dialog>}
    {selected && <Activity id={selected} onClose={() => selectUser()} />}
  </div>;
}

function UserForm({ target, onClose, onSave, busy, error }: { target: Target; onClose: () => void; onSave: (value: Editable) => void; busy: boolean; error: unknown }) {
  const initial = target.kind === 'user' ? target.user : target.kind === 'invite' ? target.invite : undefined;
  const [name, setName] = useState(initial?.displayName ?? '');
  const [mode, setMode] = useState<LimitOverride['mode']>(initial?.limitOverride?.mode ?? 'default');
  const [value, setValue] = useState(initial?.limitOverride?.mode === 'custom' ? String(initial.limitOverride.value) : '');
  function submit(event: FormEvent) {
    event.preventDefault();
    onSave({ displayName: name, limitOverride: mode === 'custom' ? { mode, value: Number(value) } : { mode } });
  }
  return <Dialog open title={target.kind === 'new' ? 'Add User' : 'Edit user'} onClose={() => { if (!busy) onClose(); }}>
    <form className="space-y-4" onSubmit={submit}>
      <Field label="Full name"><Input autoFocus value={name} onChange={(event) => setName(event.target.value)} required maxLength={120} disabled={busy} /></Field>
      <Field label="Daily generation limit"><Select value={mode} onChange={(event) => setMode(event.target.value as LimitOverride['mode'])} disabled={busy}>
        <option value="default">Use default limit</option><option value="custom">Custom limit</option><option value="unlimited">Unlimited</option>
      </Select></Field>
      {mode === 'custom' && <Field label="Images per day"><Input type="number" required min={1} max={10000} value={value} onChange={(event) => setValue(event.target.value)} disabled={busy} /></Field>}
      {!!error && <ErrorState error={error} />}
      <div className="flex justify-end gap-2"><Button type="button" disabled={busy} onClick={onClose}>Cancel</Button><Button type="submit" variant="primary" loading={busy}>{target.kind === 'new' ? 'Create User' : 'Save changes'}</Button></div>
    </form>
  </Dialog>;
}

function Activity({ id, onClose }: { id: string; onClose: () => void }) {
  const q = useQuery({ queryKey: ['user-activity', id], queryFn: () => api.get<{ user: TelegramUser; stats: { images: number; todayImages: number; remaining: number | null }; sessions: Session[] }>('/users/' + id) });
  return <Drawer open onClose={onClose} title={q.data?.user.displayName ?? 'User activity'}>
    {q.isPending ? <Spinner /> : q.isError ? <ErrorState error={q.error} retry={() => q.refetch()} /> : <div className="space-y-5">
      <Kv items={[
        ['Total generated images', q.data.stats.images], ['Images generated today', q.data.stats.todayImages], ['Remaining daily limit', q.data.stats.remaining ?? 'Unlimited'],
        ['Registration date', dateTime(q.data.user.registeredAt ?? q.data.user.createdAt)], ['Last activity', dateTime(q.data.user.lastActivityAt)],
      ]} />
      <div><h3 className="mb-2 font-medium">Recent generations</h3>
        {q.data.sessions.length === 0 ? <p className="text-sm text-ink-3">No generations yet.</p> : <ul className="divide-y divide-line">
          {q.data.sessions.map((session) => <li key={session.id}><Link to={'/generations/' + session.id} className="block py-2 text-sm text-accent hover:underline">{dateTime(session.createdAt)}</Link></li>)}
        </ul>}
      </div>
    </div>}
  </Drawer>;
}
