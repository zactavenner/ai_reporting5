import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { formatDistanceToNow } from 'date-fns';
import { toast } from 'sonner';
import { ArrowRight, Loader2, Send } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  DESK_KEY, DRAFT_FORMATS, JOB_KINDS, JOB_LABEL, JOB_STATUS_LABEL, MAX_OUTSTANDING_JOBS, RESEARCH_TOPICS, DeskError,
  isAllowedSourceUrl, type DeskAccount, type DeskCall, type DeskDraftFormat, type DeskJob, type DeskJobKind,
  type DeskJobStatus, type DeskSource,
} from '@/lib/creativeDesk';
import { stamp } from './ReviewDetail';

const HELP: Record<DeskJobKind, string> = {
  refresh: 'Refresh the account numbers.',
  cycle: 'Refresh data and send new eligible concepts here for review. Nothing is spent.',
  paid: 'Search public ads on one topic.',
  organic: 'Search public posts on one topic.',
  draft: 'One new draft for a client, sent here for review.',
};

const ERRORS: Record<string, string> = {
  queue_full: `${MAX_OUTSTANDING_JOBS} requests are already waiting or running. Wait for one to finish.`,
  cooldown: 'That request just finished. Try again in a minute.',
  client_not_active: 'This client is not active, so a draft cannot be requested.',
  unknown_client: 'The latest report changed. Choose the client again.',
  unknown_source: 'The latest report changed. Choose the reference again.',
  no_snapshot: 'The workstation has not sent a report yet.',
};

const tone: Record<DeskJobStatus, string> = {
  queued: 'border-border bg-secondary text-secondary-foreground',
  running: 'border-warning/40 bg-warning/10 text-foreground',
  completed: 'border-primary/30 bg-primary/10 text-primary',
  failed: 'border-destructive/30 bg-destructive/10 text-destructive',
};

const FORMAT_LABEL: Record<DeskDraftFormat, string> = {
  square: 'Square (1:1)',
  portrait: 'Feed portrait (4:5)',
  story: 'Stories / Reels (1080 × 1920)',
};

const jobContext = (j: DeskJob) =>
  j.kind === 'draft'
    ? [j.client, j.format && FORMAT_LABEL[j.format], j.source_id && `Reference: ${j.source_title || j.source_id}`]
      .filter(Boolean).join(' · ')
    : j.topic ? `Topic: ${j.topic}` : '';

interface Props {
  call: DeskCall;
  jobs: DeskJob[] | undefined;
  accounts: DeskAccount[];
  sources: DeskSource[];
  activeClientIds: string[];
  /** Null until the workstation has connected once. */
  lastSeen: string | null;
  online: boolean;
  kind: DeskJobKind;
  sourceId: string;
  onChoose: (changes: { ask?: string | null; ref?: string | null }) => void;
}

export function Requests({
  call, jobs, accounts, sources, activeClientIds, lastSeen, online, kind, sourceId, onChoose,
}: Props) {
  const qc = useQueryClient();
  const [topic, setTopic] = useState('');
  const [client, setClient] = useState('');
  const [format, setFormat] = useState<DeskDraftFormat>('square');

  const clients = [...new Map(accounts.map((a) => [a.client_id, a.name]))].sort((a, b) => a[1].localeCompare(b[1]));
  const usable = sources.filter((s) => isAllowedSourceUrl(s.url));
  const source = usable.find((s) => s.id === sourceId);
  const clientOk = clients.some(([id]) => id === client) && activeClientIds.includes(client);
  const research = kind === 'paid' || kind === 'organic';
  const ready = kind === 'draft' ? clientOk : research ? !!topic : true;

  const enqueue = useMutation({
    mutationFn: () =>
      call('admin_enqueue', {
        kind,
        ...(research ? { topic } : {}),
        ...(kind === 'draft' ? { client_id: client, format, source_id: source?.id ?? null } : {}),
      }),
    onSuccess: ({ duplicate }) =>
      toast.success(duplicate ? 'That request is already in the queue' : 'Added to the queue'),
    onError: (error: DeskError) => toast.error(ERRORS[error.message] ?? 'The request was not added. Try again.'),
    onSettled: () => qc.invalidateQueries({ queryKey: [DESK_KEY, 'jobs'] }),
  });

  return (
    <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,420px)_minmax(0,1fr)]">
      <form
        aria-label="New request"
        className="space-y-3 rounded-2xl border border-border bg-card p-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready && !enqueue.isPending) enqueue.mutate();
        }}
      >
        <h2 className="text-sm font-semibold">Ask the workstation</h2>
        <RadioGroup value={kind} onValueChange={(v) => onChoose({ ask: v })} aria-label="Request type" className="gap-1.5">
          {JOB_KINDS.map((k) => (
            <label
              key={k}
              className={`flex cursor-pointer items-start gap-3 rounded-xl border p-2.5 ${kind === k ? 'border-primary bg-primary/5' : 'border-border'}`}
            >
              <RadioGroupItem value={k} aria-label={JOB_LABEL[k]} className="mt-0.5" />
              <span>
                <span className="block text-sm font-medium">{JOB_LABEL[k]}</span>
                <span className="block text-xs text-muted-foreground">{HELP[k]}</span>
              </span>
            </label>
          ))}
        </RadioGroup>

        {research && (
          <Select value={topic} onValueChange={setTopic}>
            <SelectTrigger aria-label="Topic"><SelectValue placeholder="Choose a topic" /></SelectTrigger>
            <SelectContent>
              {RESEARCH_TOPICS.map((t) => <SelectItem key={t} value={t}>{t}</SelectItem>)}
            </SelectContent>
          </Select>
        )}

        {kind === 'draft' && (
          <div className="space-y-2">
            {!clients.length && <p className="text-xs text-muted-foreground">Drafts need a performance report from the workstation first.</p>}
            <Select value={client} onValueChange={setClient}>
              <SelectTrigger aria-label="Client"><SelectValue placeholder="Choose a client" /></SelectTrigger>
              <SelectContent>
                {clients.map(([id, name]) => (
                  <SelectItem key={id} value={id} disabled={!activeClientIds.includes(id)}>
                    {name}{activeClientIds.includes(id) ? '' : ' (not active)'}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={source?.id ?? 'none'} onValueChange={(v) => onChoose({ ref: v === 'none' ? null : v })}>
              <SelectTrigger aria-label="Public reference" className="[&>span]:truncate"><SelectValue /></SelectTrigger>
              <SelectContent className="max-w-[90vw]">
                <SelectItem value="none">No public reference</SelectItem>
                {usable.map((s) => (
                  <SelectItem key={s.id} value={s.id}>
                    {s.kind === 'paid' ? 'Ad' : 'Post'}: {s.title.length > 60 ? `${s.title.slice(0, 60)}…` : s.title}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <RadioGroup value={format} onValueChange={(v) => setFormat(v as DeskDraftFormat)} aria-label="Shape" className="gap-2">
              {DRAFT_FORMATS.map((f) => (
                <label key={f} className={`flex cursor-pointer items-center gap-2 rounded-xl border p-2.5 text-sm ${format === f ? 'border-primary bg-primary/5' : 'border-border'}`}>
                  <RadioGroupItem value={f} aria-label={FORMAT_LABEL[f]} /> {FORMAT_LABEL[f]}
                </label>
              ))}
            </RadioGroup>
          </div>
        )}

        <Button type="submit" className="h-11 w-full" disabled={!ready || enqueue.isPending}>
          {enqueue.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Send className="mr-2 h-4 w-4" />}
          Add to queue
        </Button>
        <p className="text-xs leading-relaxed text-muted-foreground">
          Your team must verify every claim before approving. Only the owner's workstation can arm an exact media plan.
          Nothing in this queue launches ads.
        </p>
      </form>

      <section aria-label="Requests" className="space-y-2">
        {/* The header shows "online"; only say more when requests may sit unanswered. */}
        {!online && (
          <p className="rounded-xl border border-warning/50 bg-warning/10 px-3 py-2 text-xs">
            {lastSeen
              ? `Workstation offline · last seen ${formatDistanceToNow(new Date(lastSeen), { addSuffix: true })}.`
              : 'The workstation has not connected yet.'}
            {' '}Queued requests expire after 60 minutes.
          </p>
        )}
        {!jobs && <p className="rounded-2xl border border-border p-6 text-sm text-muted-foreground">Loading requests…</p>}
        {jobs && !jobs.length && <p className="rounded-2xl border border-border p-6 text-center text-sm text-muted-foreground">No requests yet.</p>}
        <ol className="divide-y divide-border rounded-2xl border border-border bg-card empty:hidden">
          {jobs?.map((j) => (
            <li key={j.id} className="space-y-1 p-3 text-sm">
              <div className="flex items-start justify-between gap-2">
                <p className="font-medium">{JOB_LABEL[j.kind]}</p>
                <Badge variant="outline" className={`shrink-0 ${tone[j.status]}`}>{JOB_STATUS_LABEL[j.status]}</Badge>
              </div>
              {jobContext(j) && <p className="break-words text-xs">{jobContext(j)}</p>}
              <p className="text-xs text-muted-foreground">
                Asked by {j.requested_by} · {stamp(j.requested_at)}
                {j.finished_at ? ` · finished ${stamp(j.finished_at)}` : j.claimed_at ? ` · started ${stamp(j.claimed_at)}` : ''}
              </p>
              {j.detail && <p className="whitespace-pre-wrap break-words text-muted-foreground">{j.detail}</p>}
              {j.proposal_id && (
                <Link to={{ search: `id=${j.proposal_id}` }} className="inline-flex items-center gap-1 font-medium text-primary underline-offset-2 hover:underline">
                  Open proposal <ArrowRight className="h-3 w-3" />
                </Link>
              )}
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
