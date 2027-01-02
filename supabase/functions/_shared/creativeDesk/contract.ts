// Creative Desk contract shared by the `creative-desk` function and the review page.
// Dependency-free: no Deno globals, safe to import from the browser.

export const DESK_STATUSES = ['pending', 'approved', 'changes', 'rejected'] as const;
export type DeskStatus = (typeof DESK_STATUSES)[number];
export type DeskDecision = Exclude<DeskStatus, 'pending'>;

const SOURCE_DOMAINS = ['facebook.com', 'tiktok.com', 'youtube.com'];

/** External inspiration links: HTTPS on Facebook, TikTok or YouTube (and subdomains) only. */
export function isAllowedSourceUrl(value: string): boolean {
  if (typeof value !== 'string' || /[\s\\]/.test(value) || !/^https:\/\//i.test(value)) return false;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return false;
    return SOURCE_DOMAINS.some((d) => url.hostname === d || url.hostname.endsWith(`.${d}`));
  } catch {
    return false;
  }
}

export interface DeskAccount {
  client_id: string; name: string; metric: string; window: string;
  spend: number | null; leads: number | null; cpl: number | null; prior_cpl: number | null; target: number | null;
  signal: string; reason: string; coverage: string;
}

export interface DeskSource {
  id: string; kind: 'paid' | 'organic'; title: string; url: string; signal: string; format: string;
}

export interface DeskSummary {
  id: string; client_id: string; client: string; digest: string; version: number;
  headline: string; format: string; status: DeskStatus; submitted_at: string;
  reviewer: string | null; reviewed_at: string | null; hold: string | null;
}

export interface DeskDetail extends DeskSummary {
  primary: string; cta: string; disclosure: string; rationale: string;
  source_url: string; scope: string; note: string | null;
}

export const JOB_KINDS = ['refresh', 'cycle', 'paid', 'organic', 'draft'] as const;
export type DeskJobKind = (typeof JOB_KINDS)[number];
export type DeskJobStatus = 'queued' | 'running' | 'completed' | 'failed';
export const DRAFT_FORMATS = ['square', 'portrait'] as const;
export type DeskDraftFormat = (typeof DRAFT_FORMATS)[number];
/** The only public search queries that can be requested. The database holds the same list. */
export const RESEARCH_TOPICS = [
  'accredited investors', 'real estate investing', 'private equity', 'commercial real estate',
  'energy investing', 'capital raising', 'freight investing',
] as const;
export type DeskTopic = (typeof RESEARCH_TOPICS)[number];
/** Queued plus running. Enforced in the database. */
export const MAX_OUTSTANDING_JOBS = 5;

export interface DeskJob {
  id: string; kind: DeskJobKind; status: DeskJobStatus;
  client_id: string | null; client: string | null; source_id: string | null; source_title: string | null;
  format: DeskDraftFormat | null; topic: DeskTopic | null;
  requested_by: string; requested_at: string; claimed_at: string | null; finished_at: string | null;
  detail: string; proposal_id: string | null;
}

export type LaunchType = 'concept' | 'media_plan' | 'unstated';

export function launchType(scope: string): LaunchType {
  if (scope.startsWith('REVIEW ONLY')) return 'concept';
  if (scope.trimStart().toUpperCase().startsWith('MEDIA PLAN')) return 'media_plan';
  return 'unstated';
}

/** Anything not clearly concept-only needs the reviewer to acknowledge possible spend. */
export const needsSpendAck = (scope: string) => launchType(scope) !== 'concept';

/** Workstation receipt stages that mean Meta took the ad, or that it is actually delivering. */
export function receiptMilestone(stage: string): 'accepted' | 'delivering' | null {
  const s = stage.trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (['meta_accepted', 'accepted'].includes(s)) return 'accepted';
  if (['delivering', 'delivery_confirmed'].includes(s)) return 'delivering';
  return null;
}

export interface DeskEvent {
  kind: 'submitted' | 'decision' | 'receipt'; stage: string; detail: string; actor: string; created_at: string;
}
