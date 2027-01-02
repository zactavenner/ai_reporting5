/**
 * Creative Desk server rules. Synthetic keys, members and proposals only.
 * Runs the real request handler and the real authorizeOperator; the dashboard
 * token lookup and the database are stand-ins.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  createDeskHandler, makeSchemas, WORKSTATION_PUBLIC_JWK,
} from '../../supabase/functions/_shared/creativeDesk/handler';
import {
  isAllowedSourceUrl, launchType, receiptMilestone, type DeskJob,
} from '../../supabase/functions/_shared/creativeDesk/contract';
import type { DeskStore, ProposalRow } from '../../supabase/functions/_shared/creativeDesk/store';
import { base64UrlEncodeBytes } from '../../supabase/functions/_shared/dashboardTokenCore';

vi.mock('../../supabase/functions/_shared/dashboardToken.ts', () => ({
  readDashboardToken: (req: Request) => req.headers.get('x-dashboard-token'),
  verifyDashboardToken: async (token: string) =>
    ({
      'synthetic-admin': { id: 'm-admin', name: 'Synthetic Admin', role: 'admin' },
      'synthetic-member': { id: 'm-member', name: 'Synthetic Member', role: 'member' },
    })[token] ?? null,
}));

// The real role check, loaded at run time so the app's type check does not pull in edge-only code.
const { authorizeOperator } = await vi.importActual<any>('../../supabase/functions/_shared/operatorAuth');

const SERVICE_KEY = 'synthetic-service-role';
const NOW = Date.UTC(2027, 0, 1, 12);
const CLIENT = '11111111-1111-4111-8111-111111111111';
const DIGEST = 'a'.repeat(64);

let keys: CryptoKeyPair;
let publicJwk: any;

beforeAll(async () => {
  vi.stubGlobal('Deno', { env: { get: (k: string) => (k === 'SUPABASE_SERVICE_ROLE_KEY' ? SERVICE_KEY : 'synthetic') } });
  keys = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  publicJwk = await crypto.subtle.exportKey('jwk', keys.publicKey);
});

const JOB_ID = (n: number) => `55555555-5555-4555-8555-${String(n).padStart(12, '0')}`;
const SNAPSHOT = {
  accounts: [{ client_id: CLIENT, name: 'Synthetic Client', metric: 'Meta form actions', window: 'w', spend: 1, leads: 1, cpl: 1, prior_cpl: 1, target: 1, signal: 's', reason: 'r', coverage: 'c' }],
  sources: [{ id: 'fb-1', kind: 'paid' as const, title: 'Synthetic reference', url: 'https://facebook.com/x', signal: 's', format: 'f' }],
};

function setup(opts: { clientStatus?: string | null; jwk?: any } = {}) {
  const proposals = new Map<string, ProposalRow>();
  // The database owns dedup, cap, cooldown and expiry; this stand-in only moves requests along.
  const jobs: DeskJob[] = [];
  // null means the client is not in Reporting at all.
  const client = { status: opts.clientStatus === undefined ? 'active' : opts.clientStatus };
  const nonces = new Set<string>();
  const effects: string[] = [];
  const store: DeskStore = {
    useNonce: async (n) => !nonces.has(n) && !!nonces.add(n),
    heartbeat: async () => { effects.push('heartbeat'); },
    saveSnapshot: async (s) => ({ applied: true, as_of: s.as_of }),
    getProposal: async (id) => (proposals.has(id) ? { ...proposals.get(id)! } : null),
    insertProposal: async (item) => {
      effects.push('insert');
      proposals.set(item.id, { ...item, status: 'pending', reviewer: null, reviewed_at: null, note: null, hold_reason: null, submitted_at: new Date(NOW).toISOString() });
      return true;
    },
    getStatuses: async (ids) => ids.flatMap((id) => (proposals.has(id) ? [proposals.get(id)!] : [])),
    appendReceipt: async (id, _stage, detail, hold) => {
      if (hold) proposals.get(id)!.hold_reason = hold === 'hold' ? detail : null;
    },
    overview: async () => ({}),
    list: async () => ({ rows: [], total: 0, counts: { pending: 0, approved: 0, changes: 0, rejected: 0 }, clients: [] }),
    events: async () => [],
    clientStatuses: async (ids) => (client.status === null ? {} : Object.fromEntries(ids.map((id) => [id, client.status]))),
    decide: async (d) => {
      const p = proposals.get(d.id);
      if (!p || p.status !== 'pending' || p.digest !== d.digest || (d.decision === 'approved' && p.hold_reason)) return null;
      Object.assign(p, { status: d.decision, reviewer: d.reviewer, note: d.note, reviewed_at: new Date(NOW).toISOString() });
      return { ...p };
    },
    currentSnapshot: async () => SNAPSHOT,
    expireJobs: async () => {},
    enqueueJob: async ({ actor, actorId: _id, ...job }) => {
      const id = JOB_ID(jobs.length + 1);
      jobs.push({ ...job, id, status: 'queued', requested_by: actor, requested_at: '', claimed_at: null, finished_at: null, detail: '', proposal_id: null });
      return { result: 'queued', id };
    },
    claimJob: async () => {
      const job = jobs.find((j) => j.status === 'queued');
      if (!job) return null;
      job.status = 'running';
      return { ...job };
    },
    getJob: async (id) => jobs.find((j) => j.id === id) ?? null,
    finishJob: async (id, success, detail, proposal_id) => {
      const job = jobs.find((j) => j.id === id && j.status === 'running');
      if (job) Object.assign(job, { status: success ? 'completed' : 'failed', detail, proposal_id });
      return !!job;
    },
    hasQueuedJobs: async () => jobs.some((j) => j.status === 'queued'),
    listJobs: async () => jobs,
  };
  const operatorDb = {
    from: () => ({
      select: (_c: string, o?: { head?: boolean }) =>
        o?.head
          ? Promise.resolve({ count: 1, error: null })
          : { eq: (_k: string, userId: string) => ({ maybeSingle: async () => ({ data: userId === 'u-allowed' ? { user_id: userId } : null }) }) },
    }),
  };
  // Stand-in for Supabase Auth: the bearer token "jwt:<user>" is that user.
  const createClient = (_u: string, _k: string, cfg: any) => ({
    auth: {
      getClaims: async () => {
        const token = String(cfg.global.headers.Authorization).slice(7);
        return token.startsWith('jwt:') ? { data: { claims: { sub: token.slice(4) } }, error: null } : { data: null, error: new Error('bad') };
      },
    },
  });
  const handle = createDeskHandler({
    store,
    schemas: makeSchemas(z),
    publicJwk: opts.jwk ?? publicJwk,
    cors: {},
    now: () => NOW,
    authorize: (req) => authorizeOperator(req, operatorDb, createClient),
  });
  const send = async (body: string, headers: Record<string, string> = {}) => {
    const res = await handle(new Request('http://desk.test/', { method: 'POST', headers, body }));
    return { status: res.status, body: await res.json() };
  };
  const sign = async (body: string, key = keys.privateKey) =>
    base64UrlEncodeBytes(new Uint8Array(await crypto.subtle.sign({ name: 'Ed25519' }, key, new TextEncoder().encode(body))));
  const workerBody = (payload: object, over: object = {}) =>
    JSON.stringify({ ts: NOW, nonce: crypto.randomUUID(), ...payload, ...over });
  const worker = async (payload: object, over: object = {}) => {
    const body = workerBody(payload, over);
    return send(body, { 'x-desk-signature': await sign(body) });
  };
  const admin = (payload: object, headers: Record<string, string> = { 'x-dashboard-token': 'synthetic-admin' }) =>
    send(JSON.stringify(payload), headers);
  return { send, sign, worker, workerBody, admin, proposals, effects, nonces, jobs, client };
}

const item = (over: object = {}) => ({
  id: '33333333-3333-4333-8333-333333333333', client_id: CLIENT, client: 'Synthetic Client', digest: DIGEST, version: 1,
  headline: 'Headline', primary: 'Primary', cta: 'Learn more', disclosure: 'Disclosure', rationale: 'Why',
  source_url: '', format: 'feed', preview: 'data:image/jpeg;base64,/9j/AA==', scope: 'REVIEW ONLY - synthetic', ...over,
});
const submit = (over: object = {}) => ({ action: 'worker_submit', item: item(over) });
const approve = { action: 'admin_decide', id: item().id, digest: DIGEST, decision: 'approved' };

describe('workstation signatures', () => {
  it('accepts a signature over the exact bytes and nothing else', async () => {
    const desk = setup();
    const body = desk.workerBody(submit());
    const signature = await desk.sign(body);
    const other = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])) as CryptoKeyPair;

    for (const [sent, header] of [
      [body.replace('Headline', 'Headlinf'), signature],
      [`${body} `, signature],
      [body, await desk.sign(body, other.privateKey)],
      [body, ''],
    ]) {
      expect((await desk.send(sent, header ? { 'x-desk-signature': header } : {})).status).toBe(401);
    }
    expect(desk.effects).toEqual([]);
    expect(desk.nonces.size).toBe(0);
    expect((await desk.send(body, { 'x-desk-signature': signature })).body).toMatchObject({ ok: true, status: 'pending' });
  });

  it('trusts only the configured workstation key in production', async () => {
    const desk = setup({ jwk: WORKSTATION_PUBLIC_JWK });
    expect(await desk.worker(submit())).toMatchObject({ status: 401, body: { error: 'invalid_signature' } });
  });

  it('rejects clocks more than 120 seconds away', async () => {
    const desk = setup();
    const status = { action: 'worker_status', ids: [] };
    expect((await desk.worker(status, { ts: NOW - 121_000 })).status).toBe(401);
    expect((await desk.worker(status, { ts: NOW + 121_000 })).status).toBe(401);
    expect((await desk.worker(status, { ts: NOW - 119_000 })).status).toBe(200);
  });

  it('refuses a replayed request before it has any effect', async () => {
    const desk = setup();
    const body = desk.workerBody({ action: 'worker_status', ids: [] });
    const headers = { 'x-desk-signature': await desk.sign(body) };
    expect((await desk.send(body, headers)).status).toBe(200);
    expect((await desk.send(body, headers)).status).toBe(409);
    expect(desk.effects).toEqual(['heartbeat']);
  });

  it('can never record a decision', async () => {
    const desk = setup();
    await desk.worker(submit());
    const body = desk.workerBody(approve);
    expect((await desk.send(body, { 'x-desk-signature': await desk.sign(body) })).status).toBe(401);
    expect(desk.proposals.get(item().id)!.status).toBe('pending');
  });
});

describe('reviewer roles', () => {
  it.each([
    ['anonymous', {}, 401],
    ['a forged dashboard token', { 'x-dashboard-token': 'forged' }, 401],
    ['a non-admin member', { 'x-dashboard-token': 'synthetic-member' }, 403],
    ['the service role', { Authorization: `Bearer ${SERVICE_KEY}` }, 403],
    ['a signed-in user who is not allowlisted', { Authorization: 'Bearer jwt:u-other' }, 403],
  ])('rejects %s', async (_name, headers, status) => {
    const desk = setup();
    await desk.worker(submit());
    for (const call of [{ action: 'admin_list' }, { action: 'admin_preview', id: item().id, digest: DIGEST }, approve]) {
      const res = await desk.admin(call, headers as Record<string, string>);
      expect(res.status).toBe(status);
      expect(res.body.ok).toBe(false);
    }
    expect(desk.proposals.get(item().id)!.status).toBe('pending');
  });

  it('accepts an allowlisted user', async () => {
    const res = await setup().admin({ action: 'admin_list' }, { Authorization: 'Bearer jwt:u-allowed' });
    expect(res.status).toBe(200);
  });
});

describe('proposals and decisions', () => {
  it('returns the current status for an exact duplicate and 409 for a conflict', async () => {
    const desk = setup();
    await desk.worker(submit());
    expect((await desk.worker(submit())).body).toMatchObject({ ok: true, status: 'pending' });
    expect((await desk.worker(submit({ digest: 'b'.repeat(64) }))).status).toBe(409);
    expect((await desk.worker(submit({ headline: 'Edited' }))).status).toBe(409);
  });

  it('decides once, only for the exact version, with the reviewer recorded', async () => {
    const desk = setup();
    await desk.worker(submit());
    expect((await desk.admin({ ...approve, digest: 'b'.repeat(64) })).status).toBe(409);
    expect((await desk.admin(approve)).body).toMatchObject({ status: 'approved', reviewer: 'Synthetic Admin' });
    expect((await desk.admin({ ...approve, decision: 'rejected', note: 'no' })).body.error).toBe('already_decided');
  });

  it('needs a note to request changes or reject', async () => {
    const desk = setup();
    await desk.worker(submit());
    expect((await desk.admin({ ...approve, decision: 'changes' })).status).toBe(400);
    expect((await desk.admin({ ...approve, decision: 'rejected', note: '  ' })).status).toBe(400);
    expect((await desk.admin({ ...approve, decision: 'changes', note: 'Tighten it' })).status).toBe(200);
  });

  it('blocks approval while the workstation holds the creative', async () => {
    const desk = setup();
    await desk.worker(submit());
    const receipt = { action: 'worker_receipt', id: item().id, digest: DIGEST, detail: 'wait' };
    await desk.worker({ ...receipt, stage: 'hold' });
    expect((await desk.admin(approve)).body.error).toBe('on_hold');
    await desk.worker({ ...receipt, stage: 'released' });
    expect((await desk.admin(approve)).status).toBe(200);
  });

  it('blocks approval for a paused client', async () => {
    const desk = setup({ clientStatus: 'paused' });
    await desk.worker(submit());
    expect((await desk.admin(approve)).body.error).toBe('on_hold');
  });

  it('allows only HTTPS Facebook, TikTok and YouTube source links', () => {
    for (const ok of ['https://facebook.com/x', 'https://www.tiktok.com/@a', 'https://m.youtube.com/watch?v=1']) {
      expect(isAllowedSourceUrl(ok), ok).toBe(true);
    }
    for (const bad of [
      'http://facebook.com/x', 'https://facebook.com.evil.test/x', 'https://evilfacebook.com', 'https://user@youtube.com/',
      'https://youtu.be/1', 'javascript:alert(1)', 'https:\\\\facebook.com',
    ]) {
      expect(isAllowedSourceUrl(bad), bad).toBe(false);
    }
  });
});

describe('client and hold status given to the workstation', () => {
  const status = { action: 'worker_status', ids: [item().id] };
  it.each([
    ['active', null, true],
    ['paused', 'This client is paused in Reporting', false],
    ['onboarding', 'This client is not active in Reporting', false],
    ['inactive', 'This client is not active in Reporting', false],
    ['archived', 'This client is not active in Reporting', false],
    [null, 'This client was not found in Reporting', false],
  ])('client %s', async (clientStatus, hold, active) => {
    const desk = setup({ clientStatus });
    await desk.worker(submit());
    const res = await desk.worker(status);
    expect(res.body.items[0]).toMatchObject({ hold, client_active: active });
    expect(res.body.jobs_pending).toBe(false);
    expect((await desk.admin(approve)).status).toBe(active ? 200 : 409);
  });

  it('keeps reporting a hold or pause that arrives after approval', async () => {
    const desk = setup();
    await desk.worker(submit());
    await desk.admin(approve);
    desk.client.status = 'paused';
    expect((await desk.worker(status)).body.items[0]).toMatchObject({ status: 'approved', client_active: false, hold: 'This client is paused in Reporting' });
    desk.client.status = 'active';
    await desk.worker({ action: 'worker_receipt', id: item().id, digest: DIGEST, stage: 'hold', detail: 'compliance' });
    expect((await desk.worker(status)).body.items[0]).toMatchObject({ client_active: true, hold: 'compliance' });
  });
});

describe('media plan approvals', () => {
  it.each(['MEDIA PLAN - synthetic', 'Anything else'])('needs the spend acknowledgement for "%s"', async (scope) => {
    const desk = setup();
    await desk.worker(submit({ scope }));
    expect((await desk.admin(approve)).body.error).toBe('media_plan_ack_required');
    expect(desk.proposals.get(item().id)!.status).toBe('pending');
    expect((await desk.admin({ ...approve, media_plan_ack: true })).body.status).toBe('approved');
  });

  it('labels the launch type and separates Meta acceptance from delivery', () => {
    expect(launchType('REVIEW ONLY concept')).toBe('concept');
    expect(launchType('MEDIA PLAN v2')).toBe('media_plan');
    expect(launchType('review only')).toBe('unstated');
    expect(receiptMilestone('meta_accepted')).toBe('accepted');
    expect(receiptMilestone('delivering')).toBe('delivering');
    expect(receiptMilestone('not_delivering')).toBeNull();
    expect(receiptMilestone('staged')).toBeNull();
  });
});

describe('work requests', () => {
  const enqueue = (over: object) => ({ action: 'admin_enqueue', ...over });
  const draft = { kind: 'draft', client_id: CLIENT, format: 'portrait', source_id: 'fb-1' };
  const claim = { action: 'worker_claim' };

  it.each([
    ['anonymous', {}, 401],
    ['a non-admin member', { 'x-dashboard-token': 'synthetic-member' }, 403],
    ['the service role', { Authorization: `Bearer ${SERVICE_KEY}` }, 403],
  ])('cannot be added or listed by %s', async (_name, headers, status) => {
    const desk = setup();
    for (const call of [enqueue({ kind: 'cycle' }), { action: 'admin_jobs' }]) {
      expect((await desk.admin(call, headers as Record<string, string>)).status).toBe(status);
    }
    expect(desk.jobs).toHaveLength(0);
  });

  it('cannot be added by the workstation, or claimed or finished without its signature', async () => {
    const desk = setup();
    const body = desk.workerBody(enqueue({ kind: 'cycle' }));
    expect((await desk.send(body, { 'x-desk-signature': await desk.sign(body) })).status).toBe(401);
    for (const call of [claim, { action: 'worker_finish', id: JOB_ID(1), success: true, detail: '', proposal_id: null }]) {
      const res = await desk.send(desk.workerBody(call), { 'x-dashboard-token': 'synthetic-admin' });
      expect(res.status).toBe(401);
    }
    expect(desk.jobs).toHaveLength(0);
  });

  it.each([
    ['a launch', { kind: 'launch' }],
    ['a command', { kind: 'cycle', command: 'rm -rf' }],
    ['a typed search', { kind: 'paid', topic: 'john smith phone number' }],
    ['research without a topic', { kind: 'organic' }],
    ['a topic on a cycle', { kind: 'cycle', topic: 'private equity' }],
    ['a draft without a shape', { kind: 'draft', client_id: CLIENT }],
    ['a client the report does not list', { ...draft, client_id: '99999999-9999-4999-8999-999999999999' }],
    ['a reference the report does not list', { ...draft, source_id: 'nope' }],
  ])('rejects %s', async (_name, request) => {
    const desk = setup();
    expect((await desk.admin(enqueue(request))).status).toBe(400);
    expect(desk.jobs).toHaveLength(0);
  });

  it.each(['paused', 'onboarding', null])('refuses a draft for a %s client', async (clientStatus) => {
    const desk = setup({ clientStatus });
    expect((await desk.admin(enqueue(draft))).body.error).toBe('client_not_active');
  });

  it('is handed to the workstation once, with exactly the contract fields, and records who asked', async () => {
    const desk = setup();
    expect((await desk.admin(enqueue(draft))).status).toBe(200);
    expect(desk.jobs[0].requested_by).toBe('Synthetic Admin');
    expect((await desk.worker({ action: 'worker_status', ids: [] })).body.jobs_pending).toBe(true);
    expect((await desk.worker(claim)).body).toEqual({
      ok: true,
      job: { id: JOB_ID(1), kind: 'draft', client_id: CLIENT, source_id: 'fb-1', format: 'portrait', topic: null },
    });
    expect((await desk.worker(claim)).body).toEqual({ ok: true, job: null });
  });

  it('is closed instead of handed out when the client stopped being active', async () => {
    const desk = setup();
    await desk.admin(enqueue(draft));
    desk.client.status = 'paused';
    expect((await desk.worker(claim)).body.job).toBeNull();
    expect(desk.jobs[0]).toMatchObject({ status: 'failed' });
  });

  it('records one outcome, on a running request only, without links or markup', async () => {
    const desk = setup();
    await desk.worker(submit());
    await desk.admin(enqueue({ kind: 'cycle' }));
    const finish = { action: 'worker_finish', id: JOB_ID(1), success: true, detail: '', proposal_id: null };
    expect((await desk.worker(finish)).body.error).toBe('job_not_running');
    await desk.worker(claim);
    expect((await desk.worker({ ...finish, detail: 'x'.repeat(501) })).status).toBe(400);
    expect((await desk.worker({ ...finish, proposal_id: '99999999-9999-4999-8999-999999999999' })).status).toBe(404);
    const done = await desk.worker({
      ...finish, proposal_id: item().id, detail: '<a href="https://evil.test">See</a> https://evil.test/x www.evil.test',
    });
    expect(done.status).toBe(200);
    expect(desk.jobs[0]).toMatchObject({ status: 'completed', proposal_id: item().id, detail: 'See [link removed] [link removed]' });
    expect((await desk.worker({ ...finish, success: false })).status).toBe(409);
    expect(desk.proposals.get(item().id)!.status).toBe('pending');
  });
});
