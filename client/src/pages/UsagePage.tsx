import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Activity } from 'lucide-react';
import { api, qs } from '../lib/api';
import { duration, money, num, pct } from '../lib/format';
import type { ConceptListItem, TelegramUser, UsageSummary } from '../lib/types';
import { Badge, Card, EmptyState, ErrorState, Input, Notice, PageHeader, Segmented, Select, Spinner } from '../components/ui';

type Range = 'today' | '7d' | '30d' | 'custom';

const GOOD = '#0ca30c';
const BAD = '#d03b3b';
const NEUTRAL = '#c4c3bd';
const SERIES_1 = '#2a78d6';
const AXIS = { fontSize: 12, fill: '#8b8a84' };

function Kpi({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-xl border border-line bg-surface px-4 py-3.5">
      <p className="text-[12.5px] text-ink-3">{label}</p>
      <p className="mt-1 text-[22px] font-bold tabular-nums tracking-tight">{value}</p>
      {hint && <p className="mt-0.5 text-[12px] text-ink-3">{hint}</p>}
    </div>
  );
}

function tickFor(bucket: 'hour' | 'day') {
  return (t: string) => {
    const d = new Date(t);
    return bucket === 'hour' ? d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  };
}

function ChartTooltip({ active, payload, label, format, bucket }: { active?: boolean; payload?: Array<{ name: string; value: number; color: string }>; label?: string; format: (n: number) => string; bucket: 'hour' | 'day' }) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-lg border border-line bg-surface px-3 py-2 text-[12.5px] shadow-[0_4px_16px_rgba(0,0,0,0.06)]">
      <p className="mb-1 font-medium">{label ? new Date(label).toLocaleString(undefined, bucket === 'hour' ? { hour: '2-digit', minute: '2-digit', month: 'short', day: 'numeric' } : { dateStyle: 'medium' }) : ''}</p>
      {payload.map((p) => (
        <p key={p.name} className="flex items-center gap-2 text-ink-2">
          <span className="inline-block size-2.5 rounded-sm" style={{ background: p.color }} />
          {p.name}: <span className="font-medium tabular-nums text-ink">{format(p.value)}</span>
        </p>
      ))}
    </div>
  );
}

export function UsagePage() {
  const [range, setRange] = useState<Range>('7d');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [model, setModel] = useState('');
  const [conceptId, setConceptId] = useState('');
  const [userId, setUserId] = useState('');

  const customReady = range !== 'custom' || (from && to);
  const query = qs({
    range,
    from: range === 'custom' && from ? new Date(from).toISOString() : undefined,
    to: range === 'custom' && to ? new Date(`${to}T23:59:59`).toISOString() : undefined,
    model,
    conceptId,
    telegramUserId: userId,
  });
  const usage = useQuery({ queryKey: ['usage', query], queryFn: () => api.get<UsageSummary>(`/usage${query}`), enabled: !!customReady, refetchInterval: 60_000 });
  const filters = useQuery({ queryKey: ['usage-filters'], queryFn: () => api.get<{ models: string[] }>('/usage/filters') });
  const concepts = useQuery({ queryKey: ['concepts', 'all'], queryFn: () => api.get<ConceptListItem[]>('/concepts?includeArchived=1') });
  const users = useQuery({ queryKey: ['users', 'filter'], queryFn: () => api.page<TelegramUser>('/users?pageSize=100') });

  const d = usage.data;
  const unpriced = d?.costSources.find((c) => c.source === 'unpriced')?.calls ?? 0;
  const tick = useMemo(() => tickFor(d?.range.bucket ?? 'day'), [d?.range.bucket]);
  const hasData = !!d && (d.kpis.attemptedImages > 0 || d.kpis.sessions > 0 || d.byModel.length > 0);

  return (
    <>
      <PageHeader title="Usage" description="Generation volume, AI consumption, reliability and cost — computed from recorded sessions, jobs and usage events." />

      <div className="mb-5 flex flex-wrap items-end gap-3">
        <Segmented<Range>
          label="Date range"
          value={range}
          onChange={setRange}
          options={[
            { value: 'today', label: 'Today' },
            { value: '7d', label: '7 days' },
            { value: '30d', label: '30 days' },
            { value: 'custom', label: 'Custom' },
          ]}
        />
        {range === 'custom' && (
          <div className="flex items-center gap-2">
            <Input type="date" aria-label="From" value={from} onChange={(e) => setFrom(e.target.value)} className="h-9 w-[150px]" />
            <span className="text-ink-3">–</span>
            <Input type="date" aria-label="To" value={to} onChange={(e) => setTo(e.target.value)} className="h-9 w-[150px]" />
          </div>
        )}
        <Select aria-label="Model" value={model} onChange={(e) => setModel(e.target.value)} className="h-9 w-auto min-w-[150px]">
          <option value="">All models</option>
          {filters.data?.models.map((m) => <option key={m}>{m}</option>)}
        </Select>
        <Select aria-label="Concept" value={conceptId} onChange={(e) => setConceptId(e.target.value)} className="h-9 w-auto min-w-[150px]">
          <option value="">All concepts</option>
          {concepts.data?.map((c) => <option key={c.id} value={c.id}>{c.name}{c.archived ? ' (archived)' : ''}</option>)}
        </Select>
        <Select aria-label="Telegram user" value={userId} onChange={(e) => setUserId(e.target.value)} className="h-9 w-auto min-w-[150px]">
          <option value="">All users</option>
          {users.data?.data.map((u) => <option key={u.id} value={u.id}>{u.username ? `@${u.username}` : u.displayName}</option>)}
        </Select>
      </div>

      {!customReady ? (
        <Notice>Choose a start and end date.</Notice>
      ) : usage.isPending ? (
        <Spinner />
      ) : usage.isError ? (
        <ErrorState error={usage.error} retry={() => usage.refetch()} />
      ) : !hasData ? (
        <Card>
          <EmptyState icon={<Activity className="size-5" />} title="No activity in this period">
            Usage appears here once Telegram users complete sessions or administrators run concept tests.
          </EmptyState>
        </Card>
      ) : (
        <div className="space-y-5">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
            <Kpi label="Generation sessions" value={num(d.kpis.sessions)} />
            <Kpi label="Attempted images" value={num(d.kpis.attemptedImages)} />
            <Kpi label="Generated images" value={num(d.kpis.succeededImages)} />
            <Kpi label="Failed jobs" value={num(d.kpis.failedJobs)} />
            <Kpi label="Success rate" value={pct(d.kpis.successRate)} hint="of finished jobs" />
            <Kpi label="Total AI cost" value={money(d.kpis.totalCost, 2)} hint={d.kpis.testCost > 0 ? `+ ${money(d.kpis.testCost)} in admin tests` : 'estimated'} />
            <Kpi label="Avg. cost / image" value={money(d.kpis.avgCostPerImage)} />
            <Kpi label="Avg. cost / session" value={money(d.kpis.avgCostPerSession)} />
            <Kpi label="Active Telegram users" value={num(d.kpis.activeUsers)} />
            <Kpi label="Avg. processing time" value={duration(d.kpis.avgProcessingMs)} hint="from /done to final image" />
          </div>

          <Notice tone={unpriced > 0 ? 'warn' : 'neutral'}>
            Costs are <strong>local estimates</strong> from the pricing configured in AI Control (providers report token usage, not charges).
            {unpriced > 0 && ` ${unpriced} call(s) have no pricing configured and are counted as $0.`}
            {d.byModel.some((m) => m.isMock) && ' Some usage comes from the development mock provider.'}
          </Notice>

          <div className="grid gap-5 xl:grid-cols-2">
            <Card title="Generation volume" description="Image jobs by outcome">
              <div className="h-64">
                <ResponsiveContainer>
                  <BarChart data={d.series} barCategoryGap="25%">
                    <CartesianGrid vertical={false} stroke="#efeeea" />
                    <XAxis dataKey="t" tickFormatter={tick} tick={AXIS} axisLine={false} tickLine={false} minTickGap={16} />
                    <YAxis allowDecimals={false} tick={AXIS} axisLine={false} tickLine={false} width={36} />
                    <Tooltip cursor={{ fill: '#f1f0ed' }} content={<ChartTooltip format={num} bucket={d.range.bucket} />} />
                    <Legend iconType="square" iconSize={10} wrapperStyle={{ fontSize: 12.5 }} />
                    <Bar dataKey="succeeded" name="Succeeded" stackId="a" fill={GOOD} stroke="#fff" strokeWidth={1} />
                    <Bar dataKey="failed" name="Failed" stackId="a" fill={BAD} stroke="#fff" strokeWidth={1} />
                    <Bar dataKey="other" name="In progress" stackId="a" fill={NEUTRAL} stroke="#fff" strokeWidth={1} radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </Card>
            <Card title="AI cost" description="Estimated cost of all AI operations">
              <div className="h-64">
                <ResponsiveContainer>
                  <LineChart data={d.series}>
                    <CartesianGrid vertical={false} stroke="#efeeea" />
                    <XAxis dataKey="t" tickFormatter={tick} tick={AXIS} axisLine={false} tickLine={false} minTickGap={16} />
                    <YAxis tickFormatter={(v: number) => `$${v}`} tick={AXIS} axisLine={false} tickLine={false} width={48} />
                    <Tooltip content={<ChartTooltip format={(n) => money(n)} bucket={d.range.bucket} />} />
                    <Line type="monotone" dataKey="cost" name="Cost" stroke={SERIES_1} strokeWidth={2} dot={false} activeDot={{ r: 4, strokeWidth: 2, stroke: '#fff' }} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </Card>
          </div>

          <div className="grid gap-5 xl:grid-cols-2">
            <Card title="Usage by model" padded={false}>
              <div className="h-48 px-2 pt-3">
                <ResponsiveContainer>
                  <BarChart data={d.byModel} layout="vertical" margin={{ left: 8, right: 16 }}>
                    <XAxis type="number" tickFormatter={(v: number) => `$${v}`} tick={AXIS} axisLine={false} tickLine={false} />
                    <YAxis type="category" dataKey="model" tick={AXIS} axisLine={false} tickLine={false} width={140} />
                    <Tooltip cursor={{ fill: '#f1f0ed' }} formatter={(v: number) => money(v)} />
                    <Bar dataKey="cost" name="Cost" fill={SERIES_1} radius={[0, 4, 4, 0]} barSize={14} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-[13px]">
                  <thead className="text-left text-ink-3">
                    <tr className="border-y border-line">
                      <th className="px-4 py-2 font-medium">Model</th>
                      <th className="px-2 py-2 text-right font-medium">Calls</th>
                      <th className="px-2 py-2 text-right font-medium">Failed</th>
                      <th className="px-2 py-2 text-right font-medium">Tokens in / out</th>
                      <th className="px-4 py-2 text-right font-medium">Cost</th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.byModel.map((m) => (
                      <tr key={`${m.provider}-${m.model}`} className="border-b border-line last:border-0">
                        <td className="px-4 py-2">
                          {m.model} {m.isMock && <Badge tone="warn">mock</Badge>}
                        </td>
                        <td className="px-2 py-2 text-right tabular-nums">{num(m.calls)}</td>
                        <td className="px-2 py-2 text-right tabular-nums">{num(m.failures)}</td>
                        <td className="px-2 py-2 text-right tabular-nums">
                          {num(m.inputTokens)} / {num(m.outputTokens)}
                        </td>
                        <td className="px-4 py-2 text-right tabular-nums">{money(m.cost)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>

            <Card title="Usage by concept" padded={false}>
              {d.byConcept.length === 0 ? (
                <EmptyState title="No concept jobs in this period" />
              ) : (
                <>
                  <div className="h-48 px-2 pt-3">
                    <ResponsiveContainer>
                      <BarChart data={d.byConcept} layout="vertical" margin={{ left: 8, right: 16 }}>
                        <XAxis type="number" allowDecimals={false} tick={AXIS} axisLine={false} tickLine={false} />
                        <YAxis type="category" dataKey="name" tick={AXIS} axisLine={false} tickLine={false} width={140} />
                        <Tooltip cursor={{ fill: '#f1f0ed' }} />
                        <Legend iconType="square" iconSize={10} wrapperStyle={{ fontSize: 12.5 }} />
                        <Bar dataKey="succeeded" name="Succeeded" stackId="c" fill={GOOD} stroke="#fff" strokeWidth={1} barSize={14} />
                        <Bar dataKey="failed" name="Failed" stackId="c" fill={BAD} stroke="#fff" strokeWidth={1} radius={[0, 4, 4, 0]} barSize={14} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-[13px]">
                      <thead className="text-left text-ink-3">
                        <tr className="border-y border-line">
                          <th className="px-4 py-2 font-medium">Concept</th>
                          <th className="px-2 py-2 text-right font-medium">Attempted</th>
                          <th className="px-2 py-2 text-right font-medium">Succeeded</th>
                          <th className="px-2 py-2 text-right font-medium">Failed</th>
                          <th className="px-4 py-2 text-right font-medium">Cost</th>
                        </tr>
                      </thead>
                      <tbody>
                        {d.byConcept.map((c) => (
                          <tr key={c.conceptId} className="border-b border-line last:border-0">
                            <td className="px-4 py-2">{c.name}</td>
                            <td className="px-2 py-2 text-right tabular-nums">{num(c.attempted)}</td>
                            <td className="px-2 py-2 text-right tabular-nums">{num(c.succeeded)}</td>
                            <td className="px-2 py-2 text-right tabular-nums">{num(c.failed)}</td>
                            <td className="px-4 py-2 text-right tabular-nums">{money(c.cost)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </Card>
          </div>

          <Card title="Successful vs. failed" description="All image jobs created in this period">
            <OutcomeBar o={d.outcomes} />
            <div className="mt-4 grid gap-3 sm:grid-cols-3">
              {d.costBreakdown.map((c) => (
                <div key={c.operation} className="rounded-lg bg-sunken px-3 py-2.5 text-[13px]">
                  <p className="text-ink-3">{c.operation.replace(/_/g, ' ')}</p>
                  <p className="font-semibold tabular-nums">
                    {money(c.cost)} <span className="font-normal text-ink-3">· {num(c.calls)} calls</span>
                  </p>
                </div>
              ))}
            </div>
          </Card>
        </div>
      )}
    </>
  );
}

function OutcomeBar({ o }: { o: UsageSummary['outcomes'] }) {
  const total = o.succeeded + o.failed + o.pending + o.cancelled;
  if (total === 0) return <p className="text-ink-3">No jobs.</p>;
  const parts = [
    { label: 'Succeeded', n: o.succeeded, color: GOOD },
    { label: 'Failed', n: o.failed, color: BAD },
    { label: 'In progress', n: o.pending, color: NEUTRAL },
    { label: 'Cancelled', n: o.cancelled, color: '#e3e2dd' },
  ].filter((p) => p.n > 0);
  return (
    <div>
      <div className="flex h-3 w-full gap-[2px] overflow-hidden rounded-full" role="img" aria-label={parts.map((p) => `${p.label} ${p.n}`).join(', ')}>
        {parts.map((p) => (
          <div key={p.label} title={`${p.label}: ${p.n}`} style={{ width: `${(p.n / total) * 100}%`, background: p.color }} />
        ))}
      </div>
      <div className="mt-2 flex flex-wrap gap-4 text-[13px]">
        {parts.map((p) => (
          <span key={p.label} className="flex items-center gap-1.5 text-ink-2">
            <span className="inline-block size-2.5 rounded-sm" style={{ background: p.color }} />
            {p.label} <span className="font-semibold tabular-nums text-ink">{num(p.n)}</span>
            <span className="text-ink-3">({pct(p.n / total)})</span>
          </span>
        ))}
      </div>
    </div>
  );
}
