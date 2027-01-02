import { useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { format } from 'date-fns';
import { toast } from 'sonner';
import { Check, ExternalLink, Link2, Loader2, PauseCircle, Pencil, ShieldAlert, X } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import {
  DESK_KEY, DESK_REFRESH_MS, LIFECYCLE_LABEL, STATUS_LABEL, DeskError, deskRetry, isAllowedSourceUrl, launchType,
  lifecycleStage, needsSpendAck, type DeskCall, type DeskDecision, type DeskDetail, type DeskEvent, type DeskStatus,
} from '@/lib/creativeDesk';

export const statusTone: Record<DeskStatus, string> = {
  pending: 'border-border bg-secondary text-secondary-foreground',
  approved: 'border-primary/30 bg-primary/10 text-primary',
  changes: 'border-warning/40 bg-warning/10 text-foreground',
  rejected: 'border-destructive/30 bg-destructive/10 text-destructive',
};

export const stamp = (iso: string | null) => (iso ? format(new Date(iso), 'MMM d, yyyy · h:mm a') : '—');

const DECISION_ERRORS: Record<string, string> = {
  already_decided: 'This version was already decided. The latest decision is shown.',
  on_hold: 'This creative is on hold and cannot be approved.',
  digest_conflict: 'The version on screen no longer matches. Reopen it and review again.',
  media_plan_ack_required: 'Tick the spend acknowledgement to approve this version.',
  release_code_required: 'Enter the private release code to approve this media plan.',
  release_code_wrong: "That release code doesn't match. Check it and try again.",
  release_code_expired: 'The release code has expired. Ask the owner to send a new plan version.',
  release_unavailable: 'No release code is registered for you on this version.',
};

const LAUNCH = {
  concept: {
    title: 'Concept only',
    text: 'Approving records your creative review. It does not launch anything or authorize spend.',
    tone: 'border-border bg-secondary/60',
  },
  media_plan: {
    title: 'Conditional launch — media plan',
    text: "If the owner's workstation has armed this exact plan for release, approval may immediately use the existing ad set budget after fresh checks succeed. Only the workstation can arm a plan.",
    tone: 'border-warning/60 bg-warning/10',
  },
  unstated: {
    title: 'Launch type not stated',
    text: 'The workstation did not mark this as review only or as a media plan, so it cannot be approved. You can request changes or reject it.',
    tone: 'border-warning/60 bg-warning/10',
  },
};

function eventTitle(e: DeskEvent) {
  if (e.kind === 'submitted') return 'Submitted for review';
  if (e.kind === 'decision') return e.stage === 'changes' ? 'Changes requested' : STATUS_LABEL[e.stage as DeskStatus] ?? e.stage;
  const stage = lifecycleStage(e.stage);
  if (stage) return LIFECYCLE_LABEL[stage];
  return `Workstation update: ${e.stage}`;
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="border-b border-border/60 py-3 last:border-0">
      <dt className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{label}</dt>
      <dd className="mt-1 whitespace-pre-wrap break-words text-sm leading-relaxed">{children}</dd>
    </div>
  );
}

const orDash = (v: string) => v || <span className="text-muted-foreground">Not provided</span>;

function DecisionPanel({ item, call, imageReady }: { item: DeskDetail; call: DeskCall; imageReady: boolean }) {
  const qc = useQueryClient();
  const [reviewed, setReviewed] = useState(false);
  const [spendAck, setSpendAck] = useState(false);
  const spends = needsSpendAck(item.scope);
  const plan = launchType(item.scope) === 'media_plan';
  // Held only in this panel until the final request; never saved or cached.
  const [code, setCode] = useState('');
  const [note, setNote] = useState('');
  const decide = useMutation({
    mutationFn: (decision: DeskDecision) =>
      call('admin_decide', {
        id: item.id, digest: item.digest, decision, note: note.trim(),
        media_plan_ack: decision === 'approved' && spends && spendAck,
        ...(decision === 'approved' && plan ? { release_code: code.trim() } : {}),
      }),
    onSuccess: (_, decision) => toast.success(decision === 'approved' ? 'Creative approved' : decision === 'changes' ? 'Changes requested' : 'Creative rejected'),
    onError: (error: DeskError) => toast.error(DECISION_ERRORS[error.message] ?? 'The decision was not saved. Try again.'),
    onSettled: () => {
      setCode('');
      return qc.invalidateQueries({ queryKey: [DESK_KEY] });
    },
  });
  const busy = decide.isPending;
  const noted = note.trim().length > 0;

  return (
    <section aria-label="Your decision" className="rounded-2xl border border-border bg-card p-4">
      <label className="flex cursor-pointer items-start gap-3 text-sm">
        <Checkbox className="mt-0.5" checked={reviewed} disabled={!imageReady} onCheckedChange={(v) => setReviewed(v === true)} />
        <span>
          I reviewed <strong>version {item.version}</strong> for {item.client}: the image, all text and the disclosure.
        </span>
      </label>
      {plan && (
        <label className="mt-3 flex cursor-pointer items-start gap-3 rounded-xl border border-warning/60 bg-warning/10 p-3 text-sm">
          <Checkbox className="mt-0.5" checked={spendAck} disabled={!imageReady} onCheckedChange={(v) => setSpendAck(v === true)} />
          <span>
            <strong>Media plan:</strong> I understand approval may immediately spend the existing ad set budget, once the
            workstation's fresh checks succeed.
          </span>
        </label>
      )}
      {plan && (
        <div className="mt-3">
          <label htmlFor="release-code" className="text-sm font-medium">Private release code</label>
          <Input
            id="release-code" type="password" autoComplete="off" spellCheck={false} data-1p-ignore data-lpignore="true"
            className="mt-1 h-11 bg-background font-mono" maxLength={60} value={code} disabled={!imageReady}
            onChange={(e) => setCode(e.target.value)}
          />
          <p className="mt-1 text-xs text-muted-foreground">
            The owner sees it on the Mac after verifying the plan and gives it to you privately. Only needed to approve.
          </p>
        </div>
      )}
      <Textarea
        className="mt-3 min-h-[72px] bg-background"
        placeholder="Note — required to request changes or reject"
        aria-label="Review note"
        maxLength={2000}
        value={note}
        onChange={(e) => setNote(e.target.value)}
      />
      <div className="mt-3 flex flex-col gap-2 sm:flex-row">
        <Button className="h-11 flex-1" disabled={busy || !reviewed || (spends && (!plan || !spendAck || !code.trim())) || !imageReady || !!item.hold} onClick={() => decide.mutate('approved')}>
          {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Check className="mr-2 h-4 w-4" />}
          Approve this version
        </Button>
        <Button variant="outline" className="h-11" disabled={busy || !noted} onClick={() => decide.mutate('changes')}>
          <Pencil className="mr-2 h-4 w-4" /> Request changes
        </Button>
        <Button variant="outline" className="h-11 text-destructive hover:text-destructive" disabled={busy || !noted} onClick={() => decide.mutate('rejected')}>
          <X className="mr-2 h-4 w-4" /> Reject
        </Button>
      </div>
      <p className="mt-2 text-xs text-muted-foreground">Decisions are final for this version.</p>
    </section>
  );
}

export function ReviewDetail({ id, call }: { id: string; call: DeskCall }) {
  const [loadedImage, setLoadedImage] = useState('');
  const detail = useQuery({
    queryKey: [DESK_KEY, 'detail', id],
    queryFn: () => call('admin_detail', { id }),
    refetchInterval: DESK_REFRESH_MS,
    retry: deskRetry,
  });
  const digest = detail.data?.item.digest;
  const preview = useQuery({
    queryKey: [DESK_KEY, 'preview', id, digest],
    queryFn: () => call('admin_preview', { id, digest }),
    enabled: !!digest,
    staleTime: Infinity,
    gcTime: 0, // the private image is dropped as soon as it is not on screen
    retry: deskRetry,
  });

  if (!detail.data) {
    if (detail.isError) {
      const missing = (detail.error as DeskError).status === 404;
      return (
        <div className="rounded-2xl border border-border p-8 text-center text-sm text-muted-foreground">
          {missing ? 'No proposal exists at this link.' : 'This proposal could not be loaded.'}
          {!missing && <Button variant="outline" size="sm" className="ml-3" onClick={() => detail.refetch()}>Retry</Button>}
        </div>
      );
    }
    return <div className="flex justify-center p-16"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" aria-label="Loading proposal" /></div>;
  }

  const { item, events } = detail.data;
  const image = preview.data?.preview;
  const version = `${item.id}:${item.digest}`;
  const launch = LAUNCH[launchType(item.scope)];
  // Events are newest first. A release summary appears only once something was released;
  // a media check alone is not a release.
  const receipts = events.flatMap((e) => {
    const stage = e.kind === 'receipt' ? lifecycleStage(e.stage) : null;
    return stage && stage !== 'media_check' ? [{ stage, at: e.created_at }] : [];
  });
  const accepted = receipts.find((r) => r.stage === 'meta_accepted');
  // Whichever is newer wins: a stop after delivery means it is no longer running.
  const delivery = receipts.find((r) => r.stage === 'delivering' || r.stage === 'stopped');

  return (
    <article className="space-y-4" aria-label={`Proposal for ${item.client}`}>
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg font-semibold tracking-tight">{item.client}</h2>
            <Badge variant="outline" className={statusTone[item.status]}>{STATUS_LABEL[item.status]}</Badge>
          </div>
          <p className="text-xs text-muted-foreground">
            Version {item.version} · Fingerprint <span className="font-mono">{item.digest.slice(0, 12)}</span> · Sent {stamp(item.submitted_at)}
          </p>
        </div>
        <Button
          variant="ghost" size="sm"
          onClick={() => navigator.clipboard.writeText(`${window.location.origin}/creative-desk?id=${item.id}`)
            .then(() => toast.success('Link copied'), () => toast.error('Could not copy the link'))}
        >
          <Link2 className="mr-2 h-4 w-4" /> Copy link
        </Button>
      </header>

      {item.hold && (
        <div role="alert" className="flex gap-3 rounded-2xl border border-warning/50 bg-warning/10 p-3 text-sm">
          <PauseCircle className="mt-0.5 h-5 w-5 shrink-0 text-warning" />
          <div><strong>On hold.</strong> {item.hold}. {item.status === 'pending' ? 'Approval is blocked.' : 'Do not launch while held.'}</div>
        </div>
      )}
      <div role="note" aria-label="Launch type" className={`flex gap-3 rounded-2xl border p-3 text-sm ${launch.tone}`}>
        <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0" />
        <div>
          <p className="font-semibold">{launch.title}</p>
          <p className="text-xs leading-relaxed text-muted-foreground">{launch.text}</p>
        </div>
      </div>

      <div className="grid items-start gap-4 xl:grid-cols-2">
        <figure className="flex min-h-[220px] items-center justify-center rounded-2xl border border-border bg-muted p-2">
          {image ? (
            <img
              src={image}
              alt={`Creative preview: ${item.headline}`}
              className="h-auto max-h-[80vh] w-auto max-w-full rounded-lg object-contain"
              onLoad={() => setLoadedImage(version)}
              onError={() => setLoadedImage('')}
            />
          ) : preview.isError ? (
            <div className="text-center text-sm text-muted-foreground">
              Preview could not be loaded.
              <Button variant="outline" size="sm" className="ml-2" onClick={() => preview.refetch()}>Retry</Button>
            </div>
          ) : (
            <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" aria-label="Loading preview" />
          )}
        </figure>
        <dl className="rounded-2xl border border-border bg-card px-4">
          <Field label="Headline"><span className="text-base font-semibold">{item.headline}</span></Field>
          <Field label="Primary text">{orDash(item.primary)}</Field>
          <Field label="Call to action">{orDash(item.cta)}</Field>
          <Field label="Disclosure">{orDash(item.disclosure)}</Field>
          <Field label="Rationale">{orDash(item.rationale)}</Field>
          <Field label="Origin">
            {!item.source_url ? 'No external source link' : isAllowedSourceUrl(item.source_url) ? (
              <a href={item.source_url} target="_blank" rel="noopener noreferrer" className="inline-flex items-start gap-1 break-all text-primary underline-offset-2 hover:underline">
                {item.source_url} <ExternalLink className="mt-1 h-3 w-3 shrink-0" />
              </a>
            ) : 'Link not shown (not an approved public source)'}
          </Field>
          <Field label="Placement">{orDash(item.format)}</Field>
          <Field label="Launch scope">{orDash(item.scope)}</Field>
        </dl>
      </div>

      {item.status === 'pending' ? (
        <DecisionPanel key={version} item={item} call={call} imageReady={loadedImage === version} />
      ) : (
        <section aria-label="Decision" className="rounded-2xl border border-border bg-card p-4 text-sm">
          <p className="font-semibold">
            {item.status === 'changes' ? 'Changes requested' : STATUS_LABEL[item.status]} by {item.reviewer} · {stamp(item.reviewed_at)}
          </p>
          {item.note && <p className="mt-1 whitespace-pre-wrap break-words text-muted-foreground">{item.note}</p>}
          {item.status === 'approved' && (
            <p className="mt-2 text-xs text-muted-foreground">
              {launchType(item.scope) === 'concept'
                ? 'Review only: this approval releases nothing.'
                : 'Approval is not delivery. Delivery counts only when the workstation verifies it.'}
            </p>
          )}
        </section>
      )}

      <section aria-label="History" className="rounded-2xl border border-border bg-card p-4">
        <h3 className="text-sm font-semibold">History</h3>
        {receipts.length > 0 && (
          <dl aria-label="Release status" className="mt-2 grid gap-2 text-xs sm:grid-cols-3">
            <div className="rounded-xl border border-border p-2">
              <dt className="text-muted-foreground">Approval</dt>
              <dd className="font-medium">{item.status === 'approved' ? stamp(item.reviewed_at) : 'Not approved'}</dd>
            </div>
            <div className="rounded-xl border border-border p-2">
              <dt className="text-muted-foreground">Accepted by Meta</dt>
              <dd className="font-medium">{accepted ? stamp(accepted.at) : 'Not reported'}</dd>
            </div>
            <div className="rounded-xl border border-border p-2">
              <dt className="text-muted-foreground">Verified delivery</dt>
              <dd className="font-medium">
                {!delivery ? 'Not verified' : delivery.stage === 'stopped' ? `Stopped ${stamp(delivery.at)}` : stamp(delivery.at)}
              </dd>
            </div>
          </dl>
        )}
        <ol className="mt-2 space-y-3">
          {events.map((e, i) => (
            <li key={`${e.created_at}-${i}`} className="border-l-2 border-border pl-3 text-sm">
              <p className="font-medium">{eventTitle(e)}</p>
              <p className="text-xs text-muted-foreground">{e.actor === 'workstation' ? 'Workstation' : e.actor} · {stamp(e.created_at)}</p>
              {e.detail && <p className="mt-0.5 whitespace-pre-wrap break-words text-muted-foreground">{e.detail}</p>}
            </li>
          ))}
        </ol>
      </section>
    </article>
  );
}
