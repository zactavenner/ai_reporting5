import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useIsFetching, useQuery, useQueryClient } from '@tanstack/react-query';
import { formatDistanceToNow } from 'date-fns';
import { ArrowLeft, Lock, RefreshCw } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ReviewDetail, statusTone } from '@/components/creative-desk/ReviewDetail';
import { Inspiration, Watchlist } from '@/components/creative-desk/Performance';
import { Requests } from '@/components/creative-desk/Requests';
import {
  DESK_KEY, DESK_REFRESH_MS, DESK_STATUSES, JOB_KINDS, STATUS_LABEL, DeskError, deskCall, deskRetry, isDeskAuthError,
  type DeskCall, type DeskJobKind, type DeskStatus,
} from '@/lib/creativeDesk';

const PAGE = 25;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TABS = ['reviews', 'requests', 'watchlist', 'inspiration'];

function Desk({ call }: { call: DeskCall }) {
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const tab = TABS.includes(params.get('tab') ?? '') ? params.get('tab')! : 'reviews';
  const status = (DESK_STATUSES as readonly string[]).includes(params.get('status') ?? '')
    ? (params.get('status') as DeskStatus) : 'pending';
  const client = UUID.test(params.get('client') ?? '') ? params.get('client')! : '';
  const page = Math.max(0, Number.parseInt(params.get('page') ?? '0', 10) || 0);
  const id = params.get('id') ?? '';
  const validId = UUID.test(id);
  const ask = (JOB_KINDS as readonly string[]).includes(params.get('ask') ?? '') ? (params.get('ask') as DeskJobKind) : 'refresh';
  const reference = params.get('ref') ?? '';

  const withParams = (changes: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    Object.entries(changes).forEach(([k, v]) => (v ? next.set(k, v) : next.delete(k)));
    return next;
  };
  const update = (changes: Record<string, string | null>) => setParams(withParams(changes), { replace: true });

  const overview = useQuery({
    queryKey: [DESK_KEY, 'overview'],
    queryFn: () => call('admin_overview'),
    refetchInterval: DESK_REFRESH_MS,
    retry: deskRetry,
  });
  const list = useQuery({
    queryKey: [DESK_KEY, 'list', status, client, page],
    queryFn: () => call('admin_list', { status, client_id: client || null, offset: page * PAGE, limit: PAGE }),
    refetchInterval: DESK_REFRESH_MS,
    placeholderData: keepPreviousData,
    retry: deskRetry,
  });
  const jobs = useQuery({
    queryKey: [DESK_KEY, 'jobs'],
    queryFn: () => call('admin_jobs'),
    // Faster while something is waiting or running.
    refetchInterval: (query) =>
      query.state.data?.jobs.some((j) => j.status === 'queued' || j.status === 'running') ? 5_000 : DESK_REFRESH_MS,
    retry: deskRetry,
  });
  const active = jobs.data?.jobs.filter((j) => j.status === 'queued' || j.status === 'running').length ?? 0;
  const fetching = useIsFetching({ queryKey: [DESK_KEY] }) > 0;

  const contact = overview.data?.last_contact_at;
  const recent = contact && Date.now() - Date.parse(contact) < 15 * 60_000;
  const snapshot = overview.data?.snapshot;
  const counts = list.data?.counts;
  const failed = overview.isError || list.isError || jobs.isError;

  const noReport = (
    <p className="rounded-2xl border border-border p-6 text-sm text-muted-foreground">
      {overview.isPending ? 'Loading…' : overview.data ? 'Your workstation has not sent a performance report yet.' : 'The report could not be loaded.'}
    </p>
  );

  return (
    <div className="min-h-screen bg-background">
      <div className="mx-auto max-w-7xl px-3 py-4 sm:px-6 sm:py-6">
        <header className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Button asChild variant="ghost" size="icon" className="h-11 w-11">
              <Link to="/" aria-label="Back to dashboard"><ArrowLeft className="h-4 w-4" /></Link>
            </Button>
            <div>
              <h1 className="font-display text-2xl font-semibold tracking-tight">Creative Desk</h1>
              <p className="text-xs text-muted-foreground">Private agency review</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <div className="flex items-center gap-2 rounded-full border border-border px-3 py-1.5 text-xs" role="status">
              <span className={`h-2 w-2 rounded-full ${recent ? 'bg-primary' : contact ? 'bg-warning' : 'bg-muted-foreground/40'}`} />
              {!overview.data ? 'Workstation status unavailable'
                : contact ? `Workstation ${recent ? 'online' : 'offline'} · seen ${formatDistanceToNow(new Date(contact), { addSuffix: true })}`
                  : 'Workstation has not connected yet'}
            </div>
            <Button variant="outline" size="icon" aria-label="Refresh" onClick={() => qc.invalidateQueries({ queryKey: [DESK_KEY] })}>
              <RefreshCw className={`h-4 w-4 ${fetching ? 'animate-spin' : ''}`} />
            </Button>
          </div>
        </header>

        {failed && (
          <p role="alert" className="mb-3 rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
            Couldn't refresh. Anything shown may be out of date.
          </p>
        )}

        <Tabs value={tab} onValueChange={(v) => update({ tab: v === 'reviews' ? null : v, id: null })}>
          <TabsList className="w-full sm:w-auto">
            <TabsTrigger value="reviews" className="flex-1 px-1.5 text-xs sm:flex-none sm:px-3 sm:text-sm">
              Reviews{counts?.pending ? ` · ${counts.pending}` : ''}
            </TabsTrigger>
            <TabsTrigger value="requests" className="flex-1 px-1.5 text-xs sm:flex-none sm:px-3 sm:text-sm">
              Requests{active ? ` · ${active}` : ''}
            </TabsTrigger>
            <TabsTrigger value="watchlist" className="flex-1 px-1.5 text-xs sm:flex-none sm:px-3 sm:text-sm">Watchlist</TabsTrigger>
            <TabsTrigger value="inspiration" className="flex-1 px-1.5 text-xs sm:flex-none sm:px-3 sm:text-sm">Inspiration</TabsTrigger>
          </TabsList>

          <TabsContent value="reviews" className="mt-4">
            <div className="grid items-start gap-4 lg:grid-cols-[340px_minmax(0,1fr)]">
              <div className={`space-y-3 ${id ? 'hidden lg:block' : ''}`}>
                <div role="group" aria-label="Review status" className="grid grid-cols-4 gap-1 rounded-xl bg-muted p-1">
                  {DESK_STATUSES.map((s) => (
                    <button
                      key={s}
                      type="button"
                      aria-pressed={status === s}
                      onClick={() => update({ status: s === 'pending' ? null : s, page: null, id: null })}
                      className={`rounded-lg px-1 py-1.5 text-xs font-medium transition-colors ${status === s ? 'bg-background shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}
                    >
                      {STATUS_LABEL[s]}
                      <span className="block tabular-nums">{counts ? counts[s] : '–'}</span>
                    </button>
                  ))}
                </div>
                <Select value={client || 'all'} onValueChange={(v) => update({ client: v === 'all' ? null : v, page: null, id: null })}>
                  <SelectTrigger className="h-9" aria-label="Client filter"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All clients</SelectItem>
                    {list.data?.clients.map((c) => <SelectItem key={c.client_id} value={c.client_id}>{c.client}</SelectItem>)}
                  </SelectContent>
                </Select>

                {list.isPending && <p className="p-4 text-sm text-muted-foreground">Loading reviews…</p>}
                {list.data && !list.data.items.length && (
                  <p className="rounded-2xl border border-border p-6 text-center text-sm text-muted-foreground">
                    No {STATUS_LABEL[status].toLowerCase()} creative reviews.
                  </p>
                )}
                <ul className="space-y-2">
                  {list.data?.items.map((p) => (
                    <li key={p.id}>
                      <Link
                        to={{ search: withParams({ id: p.id }).toString() }}
                        aria-current={p.id === id ? 'true' : undefined}
                        className={`block rounded-2xl border p-3 transition-colors ${p.id === id ? 'border-primary bg-primary/5' : 'border-border bg-card hover:border-primary/40'}`}
                      >
                        <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                          <span className="truncate font-semibold text-foreground">{p.client}</span>
                          <span className="shrink-0">v{p.version}</span>
                        </div>
                        <p className="mt-1 line-clamp-2 text-sm">{p.headline}</p>
                        <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                          <Badge variant="outline" className={statusTone[p.status]}>{STATUS_LABEL[p.status]}</Badge>
                          {p.hold && <Badge variant="outline" className="border-warning/50 bg-warning/10">On hold</Badge>}
                          <span>
                            {p.reviewed_at
                              ? `${p.reviewer} · ${formatDistanceToNow(new Date(p.reviewed_at), { addSuffix: true })}`
                              : formatDistanceToNow(new Date(p.submitted_at), { addSuffix: true })}
                          </span>
                        </div>
                      </Link>
                    </li>
                  ))}
                </ul>
                {list.data && (page > 0 || list.data.total > PAGE) && (
                  <div className="flex items-center justify-between text-xs text-muted-foreground">
                    <Button variant="outline" size="sm" disabled={page === 0} onClick={() => update({ page: String(page - 1) })}>Previous</Button>
                    <span>Page {page + 1} of {Math.max(1, Math.ceil(list.data.total / PAGE))}</span>
                    <Button variant="outline" size="sm" disabled={(page + 1) * PAGE >= list.data.total} onClick={() => update({ page: String(page + 1) })}>Next</Button>
                  </div>
                )}
              </div>

              <div className={id ? '' : 'hidden lg:block'}>
                {id && (
                  <Button variant="ghost" size="sm" className="mb-2 lg:hidden" onClick={() => update({ id: null })}>
                    <ArrowLeft className="mr-2 h-4 w-4" /> All reviews
                  </Button>
                )}
                {validId ? <ReviewDetail key={id} id={id} call={call} /> : (
                  <p className="rounded-2xl border border-dashed border-border p-12 text-center text-sm text-muted-foreground">
                    {id ? 'No proposal exists at this link.' : 'Choose one creative to review it.'}
                  </p>
                )}
              </div>
            </div>
          </TabsContent>

          <TabsContent value="requests" className="mt-4">
            <Requests
              call={call}
              jobs={jobs.data?.jobs}
              accounts={snapshot?.accounts ?? []}
              sources={snapshot?.sources ?? []}
              activeClientIds={overview.data?.active_client_ids ?? []}
              lastSeen={contact ?? null}
              online={!!recent}
              kind={ask}
              sourceId={reference}
              onChoose={update}
            />
          </TabsContent>

          <TabsContent value="watchlist" className="mt-4">
            {snapshot ? <Watchlist accounts={snapshot.accounts} asOf={snapshot.as_of} /> : noReport}
          </TabsContent>
          <TabsContent value="inspiration" className="mt-4">
            {snapshot ? <Inspiration sources={snapshot.sources} asOf={snapshot.as_of} /> : noReport}
          </TabsContent>
        </Tabs>
      </div>
    </div>
  );
}

export default function CreativeDeskPage() {
  const qc = useQueryClient();
  const [denied, setDenied] = useState<DeskError | null>(null);

  const call = useCallback<DeskCall>(async (action, params) => {
    try {
      return await deskCall(action, params);
    } catch (error) {
      if (isDeskAuthError(error)) setDenied(error as DeskError);
      throw error;
    }
  }, []);

  // Private data is dropped on any auth error and when the page is left (or the session ends).
  useEffect(() => {
    if (denied) qc.removeQueries({ queryKey: [DESK_KEY] });
  }, [denied, qc]);
  useEffect(() => () => qc.removeQueries({ queryKey: [DESK_KEY] }), [qc]);
  // Signing out (or in again) in another tab drops what this tab holds.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== null && e.key !== 'dashboard_session_token') return;
      if (!localStorage.getItem('dashboard_session_token')) setDenied(new DeskError(401, 'signed_out'));
      else qc.resetQueries({ queryKey: [DESK_KEY] });
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [qc]);

  if (!denied) return <Desk call={call} />;

  const signInAgain = () => {
    localStorage.removeItem('dashboard_session_token');
    localStorage.removeItem('dashboard_auth');
    window.location.reload();
  };
  return (
    <div className="flex min-h-screen items-center justify-center bg-background p-4">
      <div className="max-w-sm rounded-2xl border border-border bg-card p-6 text-center">
        <Lock className="mx-auto h-6 w-6 text-muted-foreground" />
        <h1 className="mt-3 text-lg font-semibold">{denied.status === 403 ? 'Approved reviewers only' : 'Please sign in again'}</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {denied.status === 403 ? 'Your account cannot open Creative Desk.' : 'Your dashboard session is no longer valid.'}
        </p>
        <div className="mt-4 flex justify-center gap-2">
          <Button onClick={signInAgain}>Sign in again</Button>
          <Button asChild variant="outline"><Link to="/">Dashboard</Link></Button>
        </div>
      </div>
    </div>
  );
}
