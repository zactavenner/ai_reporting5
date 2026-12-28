/**
 * Read-only Meta Graph GETs through the agency's authorized Composio connection.
 *
 * Composio injects the Meta credential on its side; only COMPOSIO_API_KEY (a
 * backend secret) lives here. The connection is matched strictly by its id,
 * word id or alias — there is deliberately no "first Meta connection" fallback,
 * so another team's connection (for example IPC) can never be picked up.
 */
export const COMPOSIO_META_CONNECTION = 'metaads_cabled-lotuko';
const BASE = 'https://backend.composio.dev/api/v3.1';

export type ComposioConfig = { apiKey: string; ref: string; userId?: string };
export type ComposioState =
  | 'composio_key_invalid'
  | 'composio_connection_unavailable'
  | 'rate_limited'
  | 'temporarily_unavailable'
  | 'source_unavailable';

export type ComposioResult = {
  status: number;
  body: any;
  retryAfter: string | null;
  /** Set only when Composio itself failed, as opposed to Meta answering. */
  state?: ComposioState;
  /** Composio's short error slug; never provider text, URLs or credentials. */
  detail?: string;
};

export function composioConfig(env: (key: string) => string): ComposioConfig | null {
  const apiKey = env('COMPOSIO_API_KEY');
  if (!apiKey) return null;
  return {
    apiKey,
    ref: env('COMPOSIO_META_CONNECTION') || COMPOSIO_META_CONNECTION,
    userId: env('COMPOSIO_META_USER_ID') || undefined,
  };
}

const slug = (value: unknown) => String(value ?? '').replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 60) || undefined;

function composioFailure(status: number, body: any, retryAfter: string | null): ComposioResult {
  const state: ComposioState =
    status === 401 ? 'composio_key_invalid'
    : status === 403 || status === 404 || status === 410 ? 'composio_connection_unavailable'
    : status === 429 ? 'rate_limited'
    : status >= 500 ? 'temporarily_unavailable'
    : 'source_unavailable';
  return { status, body: null, retryAfter, state, detail: slug(body?.error?.slug) };
}

const resolved = new Map<string, { id: string; at: number }>();
export const resetComposioCache = () => resolved.clear();

async function resolveConnectionId(config: ComposioConfig, fetcher: typeof fetch): Promise<string | ComposioResult> {
  const cacheKey = `${config.apiKey}:${config.ref}`;
  const hit = resolved.get(cacheKey);
  if (hit && Date.now() - hit.at < 5 * 60_000) return hit.id;
  let cursor = '';
  for (let page = 0; page < 20; page++) {
    const url = new URL(`${BASE}/connected_accounts`);
    url.searchParams.set('toolkit_slugs', 'metaads');
    url.searchParams.set('account_type', 'ALL');
    url.searchParams.set('limit', '100');
    if (cursor) url.searchParams.set('cursor', cursor);
    const response = await fetcher(url.toString(), { headers: { 'x-api-key': config.apiKey }, signal: AbortSignal.timeout(20000) });
    const body = await response.json().catch(() => null);
    if (!response.ok) {
      const failure = composioFailure(response.status, body, response.headers.get('retry-after'));
      // A rejected list call means the key itself cannot be used.
      return response.status === 403 ? { ...failure, state: 'composio_key_invalid' } : failure;
    }
    const match = (body?.items || []).find((item: any) =>
      item?.toolkit?.slug === 'metaads' && [item.id, item.word_id, item.alias].includes(config.ref));
    if (match) {
      if (match.status !== 'ACTIVE' || match.is_disabled) {
        return { status: 409, body: null, retryAfter: null, state: 'composio_connection_unavailable', detail: slug(match.status) };
      }
      resolved.set(cacheKey, { id: match.id, at: Date.now() });
      return String(match.id);
    }
    cursor = body?.next_cursor || '';
    if (!cursor) break;
  }
  return { status: 404, body: null, retryAfter: null, state: 'composio_connection_unavailable', detail: 'connection_not_found' };
}

/** One authenticated GET. The caller has already checked the target is allowed. */
export async function composioMetaGet(config: ComposioConfig, target: URL, fetcher: typeof fetch = fetch): Promise<ComposioResult> {
  const connection = await resolveConnectionId(config, fetcher);
  if (typeof connection !== 'string') return connection;
  const parameters = [...target.searchParams.entries()]
    .filter(([name]) => name !== 'access_token' && name !== 'appsecret_proof')
    .map(([name, value]) => ({ name, value, type: 'query' }));
  const response = await fetcher(`${BASE}/tools/execute/proxy`, {
    method: 'POST',
    headers: { 'x-api-key': config.apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      connected_account_id: connection,
      ...(config.userId ? { user_id: config.userId } : {}),
      endpoint: `${target.origin}${target.pathname}`,
      method: 'GET',
      parameters,
    }),
    signal: AbortSignal.timeout(45000),
  });
  const envelope = await response.json().catch(() => null);
  if (!response.ok) return composioFailure(response.status, envelope, response.headers.get('retry-after'));
  let body = envelope?.data ?? null;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch { body = null; }
  }
  const status = Number(envelope?.status);
  if (!Number.isInteger(status) || status < 100 || status > 599 || body === null) {
    return { status: 502, body: null, retryAfter: null, state: 'source_unavailable', detail: 'unreadable_proxy_response' };
  }
  return { status, body, retryAfter: envelope?.headers?.['retry-after'] ?? null };
}
