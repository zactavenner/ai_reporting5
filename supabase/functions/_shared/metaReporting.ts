/** Read-only Meta reporting transport. Credentials never leave this module. */
import { resolveClientMetaToken, legacyChain, isMetaTokenFailure } from './metaSystemToken.ts';
import { reportingMetaAccounts, completeReportRows } from './reportingIntegrity.ts';

export function metaExpiryState(expiresAt: string | null | undefined, now = Date.now()) {
  const end = expiresAt ? Date.parse(expiresAt) : NaN;
  if (!Number.isFinite(end)) return 'unknown';
  if (end <= now) return 'expired';
  return end - now <= 7 * 86400000 ? 'expires_soon' : 'valid';
}
export function metaFailureStatus(status: number, body: any) {
  const code = Number(body?.error?.code);
  if (code === 190 || code === 102) return 'reauthorization_required';
  if (status === 403 || isMetaTokenFailure(body)) return 'account_access_required';
  if (status === 429 || [4,17,32,613,80004].includes(code)) return 'rate_limited';
  return status >= 500 ? 'temporarily_unavailable' : 'source_unavailable';
}
export function metaRetryDelay(status: number, body: any, retryAfter: string | null, attempt: number, now = Date.now()): number | null {
  if (![429,500,502,503,504].includes(status) && ![4,17,32,613,80004].includes(Number(body?.error?.code))) return null;
  const seconds = retryAfter == null ? NaN : Number(retryAfter);
  const explicit = Number.isFinite(seconds) ? seconds * 1000 : retryAfter ? Date.parse(retryAfter) - now : NaN;
  // Never retry early when the provider asks for a long cooldown. Resume later.
  if (Number.isFinite(explicit) && explicit > 30000) return null;
  if (status === 429 && !Number.isFinite(explicit)) return null;
  return Math.max(0, Number.isFinite(explicit) ? explicit : 1000 * 2 ** attempt);
}
export function assertMetaReportingTarget(url: URL, ids: string[]) {
  const match = url.pathname.match(/^\/v\d+\.\d+\/act_(\d+)(\/insights)?$/);
  if (url.protocol !== 'https:' || url.hostname !== 'graph.facebook.com' || !match || !ids.includes(match[1])) {
    throw new Error('Meta reporting target outside client mapping');
  }
}
const env = (key: string) => { try { return (globalThis as any).Deno?.env?.get(key) || ''; } catch { return ''; } };
export async function createMetaReportingReader(sb: any, client: any, functionName: string, options: { fetcher?: typeof fetch; sleep?: (ms:number)=>Promise<void>; inspectExpiry?: boolean } = {}) {
  const roster = await completeReportRows(() => sb.from('client_ad_accounts').select('client_id,provider,provider_account_id,rollup_enabled,status').eq('client_id',client.id).eq('provider','meta').order('id'));
  const accounts = reportingMetaAccounts(client, roster);
  const handle = await resolveClientMetaToken(sb, client, functionName, { legacy: legacyChain([
    ['system_user_legacy_column',client.meta_system_user_token], ['client',client.meta_access_token], ['master',env('META_SHARED_ACCESS_TOKEN')],
  ]) });
  const { data: central, error: centralError } = await sb.from('meta_token_state').select('access_token,expires_at').eq('id',1).maybeSingle();
  const { data: systemMeta } = await sb.from('client_meta_system_tokens').select('expires_at,data_access_expires_at').eq('client_id',client.id).maybeSingle();
  const candidates = [
    { source: handle.source as string, token: handle.token, expiresAt: handle.source === 'system_user_vault' ? systemMeta?.expires_at || null : null as string | null },
    { source: 'centralized', expiresAt: central?.expires_at || null, token: !centralError && (!central?.expires_at || Date.parse(central.expires_at)>Date.now()) ? central?.access_token : null },
    { source: 'master', expiresAt: null, token: env('META_SHARED_ACCESS_TOKEN') },
    { source: 'meta_connection', expiresAt: null, token: env('META_ADS_API_KEY') && env('LOVABLE_API_KEY') ? 'gateway' : null },
  ].filter((c,i,all) => c.token && all.findIndex(a=>a.token===c.token)===i);
  const invalid = new Set<string>(), denied = new Set<string>();
  const evidence: Array<{ source:string; account_id:string; status:number; state:string }> = [];
  const fetcher = options.fetcher || fetch;
  const pause = options.sleep || ((ms:number)=>new Promise<void>(r=>setTimeout(r,ms)));
  let source = 'none', expiresAt: string | null = null;
  const inspected = new Map<string, string | null>();
  return {
    accounts, evidence, get source() { return source; }, get expiresAt() { return expiresAt; },
    async fetch(url: URL): Promise<Response> {
      assertMetaReportingTarget(url,accounts);
      const account = url.pathname.split('/')[2].replace('act_','');
      let last: Response = new Response(JSON.stringify({error:{message:'No usable reporting credential',code:190}}),{status:401});
      for (const candidate of candidates) {
        if (invalid.has(candidate.token!) || denied.has(candidate.source+':'+account)) continue;
        const target = new URL(url);
        target.searchParams.delete('access_token');
        let headers: Record<string,string>;
        if (candidate.source==='meta_connection') {
          target.hostname='connector-gateway.lovable.dev';
          target.pathname='/meta_ads'+target.pathname.replace(/^\/v\d+\.\d+\//,'/v26.0/');
          headers={Authorization:`Bearer ${env('LOVABLE_API_KEY')}`,'X-Connection-Api-Key':env('META_ADS_API_KEY')};
        } else headers={Authorization:`Bearer ${candidate.token}`};
        for (let attempt=0; attempt<2; attempt++) {
          try { last=await fetcher(target.toString(),{headers,signal:AbortSignal.timeout(30000)}); }
          catch { throw new Error('Meta reporting network unavailable; verified history preserved'); }
          const body=await last.clone().json().catch(()=>null);
          const state=last.ok && !body?.error ? 'accessible' : metaFailureStatus(last.status,body);
          evidence.push({source:candidate.source,account_id:account,status:last.status,state});
          if (state==='accessible') {
            source=candidate.source; expiresAt=candidate.expiresAt;
            if (options.inspectExpiry && candidate.source !== 'meta_connection') {
              if (!inspected.has(candidate.source)) {
                let checked: string | null = expiresAt;
                try {
                  const debug = new URL('https://graph.facebook.com/v21.0/debug_token');
                  debug.searchParams.set('input_token', candidate.token!);
                  const response = await fetcher(debug.toString(), { headers, signal: AbortSignal.timeout(10000) });
                  const data = response.ok ? (await response.json())?.data : null;
                  const expiry = [data?.expires_at, data?.data_access_expires_at].map(Number).filter(n => n > 0 && Number.isFinite(n));
                  if (expiry.length) checked = new Date(Math.min(...expiry) * 1000).toISOString();
                } catch { /* Unknown expiry is not proof of a non-expiring token. */ }
                inspected.set(candidate.source, checked);
              }
              expiresAt=inspected.get(candidate.source) || null;
            }
            return last;
          }
          if (candidate.source === 'system_user_vault' && ['reauthorization_required','account_access_required'].includes(state)) await handle.fallBack(body?.error);
          if (state==='reauthorization_required') invalid.add(candidate.token!);
          if (state==='account_access_required') denied.add(candidate.source+':'+account);
          const delay=metaRetryDelay(last.status,body,last.headers.get('retry-after'),attempt);
          if (delay!==null && attempt===0) { await pause(delay); continue; }
          // Auth/access failures alone can select another authorized credential.
          if (!['reauthorization_required','account_access_required'].includes(state)) {
            throw new Error(`Meta reporting ${state} [${last.status}]; verified history preserved`);
          }
          break;
        }
      }
      // Never return provider text, URLs or credential material on failure.
      const lastEvidence=evidence.filter(e=>e.account_id===account).at(-1);
      throw new Error(`Meta reporting ${lastEvidence?.state || 'reauthorization_required'} [${lastEvidence?.status || 401}]; verified history preserved`);
    },
  };
}

/** Independent account and campaign report grains must agree for every date. */
export function verifyCampaignSpend(accountDays: any[], campaignDays: any[]) {
  const accounts = new Map<string, number>();
  const campaigns = new Map<string, number>();
  for (const row of accountDays) {
    if (!row.date_start || !Number.isFinite(Number(row.spend))) throw new Error('Incomplete account spend');
    accounts.set(row.date_start, Number(row.spend));
  }
  const seen = new Set<string>();
  for (const row of campaignDays) {
    if (!row.date_start || !row.campaign_id || !Number.isFinite(Number(row.spend))) throw new Error('Incomplete campaign spend');
    const key = row.date_start + ':' + row.campaign_id;
    if (seen.has(key)) throw new Error('Duplicate campaign day');
    seen.add(key);
    campaigns.set(row.date_start, (campaigns.get(row.date_start) || 0) + Number(row.spend));
  }
  for (const date of new Set([...accounts.keys(), ...campaigns.keys()])) {
    if (Math.round((accounts.get(date) || 0) * 100) !== Math.round((campaigns.get(date) || 0) * 100)) throw new Error('Account/campaign spend disagreement; history preserved');
  }
  return campaignDays.filter(row => Number(row.spend) > 0);
}
