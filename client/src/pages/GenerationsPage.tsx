import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Images, Search } from 'lucide-react';
import { api, qs } from '../lib/api';
import { dateTime, duration, money, shortId } from '../lib/format';
import type { SessionListItem } from '../lib/types';
import { Card, EmptyState, ErrorState, Input, PageHeader, Pagination, Select, Spinner, StatusBadge } from '../components/ui';

const STATUS_FILTERS = [
  { value: '', label: 'All statuses' },
  { value: 'COLLECTING', label: 'Collecting' },
  { value: 'FINALIZING,ANALYZING,QUEUED,GENERATING', label: 'In progress' },
  { value: 'WAITING_FOR_CLARIFICATION', label: 'Needs answer' },
  { value: 'COMPLETED', label: 'Completed' },
  { value: 'PARTIALLY_COMPLETED', label: 'Partially completed' },
  { value: 'FAILED', label: 'Failed' },
  { value: 'CANCELLED', label: 'Cancelled' },
];

export function GenerationsPage() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const page = Number(params.get('page') ?? 1);
  const status = params.get('status') ?? '';
  const [search, setSearch] = useState(params.get('q') ?? '');
  const query = qs({ page, pageSize: 20, status, search: params.get('q') ?? '', telegramUserId: params.get('user') ?? '' });
  const q = useQuery({ queryKey: ['generations', query], queryFn: () => api.page<SessionListItem>(`/generations${query}`), placeholderData: keepPreviousData, refetchInterval: 15_000 });
  const set = (k: string, v: string) => setParams((p) => { if (v) p.set(k, v); else p.delete(k); if (k !== 'page') p.delete('page'); return p; });

  return (
    <>
      <PageHeader title="Generations" description="Every Telegram session with its inputs, analysis, jobs and results." />
      <div className="mb-4 flex flex-wrap gap-3">
        <form className="relative w-full max-w-xs" onSubmit={(e) => { e.preventDefault(); set('q', search.trim()); }}>
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-3" />
          <Input aria-label="Search by session id or user" placeholder="Session id or username" value={search} onChange={(e) => setSearch(e.target.value)} className="h-9 pl-9" />
        </form>
        <Select aria-label="Status" value={status} onChange={(e) => set('status', e.target.value)} className="h-9 w-auto">
          {STATUS_FILTERS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
        </Select>
        {params.get('user') && <button className="text-[13px] text-accent underline" onClick={() => set('user', '')}>Clear user filter</button>}
      </div>

      <Card padded={false}>
        {q.isPending ? (
          <Spinner />
        ) : q.isError ? (
          <ErrorState error={q.error} retry={() => q.refetch()} />
        ) : q.data.data.length === 0 ? (
          <EmptyState icon={<Images className="size-5" />} title="No sessions found">Sessions appear when Telegram users send /new.</EmptyState>
        ) : (
          <>
            <table className="hidden w-full text-[13px] md:table">
              <thead className="text-left text-ink-3">
                <tr className="border-b border-line">
                  <th className="px-4 py-2.5 font-medium">Session</th>
                  <th className="px-2 py-2.5 font-medium">User</th>
                  <th className="px-2 py-2.5 font-medium">Created</th>
                  <th className="px-2 py-2.5 font-medium">Status</th>
                  <th className="px-2 py-2.5 text-right font-medium">Inputs</th>
                  <th className="px-2 py-2.5 text-right font-medium">Images</th>
                  <th className="px-2 py-2.5 text-right font-medium">Duration</th>
                  <th className="px-4 py-2.5 text-right font-medium">Cost</th>
                </tr>
              </thead>
              <tbody>
                {q.data.data.map((s) => (
                  <tr key={s.id} className="cursor-pointer border-b border-line last:border-0 hover:bg-sunken/60" onClick={() => navigate(`/generations/${s.id}`)}>
                    <td className="px-4 py-2.5 font-mono text-[12.5px]"><Link to={`/generations/${s.id}`} onClick={(e) => e.stopPropagation()} className="hover:underline">{shortId(s.id)}</Link></td>
                    <td className="max-w-[180px] truncate px-2 py-2.5">{s.user ? (s.user.username ? `@${s.user.username}` : s.user.displayName) : '—'}</td>
                    <td className="whitespace-nowrap px-2 py-2.5 text-ink-2">{dateTime(s.createdAt)}</td>
                    <td className="px-2 py-2.5"><StatusBadge status={s.status} /></td>
                    <td className="px-2 py-2.5 text-right tabular-nums">{s.inputCount}</td>
                    <td className="px-2 py-2.5 text-right tabular-nums">{s.conceptCount ? `${s.completedImages} / ${s.conceptCount}` : '—'}</td>
                    <td className="px-2 py-2.5 text-right tabular-nums text-ink-2">{duration(s.durationMs)}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums">{money(s.cost)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <ul className="divide-y divide-line md:hidden">
              {q.data.data.map((s) => (
                <li key={s.id}>
                  <Link to={`/generations/${s.id}`} className="block px-4 py-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-[12.5px]">{shortId(s.id)}</span>
                      <StatusBadge status={s.status} />
                    </div>
                    <p className="mt-1 truncate text-[13px]">{s.user ? (s.user.username ? `@${s.user.username}` : s.user.displayName) : '—'}</p>
                    <p className="mt-0.5 text-[12.5px] text-ink-3">
                      {dateTime(s.createdAt)} · {s.inputCount} inputs · {s.completedImages}/{s.conceptCount} images · {money(s.cost)}
                    </p>
                  </Link>
                </li>
              ))}
            </ul>
            {q.data.meta && <Pagination page={q.data.meta.page} totalPages={q.data.meta.totalPages} onPage={(p) => set('page', String(p))} />}
          </>
        )}
      </Card>
    </>
  );
}
