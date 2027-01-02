// Request handling for `creative-desk`. Two separate callers, two separate proofs:
//   worker_*  the owner's workstation, Ed25519 signature over the raw body + one-time nonce
//   admin_*   a dashboard session (authorizeOperator) that also matches a pinned
//             reviewer's ID, name and role; service_role is never a reviewer
// Approving anything not marked REVIEW ONLY also needs that reviewer's one-time
// release code. Only its SHA-256 is stored, and nothing reads it back.
// A signed workstation call can never record a decision. Work requests are a fixed
// list of kinds the workstation pulls; nothing here touches ads, launches,
// notifications or publishing. Payloads are never logged.
import { base64UrlDecodeBytes } from '../dashboardTokenCore.ts';
import { reportingMetaAccounts } from '../reportingIntegrity.ts';
import {
  DESK_STATUSES, DRAFT_FORMATS, JOB_KINDS, MAX_OUTSTANDING_JOBS, RELEASE_CODE, RESEARCH_TOPICS,
  isAllowedSourceUrl, maskLocalLinks, needsSpendAck, type DeskStatus,
} from './contract.ts';
import type { DeskStore, ProposalContent, ProposalRow } from './store.ts';

export const WORKSTATION_PUBLIC_JWK = {
  kty: 'OKP',
  crv: 'Ed25519',
  x: 'sP5-zMmqVcseEHf8zGqmKX3UsEnoqdrS7xe0vhZFKjc',
};

export const MAX_SKEW_MS = 120_000;
export const MAX_BODY_BYTES = 1_200_000;
export const MAX_PREVIEW_CHARS = 700_000;
export const FORM_MAX_AGE_MS = 6 * 3600_000;
export const RELEASE_MAX_AGE_MS = 4 * 3600_000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA256 = /^[0-9a-f]{64}$/;
const PREVIEW = /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/;
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|\+00:00)$/;

const WORKER_ACTIONS = [
  'worker_snapshot', 'worker_submit', 'worker_status', 'worker_receipt', 'worker_claim', 'worker_finish', 'worker_form_check',
  'worker_reviewers', 'worker_release_key',
];
const ADMIN_ACTIONS = [
  'admin_overview', 'admin_list', 'admin_detail', 'admin_preview', 'admin_decide', 'admin_jobs', 'admin_enqueue',
];

// Zod is injected so this file runs unchanged under Deno and the test runner.
export function makeSchemas(z: any) {
  const uuid = z.string().regex(UUID).transform((v: string) => v.toLowerCase());
  const digest = z.string().regex(SHA256);
  const text = (max: number) => z.string().max(max);
  const required = (max: number) => z.string().min(1).max(max);
  const amount = z.number().finite().min(0).nullable();
  const metaId = z.string().regex(/^\d{5,24}$/);

  const account = z.object({
    client_id: uuid, name: required(300), metric: text(100), window: text(200),
    spend: amount, leads: z.number().int().min(0).nullable(), cpl: amount, prior_cpl: amount, target: amount,
    signal: text(300), reason: text(2000), coverage: text(500),
  });
  const source = z.object({
    id: required(200), kind: z.enum(['paid', 'organic']), title: required(500),
    url: z.string().max(2000).refine(isAllowedSourceUrl, 'url_not_allowed'),
    signal: text(500), format: text(200),
  });

  return {
    envelope: z.object({ ts: z.number().int(), nonce: uuid }),
    snapshot: z.object({
      as_of: z.string().regex(ISO).refine((v: string) => !Number.isNaN(Date.parse(v)), 'invalid_time'),
      accounts: z.array(account).max(75),
      sources: z.array(source).max(50),
    }),
    submit: z.object({
      item: z.object({
        id: uuid, client_id: uuid, client: required(300), digest, version: z.number().int().positive().max(1_000_000),
        headline: required(1000), primary: text(20_000), cta: text(200), disclosure: text(20_000), rationale: text(20_000),
        source_url: z.string().max(2000).refine((v: string) => v === '' || isAllowedSourceUrl(v), 'url_not_allowed'),
        format: text(500), preview: z.string().max(MAX_PREVIEW_CHARS).regex(PREVIEW), scope: text(5000),
      }),
    }),
    status: z.object({ ids: z.array(uuid).max(100) }),
    receipt: z.object({ id: uuid, digest, stage: required(80), detail: text(2000) }),
    list: z.object({
      status: z.enum(DESK_STATUSES).default('pending'),
      client_id: uuid.nullable().optional(),
      offset: z.number().int().min(0).max(100_000).default(0),
      limit: z.number().int().min(1).max(50).default(25),
    }),
    one: z.object({ id: uuid }),
    preview: z.object({ id: uuid, digest }),
    decide: z.object({
      id: uuid, digest, decision: z.enum(['approved', 'changes', 'rejected']),
      note: z.string().trim().max(2000).default(''),
      media_plan_ack: z.boolean().default(false),
      release_code: z.string().max(200).optional(),
    }).refine((v: any) => v.decision === 'approved' || v.note.length > 0, { message: 'note_required', path: ['note'] }),
    releaseKey: z.object({
      id: uuid, digest, reviewer_id: uuid, code_hash: digest,
      expires_at: z.string().regex(ISO_UTC).refine((v: string) => !Number.isNaN(Date.parse(v)), 'invalid_time'),
    }),
    finish: z.object({ id: uuid, success: z.boolean(), detail: z.string().max(500), proposal_id: uuid.nullable() }),
    formCheck: z.object({ client_id: uuid, account_id: metaId, page_id: metaId, form_id: metaId }),
    enqueue: z.object({
      action: z.string(),
      kind: z.enum(JOB_KINDS),
      client_id: uuid.nullable().default(null),
      source_id: z.string().min(1).max(200).nullable().default(null),
      format: z.enum(DRAFT_FORMATS).nullable().default(null),
      topic: z.enum(RESEARCH_TOPICS).nullable().default(null),
    }).strict().refine((v: any) => {
      // Each kind takes exactly its own choices and nothing else.
      if (v.kind === 'draft') return !!v.client_id && !!v.format && !v.topic;
      const research = v.kind === 'paid' || v.kind === 'organic';
      return !v.client_id && !v.source_id && !v.format && !!v.topic === research;
    }, { message: 'params_not_allowed', path: ['kind'] }),
  };
}

export async function verifyDeskSignature(
  raw: Uint8Array,
  signature: string | null,
  publicJwk: { kty: string; crv: string; x: string },
): Promise<boolean> {
  if (!signature || !/^[A-Za-z0-9_-]{86}$/.test(signature)) return false;
  try {
    const key = await crypto.subtle.importKey('jwk', { ...publicJwk }, { name: 'Ed25519' }, false, ['verify']);
    return await crypto.subtle.verify({ name: 'Ed25519' }, key, base64UrlDecodeBytes(signature) as BufferSource, raw as BufferSource);
  } catch {
    return false;
  }
}

export async function sha256Hex(value: string): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
  return Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Receipt stages that place or lift a workstation hold. */
export function holdEffect(stage: string): 'hold' | 'release' | null {
  const s = stage.trim().toLowerCase();
  if (['hold', 'held', 'on_hold'].includes(s)) return 'hold';
  if (['release', 'released', 'hold_released', 'unhold'].includes(s)) return 'release';
  return null;
}

/** True only when Reporting confirms the client is active. Unknown or missing is not active. */
export const isClientActive = (clientStatus: string | null | undefined) =>
  String(clientStatus ?? '').toLowerCase() === 'active';

/** Why a proposal cannot be approved (or launched) right now, or null. */
export function holdReason(holdText: string | null, clientStatus: string | null | undefined): string | null {
  if (holdText) return holdText;
  if (isClientActive(clientStatus)) return null;
  if (clientStatus === null || clientStatus === undefined) return 'This client was not found in Reporting';
  const s = clientStatus.toLowerCase();
  if (s === 'paused' || s === 'on_hold') return 'This client is paused in Reporting';
  return 'This client is not active in Reporting';
}

/** The workstation's outcome text, stored without markup or links. */
export function plainDetail(value: string): string {
  return maskLocalLinks(value)
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/[<>]/g, ' ')
    .replace(/\b(?:(?:https?|ftp|file|data|javascript|mailto|tel|vbscript):\S+|www\.\S+)/gi, '[link removed]')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, 500);
}

async function readLimited(req: Request): Promise<Uint8Array | null> {
  if (Number(req.headers.get('content-length') ?? 0) > MAX_BODY_BYTES) return null;
  const reader = req.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

/** The parts of authorizeOperator's result this desk relies on. */
export type DeskAuth =
  | { ok: true; via: string; userId: string | null; memberId?: string; memberName?: string }
  | { ok: false; status: number; error: string };

export interface DeskDeps {
  store: DeskStore;
  schemas: ReturnType<typeof makeSchemas>;
  authorize: (req: Request) => Promise<DeskAuth>;
  publicJwk: { kty: string; crv: string; x: string };
  cors: Record<string, string>;
  now?: () => number;
}

const CONTENT_KEYS: Array<keyof ProposalContent> = [
  'client_id', 'client', 'digest', 'version', 'headline', 'primary', 'cta', 'disclosure',
  'rationale', 'source_url', 'format', 'preview', 'scope',
];

export function createDeskHandler(deps: DeskDeps) {
  const { store, schemas } = deps;
  const now = deps.now ?? Date.now;
  const reply = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { ...deps.cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });
  const ok = (body: Record<string, unknown> = {}) => reply({ ok: true, ...body });
  const fail = (error: string, status: number) => reply({ ok: false, error }, status);
  const invalid = (result: any) => {
    const issue = result.error?.issues?.[0];
    return fail(`invalid_request: ${issue?.path?.join('.') || 'body'}`, 400);
  };

  const shown = (value: string | null) => (value === null ? null : maskLocalLinks(value));

  const summary = (p: ProposalRow, clientStatus: string | null | undefined) => ({
    id: p.id, client_id: p.client_id, client: p.client, digest: p.digest, version: p.version,
    headline: p.headline, format: p.format, status: p.status, submitted_at: p.submitted_at,
    reviewer: p.reviewer, reviewed_at: p.reviewed_at,
    // A hold only matters while the creative can still be approved, or to warn about an approved one.
    hold: p.status === 'pending' || p.status === 'approved' ? shown(holdReason(p.hold_reason, clientStatus)) : null,
  });

  // Confirms a lead form against Reporting's own synced receipt. The form's
  // stored ad account is not used: a Page form is shared by a client's accounts.
  // Anything that does not match the identity returns no data at all.
  async function formCheck(q: { client_id: string; account_id: string; page_id: string; form_id: string }) {
    const none = { matched: false, active: false, client_active: false, checked_at: null };
    const { forms, client, roster } = await store.formReceipt(q.client_id, q.page_id, q.form_id);
    if (forms.length !== 1 || !client) return none;
    if (!reportingMetaAccounts({ ...client, id: q.client_id }, roster).includes(q.account_id)) return none;
    const clientActive = isClientActive(client.status);
    const synced = Date.parse(forms[0].last_synced_at ?? '');
    const age = now() - synced;
    const fresh = age >= 0 && age <= FORM_MAX_AGE_MS;
    return {
      matched: true,
      active: clientActive && fresh && String(forms[0].status ?? '').toUpperCase() === 'ACTIVE',
      client_active: clientActive,
      checked_at: Number.isNaN(synced) ? null : new Date(synced).toISOString(),
    };
  }

  async function worker(action: string, body: any, raw: Uint8Array, req: Request): Promise<Response> {
    if (!(await verifyDeskSignature(raw, req.headers.get('x-desk-signature'), deps.publicJwk))) {
      return fail('invalid_signature', 401);
    }
    const envelope = schemas.envelope.safeParse(body);
    if (!envelope.success) return invalid(envelope);
    if (Math.abs(now() - envelope.data.ts) > MAX_SKEW_MS) return fail('stale_timestamp', 401);
    if (!WORKER_ACTIONS.includes(action)) return fail('unknown_action', 400);
    // The nonce is claimed before any effect, so a replayed request does nothing.
    if (!(await store.useNonce(envelope.data.nonce, action))) return fail('replayed_nonce', 409);
    await store.heartbeat(action);

    if (action === 'worker_snapshot') {
      const parsed = schemas.snapshot.safeParse(body);
      if (!parsed.success) return invalid(parsed);
      if (Date.parse(parsed.data.as_of) > now() + 5 * 60_000) return fail('as_of_in_future', 400);
      return ok(await store.saveSnapshot(parsed.data));
    }

    if (action === 'worker_submit') {
      const parsed = schemas.submit.safeParse(body);
      if (!parsed.success) return invalid(parsed);
      const item = parsed.data.item;
      let existing = await store.getProposal(item.id, true);
      if (!existing) {
        if (await store.insertProposal(item)) return ok({ id: item.id, digest: item.digest, status: 'pending' });
        existing = await store.getProposal(item.id, true);
      }
      if (!existing) return fail('internal_error', 500);
      if (existing.digest !== item.digest) return fail('digest_conflict', 409);
      if (CONTENT_KEYS.some((k) => existing![k] !== item[k])) return fail('content_conflict', 409);
      return ok({ id: existing.id, digest: existing.digest, status: existing.status });
    }

    if (action === 'worker_status') {
      const parsed = schemas.status.safeParse(body);
      if (!parsed.success) return invalid(parsed);
      const rows = parsed.data.ids.length ? await store.getStatuses(parsed.data.ids) : [];
      const statuses = await store.clientStatuses(rows.map((r) => r.client_id));
      await store.expireJobs();
      return ok({
        items: rows.map((r) => ({
          id: r.id, client_id: r.client_id, digest: r.digest, status: r.status,
          reviewer: r.reviewer, reviewer_id: r.reviewer_id ?? null, reviewed_at: r.reviewed_at, note: r.note,
          hold: holdReason(r.hold_reason, statuses[r.client_id]),
          client_active: isClientActive(statuses[r.client_id]),
        })),
        jobs_pending: await store.hasQueuedJobs(),
      });
    }

    if (action === 'worker_form_check') {
      const parsed = schemas.formCheck.safeParse(body);
      if (!parsed.success) return invalid(parsed);
      return ok(await formCheck(parsed.data as Parameters<typeof formCheck>[0]));
    }

    // Still-eligible pinned reviewers, so the workstation can name a plan's reviewer.
    if (action === 'worker_reviewers') return ok({ reviewers: await store.eligibleReviewers() });

    // Registers a verifier only. It decides nothing and touches no ad.
    if (action === 'worker_release_key') {
      const parsed = schemas.releaseKey.safeParse(body);
      if (!parsed.success) return invalid(parsed);
      const k = parsed.data;
      const life = Date.parse(k.expires_at) - now();
      if (life <= 0 || life > RELEASE_MAX_AGE_MS) return fail('expiry_invalid', 400);
      const result = await store.registerReleaseKey(k as Parameters<DeskStore['registerReleaseKey']>[0]);
      if (result === 'registered') return ok();
      const status = result === 'not_found' ? 404 : result === 'reviewer_not_eligible' ? 403 : result === 'expiry_invalid' ? 400 : 409;
      return fail(result, status);
    }

    if (action === 'worker_claim') {
      // A draft for a client that stopped being active is closed, not handed out.
      for (let i = 0; i < MAX_OUTSTANDING_JOBS; i++) {
        const job = await store.claimJob();
        if (!job) break;
        if (job.kind === 'draft') {
          const statuses = await store.clientStatuses([job.client_id!]);
          if (!isClientActive(statuses[job.client_id!])) {
            await store.finishJob(job.id, false, 'Not started: this client is not active in Reporting.', null);
            continue;
          }
        }
        const { id, kind, client_id, source_id, format, topic } = job;
        return ok({ job: { id, kind, client_id, source_id, format, topic } });
      }
      return ok({ job: null });
    }

    if (action === 'worker_finish') {
      const parsed = schemas.finish.safeParse(body);
      if (!parsed.success) return invalid(parsed);
      const { id, success, detail, proposal_id } = parsed.data;
      await store.expireJobs();
      const job = await store.getJob(id);
      if (!job) return fail('not_found', 404);
      if (job.status !== 'running') return fail('job_not_running', 409);
      if (proposal_id && !(await store.getProposal(proposal_id))) return fail('proposal_not_found', 404);
      if (!(await store.finishJob(id, success, plainDetail(detail), proposal_id))) return fail('job_not_running', 409);
      return ok({ id, status: success ? 'completed' : 'failed' });
    }

    const parsed = schemas.receipt.safeParse(body);
    if (!parsed.success) return invalid(parsed);
    const { id, digest, stage, detail } = parsed.data;
    const existing = await store.getProposal(id);
    if (!existing) return fail('not_found', 404);
    if (existing.digest !== digest) return fail('digest_conflict', 409);
    await store.appendReceipt(id, stage, detail, holdEffect(stage));
    return ok();
  }

  async function admin(action: string, body: any, req: Request): Promise<Response> {
    const auth = await deps.authorize(req);
    if (auth.ok === false) return fail(auth.error, auth.status);
    // Only a reviewer pinned when the desk was locked down, signed in on the
    // dashboard. Checked on every call, against the member's current name and role.
    if (auth.via !== 'dashboard_admin' || !auth.memberId) return fail('reviewer_not_allowed', 403);
    const reviewer = (await store.eligibleReviewers()).find((r) => r.id === auth.memberId && r.name === auth.memberName);
    if (!reviewer) return fail('reviewer_not_allowed', 403);
    if (!ADMIN_ACTIONS.includes(action)) return fail('unknown_action', 400);

    if (action === 'admin_overview') {
      const overview = await store.overview();
      const accounts = (overview.snapshot as { accounts?: Array<{ client_id: string }> } | null)?.accounts ?? [];
      const ids = [...new Set(accounts.map((a) => a.client_id))];
      const statuses = await store.clientStatuses(ids);
      return ok({ ...overview, active_client_ids: ids.filter((id) => isClientActive(statuses[id])) });
    }

    if (action === 'admin_jobs') {
      await store.expireJobs();
      return ok({ jobs: await store.listJobs() });
    }

    if (action === 'admin_enqueue') {
      const parsed = schemas.enqueue.safeParse(body);
      if (!parsed.success) return invalid(parsed);
      const r = parsed.data;
      let client: string | null = null;
      let sourceTitle: string | null = null;
      if (r.kind === 'draft') {
        // Only a client and reference the workstation itself reported can be requested.
        const snapshot = await store.currentSnapshot();
        if (!snapshot) return fail('no_snapshot', 409);
        const account = snapshot.accounts.find((a) => a.client_id === r.client_id);
        if (!account) return fail('unknown_client', 400);
        if (r.source_id) {
          const source = snapshot.sources.find((x) => x.id === r.source_id);
          if (!source) return fail('unknown_source', 400);
          sourceTitle = source.title;
        }
        const statuses = await store.clientStatuses([account.client_id]);
        if (!isClientActive(statuses[account.client_id])) return fail('client_not_active', 409);
        client = account.name;
      }
      const out = await store.enqueueJob({
        kind: r.kind, client_id: r.client_id, client, source_id: r.source_id, source_title: sourceTitle,
        format: r.format, topic: r.topic,
        actor: reviewer.name,
        actorId: reviewer.id,
      });
      if (out.result === 'queue_full' || out.result === 'cooldown') return fail(out.result, 429);
      return ok({ id: out.id, duplicate: out.result === 'duplicate' });
    }

    if (action === 'admin_list') {
      const parsed = schemas.list.safeParse(body);
      if (!parsed.success) return invalid(parsed);
      const page = await store.list(parsed.data as { status: DeskStatus; client_id?: string | null; offset: number; limit: number });
      const statuses = await store.clientStatuses(page.rows.map((r) => r.client_id));
      return ok({
        items: page.rows.map((r) => summary(r, statuses[r.client_id])),
        total: page.total, counts: page.counts, clients: page.clients,
      });
    }

    if (action === 'admin_detail') {
      const parsed = schemas.one.safeParse(body);
      if (!parsed.success) return invalid(parsed);
      const p = await store.getProposal(parsed.data.id);
      if (!p) return fail('not_found', 404);
      const statuses = await store.clientStatuses([p.client_id]);
      return ok({
        item: {
          ...summary(p, statuses[p.client_id]),
          primary: p.primary, cta: p.cta, disclosure: p.disclosure, rationale: p.rationale,
          source_url: p.source_url, scope: p.scope, note: p.note,
        },
        // Workstation notes can mention its own files; those never reach the website.
        events: (await store.events(p.id)).map((e) => ({ ...e, detail: maskLocalLinks(e.detail) })),
      });
    }

    if (action === 'admin_preview') {
      const parsed = schemas.preview.safeParse(body);
      if (!parsed.success) return invalid(parsed);
      const p = await store.getProposal(parsed.data.id, true);
      if (!p) return fail('not_found', 404);
      if (p.digest !== parsed.data.digest) return fail('digest_conflict', 409);
      return ok({ id: p.id, digest: p.digest, preview: p.preview });
    }

    const parsed = schemas.decide.safeParse(body);
    if (!parsed.success) return invalid(parsed);
    const { id, digest, decision, note, media_plan_ack, release_code } = parsed.data;
    const current = await store.getProposal(id);
    if (!current) return fail('not_found', 404);
    if (current.digest !== digest) return fail('digest_conflict', 409);
    if (current.status !== 'pending') return fail('already_decided', 409);
    let codeHash: string | null = null;
    if (decision === 'approved') {
      const spends = needsSpendAck(current.scope);
      if (spends && !media_plan_ack) return fail('media_plan_ack_required', 409);
      const statuses = await store.clientStatuses([current.client_id]);
      if (holdReason(current.hold_reason, statuses[current.client_id])) return fail('on_hold', 409);
      if (spends) {
        if (!release_code) return fail('release_code_required', 409);
        if (!RELEASE_CODE.test(release_code)) return fail('release_code_wrong', 409);
        codeHash = await sha256Hex(release_code);
      }
    }
    // The database repeats every check in the same transaction as the decision.
    const result = await store.decide({ id, digest, decision, note: note || null, reviewerId: reviewer.id, codeHash });
    if (result !== 'decided') return fail(result, result === 'reviewer_not_allowed' ? 403 : result === 'not_found' ? 404 : 409);
    const decided = (await store.getProposal(id))!;
    return ok({
      id: decided.id, digest: decided.digest, status: decided.status,
      reviewer: decided.reviewer, reviewed_at: decided.reviewed_at, note: decided.note,
    });
  }

  return async function handle(req: Request): Promise<Response> {
    if (req.method === 'OPTIONS') return new Response('ok', { headers: deps.cors });
    if (req.method !== 'POST') return fail('method_not_allowed', 405);
    let action = '';
    try {
      const raw = await readLimited(req);
      if (!raw) return fail('payload_too_large', 413);
      let body: any;
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return fail('invalid_json', 400);
      }
      if (!body || typeof body !== 'object' || Array.isArray(body) || typeof body.action !== 'string') {
        return fail('invalid_request', 400);
      }
      action = body.action;
      if (action.startsWith('worker_')) return await worker(action, body, raw, req);
      if (action.startsWith('admin_')) return await admin(action, body, req);
      return fail('unknown_action', 400);
    } catch (error) {
      const known = [...WORKER_ACTIONS, ...ADMIN_ACTIONS].includes(action) ? action : 'unknown';
      // Only the database error code: messages can echo row values.
      console.error('creative-desk failed', known, (error as { code?: string })?.code ?? 'error');
      return fail('internal_error', 500);
    }
  };
}
