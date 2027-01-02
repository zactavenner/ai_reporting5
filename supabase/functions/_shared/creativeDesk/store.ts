// Database access for Creative Desk. Only creative_desk_* tables are written.
// Read-only elsewhere: client status and ad account ids, the synced lead form
// receipt (status and sync time), and, inside a database function, whether each
// pinned reviewer's member name and role are unchanged. No tokens or raw payloads.
// Release code hashes can be written through a function but never read.
import type {
  DeskAccount, DeskDecision, DeskDraftFormat, DeskEvent, DeskJob, DeskJobKind, DeskSource, DeskStatus, DeskTopic,
} from './contract.ts';

export interface ProposalContent {
  id: string; client_id: string; client: string; digest: string; version: number;
  headline: string; primary: string; cta: string; disclosure: string; rationale: string;
  source_url: string; format: string; preview: string; scope: string;
}

export interface ProposalRow extends Omit<ProposalContent, 'preview'> {
  preview?: string;
  status: DeskStatus; reviewer: string | null; reviewed_at: string | null; note: string | null;
  hold_reason: string | null; submitted_at: string; reviewer_id?: string | null;
}

export interface DeskReviewer { id: string; name: string }

export interface ReleaseKey { id: string; digest: string; reviewer_id: string; code_hash: string; expires_at: string }

export type ReleaseKeyResult =
  | 'registered' | 'not_found' | 'digest_conflict' | 'not_pending' | 'not_media_plan' | 'reviewer_not_eligible'
  | 'client_not_active' | 'expiry_invalid' | 'release_key_conflict';

export type DecideResult =
  | 'decided' | 'not_found' | 'digest_conflict' | 'already_decided' | 'reviewer_not_allowed' | 'on_hold'
  | 'release_code_required' | 'release_unavailable' | 'release_code_expired' | 'release_code_wrong';

export interface NewJob {
  kind: DeskJobKind; client_id: string | null; client: string | null; source_id: string | null;
  source_title: string | null; format: DeskDraftFormat | null; topic: DeskTopic | null; actor: string; actorId: string;
}

export interface FormReceipt {
  /** Up to two rows, so an ambiguous match is visible. */
  forms: Array<{ status: string | null; last_synced_at: string | null }>;
  client: { status: string | null; meta_ad_account_id: string | null; meta_ad_account_ids: string[] | null } | null;
  roster: Array<{ client_id: string; provider: string; provider_account_id: string; status: string; rollup_enabled: boolean }>;
}

export interface DeskStore {
  formReceipt(clientId: string, pageId: string, formId: string): Promise<FormReceipt>;
  useNonce(nonce: string, action: string): Promise<boolean>;
  heartbeat(action: string): Promise<void>;
  saveSnapshot(s: { as_of: string; accounts: DeskAccount[]; sources: DeskSource[] }): Promise<{ applied: boolean; as_of: string }>;
  getProposal(id: string, withPreview?: boolean): Promise<ProposalRow | null>;
  /** False when the id already exists. */
  insertProposal(item: ProposalContent): Promise<boolean>;
  getStatuses(ids: string[]): Promise<ProposalRow[]>;
  appendReceipt(id: string, stage: string, detail: string, hold: 'hold' | 'release' | null): Promise<void>;
  overview(): Promise<Record<string, unknown>>;
  list(f: { status: DeskStatus; client_id?: string | null; offset: number; limit: number }): Promise<{
    rows: ProposalRow[]; total: number; counts: Record<DeskStatus, number>; clients: Array<{ client_id: string; client: string }>;
  }>;
  events(id: string): Promise<DeskEvent[]>;
  clientStatuses(ids: string[]): Promise<Record<string, string | null>>;
  /** Pinned reviewers whose member name and role are still exactly as pinned. */
  eligibleReviewers(): Promise<DeskReviewer[]>;
  /** Stores a verifier for one pending media plan version. Immutable once stored. */
  registerReleaseKey(key: ReleaseKey): Promise<ReleaseKeyResult>;
  /** Atomic: the only way a creative leaves pending. */
  decide(d: { id: string; digest: string; decision: DeskDecision; note: string | null; reviewerId: string; codeHash: string | null }): Promise<DecideResult>;
  currentSnapshot(): Promise<{ accounts: DeskAccount[]; sources: DeskSource[] } | null>;
  expireJobs(): Promise<void>;
  /** Atomic dedup, cap and cooldown. */
  enqueueJob(job: NewJob): Promise<{ result: 'queued' | 'duplicate' | 'queue_full' | 'cooldown'; id?: string }>;
  /** Atomic: the oldest queued request becomes running and is never handed out again. */
  claimJob(): Promise<DeskJob | null>;
  getJob(id: string): Promise<DeskJob | null>;
  /** False unless the request was still running. */
  finishJob(id: string, success: boolean, detail: string, proposalId: string | null): Promise<boolean>;
  hasQueuedJobs(): Promise<boolean>;
  listJobs(): Promise<DeskJob[]>;
}

const PROPOSALS = 'creative_desk_proposals';
const JOBS = 'creative_desk_jobs';
const JOB_COLUMNS =
  'id,kind,status,client_id,client,source_id,source_title,format,topic,requested_by,requested_at,claimed_at,finished_at,detail,proposal_id';
const COLUMNS =
  'id,client_id,client,digest,version,headline,primary:primary_text,cta,disclosure,rationale,source_url,format,scope,status,reviewer,reviewed_at,note,hold_reason,submitted_at';

function check<T extends { error: any }>(result: T): T {
  if (result.error) throw result.error;
  return result;
}

export function createSupabaseStore(sb: any): DeskStore {
  return {
    async useNonce(nonce, action) {
      // Nonces older than an hour are useless: the 120s clock check already rejects them.
      check(await sb.from('creative_desk_nonces').delete().lt('received_at', new Date(Date.now() - 3600_000).toISOString()));
      const { error } = await sb.from('creative_desk_nonces').insert({ nonce, action });
      if (error?.code === '23505') return false;
      if (error) throw error;
      return true;
    },

    async heartbeat(action) {
      check(await sb.from('creative_desk_worker').upsert({ id: 1, last_action: action }, { onConflict: 'id' }));
    },

    async saveSnapshot({ as_of, accounts, sources }) {
      const row = { as_of, accounts, sources };
      const replace = async () =>
        check<any>(await sb.from('creative_desk_snapshot').update(row).eq('id', 1).lte('as_of', as_of).select('as_of')).data?.length > 0;
      if (await replace()) return { applied: true, as_of };
      const first = check<any>(
        await sb.from('creative_desk_snapshot').upsert({ id: 1, ...row }, { onConflict: 'id', ignoreDuplicates: true }).select('as_of'),
      );
      if (first.data?.length || (await replace())) return { applied: true, as_of };
      const current = check<any>(await sb.from('creative_desk_snapshot').select('as_of').eq('id', 1).single());
      return { applied: false, as_of: current.data.as_of };
    },

    async getProposal(id, withPreview = false) {
      const res = check<any>(
        await sb.from(PROPOSALS).select(withPreview ? `${COLUMNS},preview` : COLUMNS).eq('id', id).maybeSingle(),
      );
      return res.data ?? null;
    },

    async insertProposal({ primary, ...item }) {
      const { error } = await sb.from(PROPOSALS).insert({ ...item, primary_text: primary });
      if (error?.code === '23505') return false;
      if (error) throw error;
      return true;
    },

    async getStatuses(ids) {
      return check<any>(await sb.from(PROPOSALS).select('id,client_id,digest,status,reviewer,reviewer_id,reviewed_at,note,hold_reason').in('id', ids)).data ?? [];
    },

    async appendReceipt(id, stage, detail, hold) {
      const setHold = async (hold_reason: string | null) =>
        check(await sb.from(PROPOSALS).update({ hold_reason }).eq('id', id));
      // Order fails safe: place a hold before logging it, log a release before lifting it.
      if (hold === 'hold') await setHold(detail.trim() || 'Held by the workstation');
      check(await sb.from('creative_desk_events').insert({ proposal_id: id, kind: 'receipt', stage, detail, actor: 'workstation' }));
      if (hold === 'release') await setHold(null);
    },

    async overview() {
      const snapshot = check<any>(
        await sb.from('creative_desk_snapshot').select('as_of,received_at,accounts,sources').eq('id', 1).maybeSingle(),
      );
      const worker = check<any>(await sb.from('creative_desk_worker').select('last_contact_at').eq('id', 1).maybeSingle());
      return {
        snapshot: snapshot.data ?? null,
        last_contact_at: worker.data?.last_contact_at ?? null,
        server_time: new Date().toISOString(),
      };
    },

    async list({ status, client_id, offset, limit }) {
      const scoped = (q: any) => (client_id ? q.eq('client_id', client_id) : q);
      const counts = {} as Record<DeskStatus, number>;
      await Promise.all(
        (['pending', 'approved', 'changes', 'rejected'] as DeskStatus[]).map(async (s) => {
          counts[s] = check<any>(await scoped(sb.from(PROPOSALS).select('id', { count: 'exact', head: true }).eq('status', s))).count ?? 0;
        }),
      );
      const rows = offset >= counts[status]
        ? []
        : check<any>(
            await scoped(sb.from(PROPOSALS).select(COLUMNS).eq('status', status))
              .order('submitted_at', { ascending: false }).order('id').range(offset, offset + limit - 1),
          ).data ?? [];

      const clients = new Map<string, string>();
      for (let from = 0; from < 20_000;) {
        const batch = check<any>(
          await sb.from(PROPOSALS).select('client_id,client').order('submitted_at', { ascending: false }).order('id').range(from, from + 999),
        ).data ?? [];
        if (!batch.length) break;
        for (const r of batch) if (!clients.has(r.client_id)) clients.set(r.client_id, r.client);
        from += batch.length;
      }
      return {
        rows,
        total: counts[status],
        counts,
        clients: [...clients].map(([id, client]) => ({ client_id: id, client })).sort((a, b) => a.client.localeCompare(b.client)),
      };
    },

    async events(id) {
      const res = check<any>(
        await sb.from('creative_desk_events').select('kind,stage,detail,actor,created_at').eq('proposal_id', id)
          .order('id', { ascending: false }).limit(100),
      );
      return res.data ?? [];
    },

    async clientStatuses(ids) {
      if (!ids.length) return {};
      const res = check<any>(await sb.from('clients').select('id,status').in('id', [...new Set(ids)]));
      return Object.fromEntries((res.data ?? []).map((c: any) => [c.id, c.status]));
    },

    async eligibleReviewers() {
      return check<any>(await sb.rpc('creative_desk_eligible_reviewers')).data ?? [];
    },

    async registerReleaseKey(k) {
      return check<any>(await sb.rpc('creative_desk_register_release_key', {
        p_id: k.id, p_digest: k.digest, p_reviewer_id: k.reviewer_id, p_code_hash: k.code_hash, p_expires_at: k.expires_at,
      })).data;
    },

    async decide({ id, digest, decision, note, reviewerId, codeHash }) {
      return check<any>(await sb.rpc('creative_desk_decide', {
        p_id: id, p_digest: digest, p_decision: decision, p_note: note, p_reviewer_id: reviewerId, p_code_hash: codeHash,
      })).data;
    },

    async formReceipt(clientId, pageId, formId) {
      const [forms, client, roster] = await Promise.all([
        sb.from('meta_lead_forms').select('status,last_synced_at')
          .eq('client_id', clientId).eq('meta_page_id', pageId).eq('meta_form_id', formId).limit(2),
        sb.from('clients').select('status,meta_ad_account_id,meta_ad_account_ids').eq('id', clientId).maybeSingle(),
        sb.from('client_ad_accounts').select('client_id,provider,provider_account_id,status,rollup_enabled')
          .eq('client_id', clientId).eq('provider', 'meta').order('id').limit(500),
      ]);
      return {
        forms: check<any>(forms).data ?? [],
        client: check<any>(client).data ?? null,
        roster: check<any>(roster).data ?? [],
      };
    },

    async currentSnapshot() {
      const res = check<any>(await sb.from('creative_desk_snapshot').select('accounts,sources').eq('id', 1).maybeSingle());
      return res.data ?? null;
    },

    async expireJobs() {
      check(await sb.rpc('creative_desk_expire_jobs'));
    },

    async enqueueJob(j) {
      return check<any>(await sb.rpc('creative_desk_enqueue_job', {
        p_kind: j.kind, p_client_id: j.client_id, p_client: j.client, p_source_id: j.source_id,
        p_source_title: j.source_title, p_format: j.format, p_topic: j.topic, p_actor: j.actor, p_actor_id: j.actorId,
      })).data;
    },

    async claimJob() {
      return check<any>(await sb.rpc('creative_desk_claim_job')).data?.[0] ?? null;
    },

    async getJob(id) {
      return check<any>(await sb.from(JOBS).select(JOB_COLUMNS).eq('id', id).maybeSingle()).data ?? null;
    },

    async finishJob(id, success, detail, proposalId) {
      const res = check<any>(
        await sb.from(JOBS).update({ status: success ? 'completed' : 'failed', detail, proposal_id: proposalId })
          .eq('id', id).eq('status', 'running').select('id'),
      );
      return res.data?.length > 0;
    },

    async hasQueuedJobs() {
      return (check<any>(await sb.from(JOBS).select('id', { count: 'exact', head: true }).eq('status', 'queued')).count ?? 0) > 0;
    },

    async listJobs() {
      return check<any>(
        await sb.from(JOBS).select(JOB_COLUMNS).order('requested_at', { ascending: false }).order('id').limit(20),
      ).data ?? [];
    },
  };
}
