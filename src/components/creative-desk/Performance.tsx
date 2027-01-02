import { Link } from 'react-router-dom';
import { ExternalLink, Wand2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { isAllowedSourceUrl, type DeskAccount, type DeskSource } from '@/lib/creativeDesk';
import { stamp } from './ReviewDetail';

const money = (v: number | null) =>
  v === null ? '—' : v.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 });

const incomplete = (a: DeskAccount) => /partial|stale|incomplete|out of date/i.test(a.coverage);

// Colour only compares the reported CPL with the reported target, and only when the row's data is complete.
const cplTone = (a: DeskAccount) =>
  a.cpl === null || a.target === null || incomplete(a) ? '' : a.cpl > a.target ? 'text-destructive' : 'text-primary';

const coverageTone = (a: DeskAccount) => (incomplete(a) ? 'font-medium text-foreground' : 'text-muted-foreground');

export function Watchlist({ accounts, asOf }: { accounts: DeskAccount[]; asOf: string }) {
  return (
    <section aria-label="Performance watchlist" className="space-y-2">
      <p className="text-xs text-muted-foreground">
        As of <strong className="text-foreground">{stamp(asOf)}</strong> · {accounts.length} {accounts.length === 1 ? 'row' : 'rows'}, as reported by your workstation
      </p>
      <p className="text-xs text-muted-foreground">
        Each row has its own dates. It counts either standard lead actions or form actions, as labelled, so don't compare CPL across the two.
        "Prior 7" is the seven days before the row's dates.
      </p>
      {!accounts.length && <p className="rounded-2xl border border-border p-6 text-sm text-muted-foreground">The latest report lists no accounts.</p>}

      <div className="hidden overflow-x-auto rounded-2xl border border-border bg-card lg:block">
        <table className="w-full text-sm">
          <thead className="text-left text-[11px] uppercase tracking-wider text-muted-foreground">
            <tr className="border-b border-border">
              {['Account and dates', 'Counted as', 'Spend', 'Leads', 'CPL last 7', 'CPL prior 7', 'Target', 'Signal', 'Coverage'].map((h) => (
                <th key={h} className="px-3 py-2 font-semibold">{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {accounts.map((a, i) => (
              <tr key={`${a.client_id}-${a.metric}-${i}`} className="border-b border-border/60 align-top last:border-0">
                <td className="px-3 py-2.5"><div className="font-medium">{a.name}</div><div className="text-xs text-muted-foreground">Dates: {a.window}</div></td>
                <td className="px-3 py-2.5"><Badge variant="outline">{a.metric}</Badge></td>
                <td className="px-3 py-2.5 tabular-nums">{money(a.spend)}</td>
                <td className="px-3 py-2.5 tabular-nums">{a.leads ?? '—'}</td>
                <td className={`px-3 py-2.5 font-semibold tabular-nums ${cplTone(a)}`}>{money(a.cpl)}</td>
                <td className="px-3 py-2.5 tabular-nums text-muted-foreground">{money(a.prior_cpl)}</td>
                <td className="px-3 py-2.5 tabular-nums">{money(a.target)}</td>
                <td className="max-w-[260px] px-3 py-2.5"><div className="font-medium">{a.signal}</div><div className="text-xs text-muted-foreground">{a.reason}</div></td>
                <td className={`max-w-[160px] px-3 py-2.5 text-xs ${coverageTone(a)}`}>{a.coverage}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <ul className="space-y-2 lg:hidden">
        {accounts.map((a, i) => (
          <li key={`${a.client_id}-${a.metric}-${i}`} className="rounded-2xl border border-border bg-card p-3 text-sm">
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="font-semibold">{a.name}</p>
                <p className="text-xs text-muted-foreground">Counted as: {a.metric}</p>
                <p className="text-xs text-muted-foreground">Dates: {a.window}</p>
              </div>
              <Badge variant="outline" className="shrink-0">{a.signal}</Badge>
            </div>
            <dl className="mt-2 grid grid-cols-3 gap-2 tabular-nums">
              {[
                ['CPL last 7', money(a.cpl), cplTone(a)], ['CPL prior 7', money(a.prior_cpl), ''], ['Target', money(a.target), ''],
                ['Spend', money(a.spend), ''], ['Leads', String(a.leads ?? '—'), ''],
              ].map(([label, value, tone]) => (
                <div key={label}><dt className="text-[11px] text-muted-foreground">{label}</dt><dd className={`font-medium ${tone}`}>{value}</dd></div>
              ))}
            </dl>
            <p className="mt-2 text-xs text-muted-foreground">{a.reason}</p>
            <p className={`text-xs ${coverageTone(a)}`}>Coverage: {a.coverage}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function Inspiration({ sources, asOf }: { sources: DeskSource[]; asOf: string }) {
  // Only sanitized HTTPS public links are listed.
  const shown = sources.filter((s) => isAllowedSourceUrl(s.url));
  return (
    <section aria-label="Inspiration" className="space-y-2">
      <p className="text-xs text-muted-foreground">Public examples, ranked by your workstation · as of {stamp(asOf)}</p>
      <p className="text-xs text-muted-foreground">Public signals such as views or run time are not verified cost per lead.</p>
      {!shown.length && <p className="rounded-2xl border border-border p-6 text-sm text-muted-foreground">The latest report lists no sources.</p>}
      <ol className="divide-y divide-border rounded-2xl border border-border bg-card empty:hidden">
        {shown.map((s, i) => (
          <li key={`${s.id}-${i}`} className="flex gap-3 p-3 text-sm">
            <span className="w-6 shrink-0 text-right font-semibold tabular-nums text-muted-foreground">{i + 1}</span>
            <div className="min-w-0">
              <a href={s.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-start gap-1 font-medium text-primary underline-offset-2 hover:underline">
                <span className="break-words">{s.title}</span> <ExternalLink className="mt-1 h-3 w-3 shrink-0" />
              </a>
              <p className="text-xs text-muted-foreground">
                {s.kind === 'paid' ? 'Paid' : 'Organic'} · {s.format}
              </p>
              <p className="break-words">{s.signal}</p>
              <Button asChild variant="outline" size="sm" className="mt-1.5">
                <Link to={{ search: new URLSearchParams({ tab: 'requests', ask: 'draft', ref: s.id }).toString() }}>
                  <Wand2 className="mr-2 h-3.5 w-3.5" /> Draft from this
                </Link>
              </Button>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}
