import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { addDays, format } from 'date-fns';
import { Sparkles, Check, X, Loader2, RefreshCw, FileText, ExternalLink, Star } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { supabase } from '@/integrations/supabase/client';
import { dashboardTokenHeaders } from '@/lib/dashboardAuthHeaders';
import { useTeamMember } from '@/contexts/TeamMemberContext';
import { formatCaptionTime } from '@/hooks/useMeetingLiveTranscript';
import { toast } from 'sonner';

type Caption = { text: string; at: number };
type Proposal = { id: string; title: string; assignee_id: string | null; due: string; state: 'pending' | 'added' | 'dismissed' };

export function tomorrow(now = new Date()) { return format(addDays(now, 1), 'yyyy-MM-dd'); }

/** Live per-client card: offer brain + deck preview, AI summary, and tasks proposed from captions for approval. */
export type SwitchGate = () => Promise<boolean>;

export function ClientLiveAssist({ huddleId, clientId, clientName, captions, onPendingChange, gateRef }: { huddleId: string; clientId: string; clientName: string; captions: Caption[]; onPendingChange?: (n: number) => void; gateRef?: { current: SwitchGate | null } }) {
  const { currentMember } = useTeamMember();
  // Only captions spoken while this client is on screen.
  const seen = useRef<Set<Caption> | null>(null);
  if (!seen.current) seen.current = new Set(captions);
  const [mine, setMine] = useState<Caption[]>([]);
  useEffect(() => {
    const fresh = captions.filter(c => !seen.current!.has(c));
    if (!fresh.length) return;
    fresh.forEach(c => seen.current!.add(c));
    setMine(prev => [...prev, ...fresh]);
  }, [captions]);

  const { data: offer } = useQuery({
    queryKey: ['huddle-primary-offer', clientId],
    queryFn: async () => {
      const { data } = await supabase.from('client_offers')
        .select('id,title,fund_name,raise_amount,min_investment,targeted_returns,hold_period,target_investor,pitch_deck_url,file_url,file_type,is_primary')
        .eq('client_id', clientId).order('is_primary', { ascending: false }).limit(1).maybeSingle();
      return data;
    },
  });
  const { data: members = [] } = useQuery({
    queryKey: ['agency-members-lite'],
    queryFn: async () => (await supabase.from('agency_members').select('id,name').order('name')).data || [],
  });

  const [summary, setSummary] = useState('');
  const [offerCheck, setOfferCheck] = useState('');
  const [proposals, setProposals] = useState<Proposal[]>([]);
  const [busy, setBusy] = useState(false);
  const lastSent = useRef(-1);

  const inflight = useRef<Promise<number> | null>(null);
  const pendingCount = useRef(0);
  const mineRef = useRef(mine); mineRef.current = mine;

  // Returns how many new proposals came back.
  const analyze = async (force = false): Promise<number> => {
    if (inflight.current) return inflight.current;
    const snap = mineRef.current;
    if (!force && snap.length === lastSent.current) return 0;
    if (!snap.length && !force) return 0;
    lastSent.current = snap.length;
    setBusy(true);
    const run = (async () => {
      try {
        const transcript = snap.map(c => `[${formatCaptionTime(c.at)}] ${c.text}`).join('\n');
        const { data, error } = await supabase.functions.invoke('huddle-client-assist', {
          body: { client_id: clientId, transcript }, headers: dashboardTokenHeaders(),
        });
        if (error) throw error;
        setSummary(data.summary || ''); setOfferCheck(data.offer_check || '');
        if (data.summary) {
          // Keep the per-client summary with this huddle so the recap shows it.
          (supabase as any).from('huddle_client_reviews').update({ ai_summary: data.summary })
            .eq('huddle_id', huddleId).eq('client_id', clientId).then(() => {});
        }
        let addedCount = 0;
        setProposals(prev => {
          const known = new Set(prev.map(p => p.title.toLowerCase()));
          const added = (data.tasks || []).filter((t: any) => !known.has(t.title.toLowerCase()))
            .map((t: any) => ({ id: crypto.randomUUID(), title: t.title, assignee_id: t.assignee_id ?? currentMember?.id ?? null, due: tomorrow(), state: 'pending' as const }));
          addedCount = added.length;
          const next = [...prev, ...added];
          pendingCount.current = next.filter(p => p.state === 'pending').length;
          return next;
        });
        return addedCount;
      } catch { toast.error('AI summary unavailable right now'); return 0; }
      finally { setBusy(false); inflight.current = null; }
    })();
    inflight.current = run;
    return run;
  };

  // First pass ~8s after talking starts, then every ~30s while speech keeps coming.
  const hasSpeech = mine.length > 0;
  useEffect(() => {
    if (!hasSpeech) return;
    const first = setTimeout(() => analyze(), 8000);
    const every = setInterval(() => analyze(), 30000);
    return () => { clearTimeout(first); clearInterval(every); };
  }, [hasSpeech]); // eslint-disable-line react-hooks/exhaustive-deps

  // Before switching client: catch up on anything said since the last pass, then
  // hold the switch while proposed tasks still wait for Approve / dismiss.
  useEffect(() => {
    if (!gateRef) return;
    gateRef.current = async () => {
      if (mineRef.current.length && mineRef.current.length !== lastSent.current) {
        toast.message(`Checking ${clientName} for tasks…`);
        await analyze();
      } else if (inflight.current) await inflight.current;
      const n = pendingCount.current;
      if (n === 0) return true;
      return window.confirm(`${n} proposed task(s) for ${clientName} still need Approve or dismiss. Switch client anyway?`);
    };
    return () => { gateRef.current = null; };
  }); // eslint-disable-line react-hooks/exhaustive-deps

  const update = (id: string, patch: Partial<Proposal>) => setProposals(p => p.map(x => x.id === id ? { ...x, ...patch } : x));
  const approve = async (p: Proposal) => {
    const { error } = await supabase.from('tasks').insert({
      title: p.title, status: 'pending', priority: 'medium', client_id: clientId,
      assigned_to: p.assignee_id, due_date: p.due, source: 'huddle', huddle_id: huddleId,
    } as any);
    if (error) { toast.error('Could not add task'); return; }
    update(p.id, { state: 'added' });
  };
  const pending = proposals.filter(p => p.state === 'pending');
  pendingCount.current = pending.length;
  useEffect(() => { onPendingChange?.(pending.length); return () => onPendingChange?.(0); }, [pending.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const deck = offer?.pitch_deck_url || (offer?.file_type?.includes('pdf') ? offer?.file_url : null);
  const embed = useMemo(() => deck && /drive\.google\.com|docs\.google\.com/.test(deck) ? deck.replace(/\/(view|edit)[^/]*$/, '/preview') : deck, [deck]);

  return (
    <div className="max-w-[1400px] mx-auto grid gap-4 lg:grid-cols-2">
      <section className="rounded-xl border bg-card p-4 space-y-3">
        <div className="flex items-center gap-2 font-medium"><Star className="h-4 w-4 text-primary" />Offer brain{offer && !offer.is_primary && <span className="text-xs text-amber-600">· no primary marked, using latest</span>}</div>
        {offer ? (
          <>
            <div className="text-sm font-semibold">{offer.title || offer.fund_name}</div>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
              {([['Raise', offer.raise_amount], ['Minimum', offer.min_investment], ['Targeted returns', offer.targeted_returns], ['Hold', offer.hold_period], ['Investor', offer.target_investor]] as const)
                .filter(([, v]) => v).map(([k, v]) => <div key={k}><dt className="text-muted-foreground">{k}</dt><dd className="truncate">{v}</dd></div>)}
            </dl>
            {offerCheck && <p className="rounded-md bg-muted/50 p-2 text-xs"><span className="font-medium">Offer check: </span>{offerCheck}</p>}
            {embed ? (
              <div className="space-y-1">
                <div className="flex items-center justify-between text-xs text-muted-foreground"><span className="inline-flex items-center gap-1"><FileText className="h-3 w-3" />Pitch deck</span>
                  <a href={deck!} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 hover:text-foreground">Open<ExternalLink className="h-3 w-3" /></a></div>
                <iframe title="Pitch deck preview" src={embed} className="h-56 w-full rounded-md border bg-muted" />
              </div>
            ) : <p className="text-xs text-muted-foreground">No pitch deck on this offer.</p>}
          </>
        ) : <p className="text-sm text-muted-foreground">No offer on file for {clientName}.</p>}
      </section>

      <section className="rounded-xl border bg-card p-4 space-y-3">
        <div className="flex items-center gap-2 font-medium">
          <Sparkles className="h-4 w-4 text-primary" />AI Summary of Client
          <Button size="sm" variant="ghost" className="ml-auto h-7" onClick={() => analyze(true)} disabled={busy} aria-label="Refresh AI summary">
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
          </Button>
        </div>
        <p className="text-sm leading-relaxed">{summary || (mine.length ? 'Listening — summary coming shortly…' : 'Start talking about this client; the summary builds from live transcription.')}</p>
        <div className="space-y-2">
          <div className="text-xs font-medium text-muted-foreground">Proposed tasks {pending.length > 0 && <span className="text-amber-600">· {pending.length} to approve before next client</span>}</div>
          {proposals.length === 0 && <p className="text-xs text-muted-foreground">None yet.</p>}
          {proposals.filter(p => p.state !== 'dismissed').map(p => (
            <div key={p.id} className={`flex flex-wrap items-center gap-2 rounded-md border p-2 ${p.state === 'added' ? 'opacity-60' : ''}`}>
              <Input value={p.title} disabled={p.state === 'added'} onChange={e => update(p.id, { title: e.target.value })} className="h-8 min-w-[12rem] flex-1 text-sm" />
              <select aria-label="Assignee" value={p.assignee_id ?? ''} disabled={p.state === 'added'} onChange={e => update(p.id, { assignee_id: e.target.value || null })} className="h-8 rounded-md border bg-background px-2 text-xs">
                <option value="">Unassigned</option>
                {members.map((m: any) => <option key={m.id} value={m.id}>{m.name}</option>)}
              </select>
              <input type="date" aria-label="Due date" value={p.due} disabled={p.state === 'added'} onChange={e => update(p.id, { due: e.target.value })} className="h-8 rounded-md border bg-background px-2 text-xs" />
              {p.state === 'added' ? <span className="text-xs text-primary inline-flex items-center gap-1"><Check className="h-3 w-3" />Added</span> : <>
                <Button size="sm" className="h-8" onClick={() => approve(p)}><Check className="mr-1 h-3.5 w-3.5" />Approve</Button>
                <Button size="sm" variant="ghost" className="h-8" onClick={() => update(p.id, { state: 'dismissed' })} aria-label="Dismiss task"><X className="h-3.5 w-3.5" /></Button>
              </>}
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
