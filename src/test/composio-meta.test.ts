import { beforeEach, describe, expect, it } from 'vitest';
import { createMetaReportingReader } from '../../supabase/functions/_shared/metaReporting';
import { resetComposioCache } from '../../supabase/functions/_shared/composioMeta';

const client = { id: 'client-a', meta_ad_account_id: '123', meta_ad_account_ids: ['456'], meta_access_token: 'fake-saved' };
const insights = (id: string) => new URL(`https://graph.facebook.com/v21.0/act_${id}/insights?time_increment=1`);
const db = { from() { const q: any = { select: () => q, eq: () => q, order: () => q, range: async () => ({ data: [], error: null }), maybeSingle: async () => ({ data: null, error: null }), insert: async () => ({ error: null }) }; return q; } };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const connections = [
  { id: 'ca_ipc', word_id: 'metaads_other-team', alias: 'IPC', status: 'ACTIVE', toolkit: { slug: 'metaads' } },
  { id: 'ca_hpa', word_id: 'metaads_cabled-lotuko', alias: 'hpa-all accounts', status: 'ACTIVE', toolkit: { slug: 'metaads' } },
];

/** Fake Composio + Graph. `proxy` answers each proxied request. */
function world(proxy: (sent: any) => Response, items = connections) {
  const calls: string[] = [], proxied: any[] = [];
  const fetcher = (async (input: any, init?: any) => {
    const url = String(input);
    calls.push(url);
    if (url.includes('/connected_accounts')) return json({ items });
    if (url.includes('/tools/execute/proxy')) { const sent = JSON.parse(init.body); proxied.push(sent); return proxy(sent); }
    return json({ data: [{ date_start: '2026-12-27', spend: '9' }] });
  }) as typeof fetch;
  return { calls, proxied, fetcher };
}
const usedSaved = (calls: string[]) => calls.filter(u => u.startsWith('https://graph.facebook.com'));

beforeEach(() => {
  resetComposioCache();
  (globalThis as any).Deno = { env: { get: (k: string) => ({ COMPOSIO_API_KEY: 'fake-composio-key' } as any)[k] } };
});

describe('Composio Meta reporting', () => {
  it('reads through the HPA connection first and never the other team connection', async () => {
    const w = world(() => json({ status: 200, data: { data: [] } }));
    const reader = await createMetaReportingReader(db, client, 'test', { fetcher: w.fetcher });
    await reader.fetch(insights('123'));
    expect(reader.source).toBe('composio');
    expect(w.proxied[0]).toMatchObject({ connected_account_id: 'ca_hpa', method: 'GET' });
    expect(usedSaved(w.calls)).toHaveLength(0);
  });

  it('refuses to guess a connection when the HPA one is missing', async () => {
    const w = world(() => json({ status: 200, data: { data: [] } }), [connections[0]]);
    const reader = await createMetaReportingReader(db, client, 'test', { fetcher: w.fetcher });
    await reader.fetch(insights('123'));
    expect(w.proxied).toHaveLength(0);
    expect(reader.composioState('123')).toBe('composio_connection_unavailable');
    expect(reader.source).toBe('client');
  });

  it('keeps one unreadable account from breaking the others', async () => {
    const w = world(sent => sent.endpoint.includes('act_123')
      ? json({ status: 400, data: { error: { code: 100, message: 'INVALID_ARGUMENT' } } })
      : json({ status: 200, data: { data: [] } }));
    const reader = await createMetaReportingReader(db, client, 'test', { fetcher: w.fetcher });
    await reader.fetch(insights('123'));
    expect(reader.composioState('123')).toBe('source_unavailable');
    expect(reader.source).toBe('client');
    await reader.fetch(insights('456'));
    expect(reader.composioState('456')).toBe('accessible');
    expect(reader.source).toBe('composio');
  });

  it('fails without inventing data when no source can read the account', async () => {
    const reader = await createMetaReportingReader(db, client, 'test', { fetcher: (async (input: any) =>
      String(input).includes('composio') ? json({ error: { slug: 'Unauthorized' } }, 401) : json({ error: { code: 190 } }, 401)) as typeof fetch });
    await expect(reader.fetch(insights('123'))).rejects.toThrow('verified history preserved');
    expect(reader.composioState('123')).toBe('composio_key_invalid');
    expect(JSON.stringify(reader.evidence)).not.toContain('fake-');
  });

  it('retries a short Meta rate limit once', async () => {
    let n = 0; const waits: number[] = [];
    const w = world(() => ++n === 1
      ? json({ status: 429, data: { error: { code: 17 } }, headers: { 'retry-after': '2' } })
      : json({ status: 200, data: { data: [] } }));
    const reader = await createMetaReportingReader(db, client, 'test', { fetcher: w.fetcher, sleep: async ms => { waits.push(ms); } });
    await reader.fetch(insights('123'));
    expect(waits).toEqual([2000]);
    expect(reader.source).toBe('composio');
  });

  it('strips credentials from next-page links', async () => {
    const w = world(() => json({ status: 200, data: { data: [], paging: { next: 'https://graph.facebook.com/v22.0/act_123/insights?access_token=SECRET&appsecret_proof=P&after=x' } } }));
    const reader = await createMetaReportingReader(db, client, 'test', { fetcher: w.fetcher });
    const body = await (await reader.fetch(insights('123'))).json();
    expect(body.paging.next).toBe('https://graph.facebook.com/v21.0/act_123/insights?after=x');
  });
});
