import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { CheckCircle2, Link2, Search, ShieldCheck, Users, XCircle } from 'lucide-react';
import { botConfigSchema, type BotConfig, type Limits } from '@nb/shared';
import { api, errorText, qs } from '../lib/api';
import { dateTime, money, num, relative, shortId } from '../lib/format';
import type { BotStatus, Session, TelegramUser } from '../lib/types';
import { Badge, Button, Card, ConfirmDialog, Drawer, EmptyState, ErrorState, Field, Input, Kv, Notice, PageHeader, Pagination, Select, Spinner, StatusBadge, Switch, Tabs, Textarea, useToast } from '../components/ui';

type Tab = 'bot' | 'users' | 'limits';

export function BotUsersPage({ canEdit }: { canEdit: boolean }) {
  const [params, setParams] = useSearchParams();
  const tab = (params.get('tab') as Tab) || 'bot';
  return (
    <>
      <PageHeader title="Bot & Users" description="Telegram connection, user access and usage limits." />
      <Tabs<Tab> value={tab} onChange={(t) => setParams({ tab: t })} tabs={[{ value: 'bot', label: 'Telegram Bot' }, { value: 'users', label: 'Users' }, { value: 'limits', label: 'Limits' }]} />
      {tab === 'bot' && <BotTab canEdit={canEdit} />}
      {tab === 'users' && <UsersTab canEdit={canEdit} />}
      {tab === 'limits' && <LimitsTab canEdit={canEdit} />}
    </>
  );
}

// =================================================================== bot

function BotTab({ canEdit }: { canEdit: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['bot'], queryFn: () => api.get<BotStatus>('/bot'), refetchInterval: 30_000 });
  const [checks, setChecks] = useState<Array<{ name: string; ok: boolean; detail: string }> | null>(null);
  const [confirmSetup, setConfirmSetup] = useState(false);
  const validate = useMutation({ mutationFn: () => api.post<{ checks: typeof checks; ok: boolean }>('/bot/webhook/validate'), onSuccess: (r) => setChecks(r.checks), onError: (e) => toast('bad', errorText(e)) });
  const setup = useMutation({
    mutationFn: () => api.post('/bot/webhook'),
    onSuccess: () => { toast('good', 'Webhook registered and commands published'); setConfirmSetup(false); qc.invalidateQueries({ queryKey: ['bot'] }); validate.mutate(); },
    onError: (e) => toast('bad', errorText(e)),
  });
  if (q.isPending) return <Spinner />;
  if (q.isError) return <ErrorState error={q.error} retry={() => q.refetch()} />;
  const b = q.data;

  return (
    <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_420px]">
      <div className="space-y-5">
        <Card title="Connection">
          {!b.configured ? (
            <Notice tone="warn" title="Bot token missing">Set TELEGRAM_BOT_TOKEN and TELEGRAM_WEBHOOK_SECRET in the server environment and restart the API.</Notice>
          ) : (
            <div className="space-y-4">
              <Notice tone={b.connected ? 'good' : 'bad'} title={b.connected ? `Connected as @${b.me?.username}` : 'Cannot reach Telegram'}>{b.error ?? (b.connected ? b.me?.first_name : '')}</Notice>
              <Kv
                items={[
                  ['Webhook', b.webhook?.url ? <span className="break-all">{b.webhook.url}</span> : <span className="text-ink-3">Not registered (polling mode or not set up)</span>],
                  ['Expected URL', b.expectedWebhookUrl ? <span className="break-all">{b.expectedWebhookUrl}</span> : <span className="text-ink-3">PUBLIC_BASE_URL is not set</span>],
                  ['Status', b.webhookMatches ? <Badge tone="good" icon={<CheckCircle2 className="size-3.5" />}>Webhook matches</Badge> : <Badge tone="warn">Webhook not set to this server</Badge>],
                  ['Pending updates', num(b.webhook?.pending_update_count ?? 0)],
                  ['Last Telegram error', b.webhook?.last_error_message ? `${b.webhook.last_error_message} (${dateTime(new Date((b.webhook.last_error_date ?? 0) * 1000).toISOString())})` : <span className="text-ink-3">None</span>],
                  ['Last update received', b.lastUpdateAt ? `${dateTime(b.lastUpdateAt)} (${relative(b.lastUpdateAt)})` : <span className="text-ink-3">Never</span>],
                ]}
              />
              <div className="flex flex-wrap gap-2 border-t border-line pt-3">
                <Button size="sm" icon={<ShieldCheck className="size-3.5" />} loading={validate.isPending} onClick={() => validate.mutate()}>Validate setup</Button>
                {canEdit && <Button size="sm" icon={<Link2 className="size-3.5" />} onClick={() => setConfirmSetup(true)} disabled={!b.expectedWebhookUrl}>Register webhook</Button>}
              </div>
              {checks && (
                <ul className="space-y-1.5 text-[13px]">
                  {checks.map((c) => (
                    <li key={c.name} className="flex items-start gap-2">
                      {c.ok ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-good" /> : <XCircle className="mt-0.5 size-4 shrink-0 text-bad" />}
                      <span><span className="font-medium">{c.name}</span> <span className="text-ink-2">— {c.detail}</span></span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </Card>
        <BotConfigCard config={b.config} canEdit={canEdit} />
      </div>
      <div className="space-y-5">
        <Card title="Commands" description="Published to Telegram when the webhook is registered.">
          <ul className="space-y-2 text-[13px]">
            {b.commands.map((c) => (
              <li key={c.command} className="flex gap-3"><code className="w-20 shrink-0 font-semibold">/{c.command}</code><span className="text-ink-2">{c.description}</span></li>
            ))}
          </ul>
          <p className="mt-3 text-[12.5px] text-ink-3">The standalone message “done” also finishes a request. /start (sent automatically by Telegram) shows the welcome text.</p>
        </Card>
        <Card title="Recent delivery failures" padded={false}>
          {b.recentDeliveryFailures.length === 0 ? (
            <p className="p-4 text-ink-3">No delivery failures recorded.</p>
          ) : (
            <ul className="divide-y divide-line text-[13px]">
              {b.recentDeliveryFailures.map((f, i) => (
                <li key={i} className="px-4 py-2.5"><p className="text-ink-3">{dateTime(f.at)} · chat {f.chatId}</p><p className="text-bad-ink">{f.error}</p></li>
              ))}
            </ul>
          )}
        </Card>
      </div>
      <ConfirmDialog open={confirmSetup} onClose={() => setConfirmSetup(false)} loading={setup.isPending} onConfirm={() => setup.mutate()} title="Register webhook?" confirmLabel="Register">
        Telegram will send all updates to <strong className="break-all">{b.expectedWebhookUrl}</strong>, signed with the configured secret. A running polling process will stop receiving updates.
      </ConfirmDialog>
    </div>
  );
}

function BotConfigCard({ config, canEdit }: { config: BotConfig; canEdit: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const form = useForm<BotConfig>({ resolver: zodResolver(botConfigSchema), defaultValues: config });
  useEffect(() => form.reset(config), [config, form]);
  const save = useMutation({
    mutationFn: (v: BotConfig) => api.put('/bot/config', { ...v, welcomeMessage: v.welcomeMessage?.trim() ? v.welcomeMessage : null }),
    onSuccess: () => { toast('good', 'Bot configuration saved'); qc.invalidateQueries({ queryKey: ['bot'] }); },
    onError: (e) => toast('bad', errorText(e)),
  });
  const e = form.formState.errors;
  return (
    <Card title="Bot configuration" actions={canEdit && <Button size="sm" variant="primary" disabled={!form.formState.isDirty} loading={save.isPending} onClick={form.handleSubmit((v) => save.mutate(v))}>Save</Button>}>
      <form className="grid gap-4 sm:grid-cols-2" onSubmit={form.handleSubmit((v) => save.mutate(v))}>
        <Field label="New users" hint="With approval, new users must be enabled in the Users tab.">
          <Select disabled={!canEdit} {...form.register('newUserPolicy')}>
            <option value="auto_approve">Allow automatically</option>
            <option value="require_approval">Require approval</option>
          </Select>
        </Field>
        <Field label="When no size is given">
          <Select disabled={!canEdit} {...form.register('missingDimensionsPolicy')}>
            <option value="default">Use the default ratio</option>
            <option value="ask">Ask the user</option>
          </Select>
        </Field>
        <Field label="Default aspect ratio" error={e.defaultAspectRatio?.message} hint="Used only when the user gives no size or format.">
          <Input disabled={!canEdit} placeholder="1:1" {...form.register('defaultAspectRatio')} />
        </Field>
        <div className="sm:col-span-2">
          <Field label="Welcome message" hint="Optional text shown on /start before the instructions." error={e.welcomeMessage?.message}>
            <Textarea rows={3} disabled={!canEdit} {...form.register('welcomeMessage')} />
          </Field>
        </div>
      </form>
    </Card>
  );
}

// =================================================================== users

function UsersTab({ canEdit }: { canEdit: boolean }) {
  const [params, setParams] = useSearchParams();
  const page = Number(params.get('page') ?? 1);
  const status = params.get('status') ?? '';
  const [search, setSearch] = useState(params.get('q') ?? '');
  const query = qs({ page, pageSize: 25, status, search: params.get('q') ?? '' });
  const q = useQuery({ queryKey: ['users', query], queryFn: () => api.page<TelegramUser>(`/users${query}`), placeholderData: keepPreviousData });
  const set = (k: string, v: string) => setParams((p) => { if (v) p.set(k, v); else p.delete(k); if (k !== 'page' && k !== 'user') p.delete('page'); return p; });
  const selected = params.get('user');

  return (
    <>
      <div className="mb-4 flex flex-wrap gap-3">
        <form className="relative w-full max-w-xs" onSubmit={(e) => { e.preventDefault(); set('q', search.trim()); }}>
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-3" />
          <Input aria-label="Search users" placeholder="Username, name or Telegram ID" value={search} onChange={(e) => setSearch(e.target.value)} className="h-9 pl-9" />
        </form>
        <Select aria-label="Status" value={status} onChange={(e) => set('status', e.target.value)} className="h-9 w-auto">
          <option value="">All users</option>
          <option value="active">Active</option>
          <option value="pending">Pending approval</option>
          <option value="blocked">Blocked</option>
        </Select>
      </div>
      <Card padded={false}>
        {q.isPending ? <Spinner /> : q.isError ? <ErrorState error={q.error} retry={() => q.refetch()} /> : q.data.data.length === 0 ? (
          <EmptyState icon={<Users className="size-5" />} title="No users found">Users appear after they first message the bot.</EmptyState>
        ) : (
          <>
            <table className="hidden w-full text-[13px] md:table">
              <thead className="text-left text-ink-3">
                <tr className="border-b border-line">
                  <th className="px-4 py-2.5 font-medium">User</th>
                  <th className="px-2 py-2.5 font-medium">Telegram ID</th>
                  <th className="px-2 py-2.5 font-medium">Status</th>
                  <th className="px-2 py-2.5 text-right font-medium">Sessions</th>
                  <th className="px-2 py-2.5 text-right font-medium">Images</th>
                  <th className="px-2 py-2.5 text-right font-medium">Cost</th>
                  <th className="px-2 py-2.5 font-medium">Last activity</th>
                  <th className="px-4 py-2.5" />
                </tr>
              </thead>
              <tbody>
                {q.data.data.map((u) => (
                  <tr key={u.id} className="cursor-pointer border-b border-line last:border-0 hover:bg-sunken/60" onClick={() => set('user', u.id)}>
                    <td className="px-4 py-2.5"><p className="font-medium">{u.displayName}</p>{u.username && <p className="text-[12px] text-ink-3">@{u.username}</p>}</td>
                    <td className="px-2 py-2.5 font-mono text-[12.5px] text-ink-2">{u.telegramId}</td>
                    <td className="px-2 py-2.5"><StatusBadge status={u.status} /></td>
                    <td className="px-2 py-2.5 text-right tabular-nums">{num(u.stats?.sessions)}</td>
                    <td className="px-2 py-2.5 text-right tabular-nums">{num(u.stats?.images)}</td>
                    <td className="px-2 py-2.5 text-right tabular-nums">{money(u.stats?.cost)}</td>
                    <td className="px-2 py-2.5 text-ink-2">{relative(u.lastActivityAt)}</td>
                    <td className="px-4 py-2.5 text-right" onClick={(e) => e.stopPropagation()}>{canEdit && <UserStatusButton user={u} />}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <ul className="divide-y divide-line md:hidden">
              {q.data.data.map((u) => (
                <li key={u.id} className="flex items-center justify-between gap-3 px-4 py-3">
                  <button className="min-w-0 text-left" onClick={() => set('user', u.id)}>
                    <p className="truncate font-medium">{u.displayName}</p>
                    <p className="text-[12.5px] text-ink-3">{u.username ? `@${u.username} · ` : ''}{num(u.stats?.images)} images · {relative(u.lastActivityAt)}</p>
                    <div className="mt-1"><StatusBadge status={u.status} /></div>
                  </button>
                  {canEdit && <UserStatusButton user={u} />}
                </li>
              ))}
            </ul>
            {q.data.meta && <Pagination page={q.data.meta.page} totalPages={q.data.meta.totalPages} onPage={(p) => set('page', String(p))} />}
          </>
        )}
      </Card>
      {selected && <UserDrawer id={selected} canEdit={canEdit} onClose={() => set('user', '')} />}
    </>
  );
}

function UserStatusButton({ user }: { user: TelegramUser }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [confirm, setConfirm] = useState(false);
  const target = user.status === 'blocked' ? 'active' : user.status === 'pending' ? 'active' : 'blocked';
  const m = useMutation({
    mutationFn: () => api.post(`/users/${user.id}/status`, { status: target }),
    onSuccess: () => { toast('good', target === 'blocked' ? 'User blocked' : 'User enabled'); setConfirm(false); qc.invalidateQueries({ queryKey: ['users'] }); qc.invalidateQueries({ queryKey: ['user', user.id] }); },
    onError: (e) => toast('bad', errorText(e)),
  });
  const label = user.status === 'blocked' ? 'Unblock' : user.status === 'pending' ? 'Enable' : 'Block';
  return (
    <>
      <Button size="sm" variant={target === 'blocked' ? 'ghost' : 'secondary'} loading={m.isPending && !confirm} onClick={() => (target === 'blocked' ? setConfirm(true) : m.mutate())}>{label}</Button>
      <ConfirmDialog open={confirm} onClose={() => setConfirm(false)} onConfirm={() => m.mutate()} loading={m.isPending} danger title={`Block ${user.displayName}?`} confirmLabel="Block">
        The user can no longer start requests, and pending deliveries to them are stopped. You can unblock them later.
      </ConfirmDialog>
    </>
  );
}

function UserDrawer({ id, canEdit, onClose }: { id: string; canEdit: boolean; onClose: () => void }) {
  const q = useQuery({ queryKey: ['user', id], queryFn: () => api.get<{ user: TelegramUser; stats: { sessions: number; images: number; cost: number }; sessions: Session[] }>(`/users/${id}`) });
  return (
    <Drawer open onClose={onClose} title="Telegram user">
      {q.isPending ? <Spinner /> : q.isError ? <ErrorState error={q.error} /> : (
        <div className="space-y-5">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-lg font-semibold">{q.data.user.displayName}</p>
              <p className="text-ink-3">{q.data.user.username ? `@${q.data.user.username} · ` : ''}ID {q.data.user.telegramId}</p>
            </div>
            {canEdit && <UserStatusButton user={q.data.user} />}
          </div>
          <Kv items={[['Status', <StatusBadge status={q.data.user.status} />], ['First seen', dateTime(q.data.user.createdAt)], ['Last activity', dateTime(q.data.user.lastActivityAt)], ['Sessions', num(q.data.stats.sessions)], ['Generated images', num(q.data.stats.images)], ['AI cost (est.)', money(q.data.stats.cost)]]} />
          <div>
            <div className="mb-2 flex items-center justify-between">
              <p className="font-medium">Recent sessions</p>
              <Link to={`/generations?user=${id}`} className="text-[13px] text-accent hover:underline">All generations</Link>
            </div>
            {q.data.sessions.length === 0 ? <p className="text-ink-3">No sessions yet.</p> : (
              <ul className="divide-y divide-line rounded-lg border border-line">
                {q.data.sessions.map((s) => (
                  <li key={s.id}>
                    <Link to={`/generations/${s.id}`} className="flex items-center justify-between gap-2 px-3 py-2.5 text-[13px] hover:bg-sunken/60">
                      <span><span className="font-mono">{shortId(s.id)}</span> <span className="text-ink-3">· {dateTime(s.createdAt)}</span></span>
                      <StatusBadge status={s.status} />
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </Drawer>
  );
}

// =================================================================== limits

const limitsForm = z.object({
  maxInputsPerSession: z.coerce.number().int().min(1).max(200),
  maxAttachmentMb: z.coerce.number().min(0.1).max(20),
  maxActiveSessionsPerUser: z.coerce.number().int().min(1).max(10),
  maxPendingGenerationsPerUser: z.coerce.number().int().min(1).max(200),
  dailyGenerationQuota: z.coerce.number().int().min(0).max(10000),
  budgetEnabled: z.boolean(),
  dailyCostBudgetUsd: z.coerce.number().min(0).max(100000),
});
type LimitsForm = z.infer<typeof limitsForm>;

function LimitsTab({ canEdit }: { canEdit: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['limits'], queryFn: () => api.get<Limits>('/limits') });
  const form = useForm<LimitsForm>({ resolver: zodResolver(limitsForm) });
  useEffect(() => {
    if (q.data) form.reset({ ...q.data, maxAttachmentMb: Math.round((q.data.maxAttachmentBytes / 1024 / 1024) * 10) / 10, budgetEnabled: q.data.dailyCostBudgetUsd !== null, dailyCostBudgetUsd: q.data.dailyCostBudgetUsd ?? 5 });
  }, [q.data, form]);
  const save = useMutation({
    mutationFn: (v: LimitsForm) =>
      api.put('/limits', {
        maxInputsPerSession: v.maxInputsPerSession,
        maxAttachmentBytes: Math.round(v.maxAttachmentMb * 1024 * 1024),
        maxActiveSessionsPerUser: v.maxActiveSessionsPerUser,
        maxPendingGenerationsPerUser: v.maxPendingGenerationsPerUser,
        dailyGenerationQuota: v.dailyGenerationQuota,
        dailyCostBudgetUsd: v.budgetEnabled ? v.dailyCostBudgetUsd : null,
      }),
    onSuccess: () => { toast('good', 'Limits saved'); qc.invalidateQueries({ queryKey: ['limits'] }); },
    onError: (e) => toast('bad', errorText(e)),
  });
  if (q.isPending) return <Spinner />;
  if (q.isError) return <ErrorState error={q.error} retry={() => q.refetch()} />;
  const e = form.formState.errors;
  const budget = form.watch('budgetEnabled');

  return (
    <Card title="Per-user limits" description="Enforced by the backend. Users get a clear Telegram message when a limit is reached. Daily limits reset at 00:00 UTC." actions={canEdit && <Button size="sm" variant="primary" disabled={!form.formState.isDirty} loading={save.isPending} onClick={form.handleSubmit((v) => save.mutate(v))}>Save</Button>}>
      <form className="grid max-w-3xl gap-4 sm:grid-cols-2" onSubmit={form.handleSubmit((v) => save.mutate(v))}>
        <Field label="Max inputs per session" error={e.maxInputsPerSession?.message}><Input type="number" disabled={!canEdit} {...form.register('maxInputsPerSession')} /></Field>
        <Field label="Max attachment size (MB)" hint="Telegram bots can download at most 20 MB." error={e.maxAttachmentMb?.message}><Input type="number" step="0.1" disabled={!canEdit} {...form.register('maxAttachmentMb')} /></Field>
        <Field label="Max active sessions per user" hint="Sessions collecting or being processed." error={e.maxActiveSessionsPerUser?.message}><Input type="number" disabled={!canEdit} {...form.register('maxActiveSessionsPerUser')} /></Field>
        <Field label="Max pending generations per user" error={e.maxPendingGenerationsPerUser?.message}><Input type="number" disabled={!canEdit} {...form.register('maxPendingGenerationsPerUser')} /></Field>
        <Field label="Daily image quota per user" hint="0 = no daily quota." error={e.dailyGenerationQuota?.message}><Input type="number" disabled={!canEdit} {...form.register('dailyGenerationQuota')} /></Field>
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <label className="text-[13px] font-medium" htmlFor="budget">Daily cost budget per user (USD)</label>
            <Switch checked={!!budget} disabled={!canEdit} onChange={(v) => form.setValue('budgetEnabled', v, { shouldDirty: true })} label="Enable cost budget" />
          </div>
          <Input id="budget" type="number" step="0.01" disabled={!canEdit || !budget} {...form.register('dailyCostBudgetUsd')} />
          <p className="text-[12.5px] text-ink-3">Based on estimated costs. Optional.</p>
        </div>
      </form>
    </Card>
  );
}
