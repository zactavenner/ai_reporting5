/** Targeted reconciliation only; normal client reporting and ingestion stay global. */
export function reportingRemediationAllowed(client: { name: string }): boolean {
  const name = client.name.trim().toLowerCase().replace(/®/g, '');
  return !new Set(['downsteam fund', 'downstream fund', 'jj dental', 'northstrive', 'retireatlas.com']).has(name);
}

/** Compare only supported date/field pairs; missing source is never zero. */
export function compareReportingDays(source: any[], stored: any[], fields: Record<string, string>) {
  const sourceByDate = new Map(source.map(row => [row.date, row]));
  const storedByDate = new Map(stored.map(row => [row.date, row]));
  const dates = [...new Set([...sourceByDate.keys(), ...storedByDate.keys()])].sort();
  const unknownDates: string[] = [];
  const checks: Array<{ date: string; metric: string; expected: number; actual: number }> = [];
  for (const date of dates) {
    const canonical = sourceByDate.get(date), daily = storedByDate.get(date);
    if (!canonical || !daily) { unknownDates.push(date); continue; }
    let incomplete = false;
    for (const [metric, column] of Object.entries(fields)) {
      if (canonical[column] == null || daily[metric] == null
        || !Number.isFinite(Number(canonical[column])) || !Number.isFinite(Number(daily[metric]))) {
        incomplete = true; continue;
      }
      checks.push({ date, metric, expected: Number(canonical[column]), actual: Number(daily[metric]) });
    }
    if (incomplete) unknownDates.push(date);
  }
  return { checks, unknownDates };
}

/** Complete reads only: callers must never turn a failed page into a partial total. */
export async function completeReportRows<T = any>(build: () => any, pageSize = 1000): Promise<T[]> {
  const rows: T[] = [];
  for (let offset = 0; ;) {
    const { data, error } = await build().range(offset, offset + pageSize - 1);
    if (error) throw error;
    if (!Array.isArray(data)) throw new Error('Reporting read returned no result');
    rows.push(...data);
    if (data.length === 0) return rows;
    offset += data.length; // A lower server cap must not truncate historical reads.
  }
}

export function reportDate(instant: Date | string, timezone = 'America/Los_Angeles'): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(instant));
}

export function shiftReportDate(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

export function reportingCheckWindow(mode: string, now = new Date(), timezone = 'America/Los_Angeles') {
  const endDate = shiftReportDate(reportDate(now, timezone), -1);
  return { endDate, startDate: mode === 'weekly' ? shiftReportDate(endDate, -6)
    : mode === 'monthly' ? endDate.slice(0, 7) + '-01' : endDate };
}

/** Canonical SQL already contains attendance verification and funding overrides.
 * CRM writers must NOT write marketing columns or delete existing historical rows.
 * A missing canonical day is unknown, not permission to zero out stored history.
 */
export function canonicalCrmPatch(row: any) {
  if (!row?.client_id || !row?.date) throw new Error('Missing canonical client/date');
  for (const key of ['leads_total','leads_bad','discovery_booked','discovery_eligible','discovery_showed',
    'reconnect_booked','reconnect_showed','commitments','commitment_dollars','funded_count','funded_dollars']) {
    if (row[key] == null || !Number.isFinite(Number(row[key]))) throw new Error(`Incomplete canonical metric: ${key}`);
  }
  return {
    client_id: row.client_id, date: row.date,
    leads: Number(row.leads_total), spam_leads: Number(row.leads_bad), leads_created: Number(row.leads_total),
    calls: Number(row.discovery_booked), calls_scheduled: Number(row.discovery_eligible),
    showed_calls: Number(row.discovery_showed), calls_showed: Number(row.discovery_showed),
    reconnect_calls: Number(row.reconnect_booked), reconnect_showed: Number(row.reconnect_showed),
    commitments: Number(row.commitments), commitments_on_day: Number(row.commitments),
    commitment_dollars: Number(row.commitment_dollars), funded_investors: Number(row.funded_count),
    funded_on_day: Number(row.funded_count), funded_dollars: Number(row.funded_dollars),
  };
}

export function reportingMetaAccounts(client: any, roster: any[]): string[] {
  const normalize = (id: unknown) => String(id ?? '').replace(/^act_/, '').trim();
  const explicit = new Map(roster.filter(r => r.client_id === client.id && r.provider === 'meta')
    .map(r => [normalize(r.provider_account_id), r.rollup_enabled !== false && r.status !== 'archived']));
  const ids = [client.meta_ad_account_id, ...(client.meta_ad_account_ids || []), ...explicit.keys()];
  return [...new Set(ids.map(normalize).filter(id => id && explicit.get(id) !== false))];
}

export function historicalReduction(previous: Record<string, any> | undefined, proposed: Record<string, any>): boolean {
  if (!previous) return false;
  return Object.entries(proposed).some(([key, value]) => typeof value === 'number'
    && previous[key] != null && Number(previous[key]) > value);
}

export async function materializeCanonicalCrm(sb: any, clientId: string, from: string, to: string, includeSpend = false) {
  const result = { daysUpdated: 0, errors: [] as string[] };
  try {
    const rows = await completeReportRows(() => sb.from('v_daily_funnel_day').select('*')
      .eq('client_id', clientId).gte('date', from).lte('date', to).order('date'));
    const { data: client, error: clientError } = await sb.from('clients')
      .select('id,ghl_sync_status,hubspot_sync_status,meta_ad_account_id,meta_ad_account_ids').eq('id', clientId).single();
    if (clientError) throw clientError;
    if (!client || client.ghl_sync_status === 'error' || client.hubspot_sync_status === 'error') throw new Error('CRM source unhealthy; historical metrics preserved');
    const previous = await completeReportRows(() => sb.from('daily_metrics').select('*')
      .eq('client_id', clientId).gte('date', from).lte('date', to).order('date'));
    const previousByDate = new Map(previous.map(r => [r.date, r]));
    let accounts: string[] = [], runs: any[] = [];
    if (includeSpend) {
      const roster = await completeReportRows(() => sb.from('client_ad_accounts')
        .select('client_id,provider,provider_account_id,rollup_enabled,status').eq('client_id', clientId).eq('provider', 'meta').order('id'));
      accounts = reportingMetaAccounts(client, roster);
      runs = await completeReportRows(() => sb.from('ad_spend_sync_runs')
        .select('ad_account_id,sync_date,status,started_at').eq('client_id', clientId).gte('sync_date', from).lte('sync_date', to).order('started_at', { ascending: false }).order('id'));
    }
    // Read all pages and validate all rows before the first write.
    const patches = rows.map((r) => {
      if (r.client_id !== clientId) throw new Error('Cross-client canonical row rejected');
      const patch = canonicalCrmPatch(r);
      if (Object.values(patch).some((v) => typeof v === 'number' && !Number.isFinite(v))) throw new Error('Incomplete canonical metrics');
      // One account's success can never replace a multi-account historical total.
      const completeSpend = includeSpend && [r.spend,r.impressions,r.clicks].every(v => v != null && Number.isFinite(Number(v)))
        && accounts.length > 0 && Number(r.spend_rows) > 0 && accounts.every(id =>
        runs.find(run => run.sync_date === r.date && String(run.ad_account_id).replace(/^act_/, '') === id)?.status === 'success');
      return { ...patch, ...(completeSpend ? {
        ad_spend: Number(r.spend), impressions: Number(r.impressions), clicks: Number(r.clicks),
        ctr: Number(r.impressions) > 0 ? Number(r.clicks) / Number(r.impressions) * 100 : 0,
      } : {}) };
    }).filter(patch => {
      const old = previousByDate.get(patch.date);
      // A complete local view is NOT proof of a complete upstream history.
      // Keep downward corrections review-only until their source/date is verified.
      if (historicalReduction(old, patch)) {
        result.errors.push(`${patch.date}: downward historical correction withheld pending source verification`);
        return false;
      }
      return !old || Object.entries(patch).some(([key, value]) => key !== 'client_id' && key !== 'date' && Number(old[key]) !== value);
    });
    for (let i = 0; i < patches.length; i += 100) {
      const batch = patches.slice(i, i + 100);
      // Retain all prior non-PII metric values before any mutation, using existing
      // sync_logs infrastructure. A failed audit insert means no reporting write.
      const { data: audit, error: auditError } = await sb.from('sync_logs').insert({
        client_id: clientId, sync_type: 'reporting_materialization', status: 'in_progress',
        records_synced: 0, error_message: JSON.stringify({ version: 1, from, to,
          previous: batch.map(p => previousByDate.get(p.date) || { client_id: clientId, date: p.date, absent: true }),
          proposed: batch }),
      }).select('id').single();
      if (auditError || !audit) throw auditError || new Error('Reporting audit unavailable; history preserved');
      const { error } = await sb.from('daily_metrics').upsert(batch, { onConflict: 'client_id,date' });
      const { error: markError } = await sb.from('sync_logs').update({ status: error ? 'error' : 'success',
        records_synced: error ? 0 : batch.length, completed_at: new Date().toISOString() }).eq('id', audit.id).eq('client_id', clientId);
      if (error || markError) throw error || markError;
      result.daysUpdated += batch.length;
    }
  } catch (error) {
    result.errors.push(error instanceof Error ? error.message : String(error));
  }
  return result;
}

/** Repeated Meta action aliases describe the same lead, not additional leads. */
export function metaLeadCount(actions: { action_type: string; value?: string | number }[] = []): number {
  const preferred = ['lead', 'onsite_conversion.lead_grouped', 'leadgen.other'];
  for (const type of preferred) {
    const action = actions.find((a) => a.action_type === type);
    if (action) return Number(action.value ?? 0);
  }
  return 0;
}

/** Current CRM stage is not a new historical event or a funding reversal. */
export function preserveCapitalHistory(existing: any, input: { isFunded: boolean; isCommitted: boolean; amount: number; closeDate?: string | null }) {
  return {
    funded_amount: input.isFunded ? input.amount : Number(existing?.funded_amount || 0),
    commitment_amount: input.isCommitted ? input.amount : Number(existing?.commitment_amount || 0),
    funded_at: existing?.funded_at || (input.isFunded ? input.closeDate || null : null),
    committed_at: existing?.committed_at || null,
  };
}

/** Follow provider cursors completely, reject repeated cursors and failed/invalid pages. */
export async function completeMetaPages(initial: URL, read: (url: URL) => Promise<Response>, identityField: string | string[] = 'campaign_id'): Promise<any[]> {
  const rows: any[] = [], seen = new Set<string>();
  let url: URL | null = initial;
  while (url) {
    // Never include credential-bearing URLs in errors or logs.
    const identity = url.searchParams.get('after') || (seen.size ? url.pathname + url.searchParams.get('before') : 'first');
    if (seen.has(identity)) throw new Error('Meta pagination repeated a cursor');
    if (seen.size >= 500) throw new Error('Meta pagination safety bound reached; history unchanged');
    seen.add(identity);
    const response = await read(url);
    if (!response.ok) {
      const text = (await response.text()).replace(/access_token[=":\s]+[^&\s"<>]+/gi, 'access_token=[redacted]');
      throw new Error(`Meta insights request failed [${response.status}]: ${text.slice(0, 400)}`);
    }
    const page = await response.json();
    if (page.error || !Array.isArray(page.data)) throw new Error('Meta insights response incomplete');
    rows.push(...page.data);
    url = page.paging?.next ? new URL(page.paging.next) : null;
    if (url && (url.hostname !== initial.hostname || url.pathname !== initial.pathname)) throw new Error('Meta pagination target rejected');
  }
  const unique = new Map<string, any>();
  for (const row of rows) {
    const fields = Array.isArray(identityField) ? identityField : [identityField];
    if (fields.some(field => !row[field])) throw new Error('Meta reporting identity missing');
    const key = JSON.stringify(fields.map(field => row[field]));
    if (unique.has(key) && JSON.stringify(unique.get(key)) !== JSON.stringify(row)) throw new Error('Conflicting Meta campaign pages');
    unique.set(key, row);
  }
  return [...unique.values()];
}