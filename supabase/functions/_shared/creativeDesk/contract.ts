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
export const DRAFT_FORMATS = ['square', 'portrait', 'story'] as const;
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

/** A release code is 32 random bytes as unpadded base64url. */
export const RELEASE_CODE = /^[A-Za-z0-9_-]{43}$/;

/** Display labels for workstation receipt stages. Labels only: a receipt never changes a decision. */
export const LIFECYCLE_LABEL = {
  media_check: 'Media plan check',
  staged_paused: 'Staged in Meta, paused — not running',
  meta_accepted: 'Accepted by Meta — not proof of delivery',
  delivering: 'Delivery verified by workstation',
  learning: 'Learning phase',
  outcome: 'Outcome update',
  stopped: 'Stopped — not running',
} as const;
export type LifecycleStage = keyof typeof LIFECYCLE_LABEL;

export function lifecycleStage(stage: string): LifecycleStage | null {
  const s = stage.trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (s === 'accepted') return 'meta_accepted';
  if (s === 'delivery_confirmed') return 'delivering';
  return Object.prototype.hasOwnProperty.call(LIFECYCLE_LABEL, s) ? (s as LifecycleStage) : null;
}

/** Removes links and file paths that only work on someone's own computer or network. */
export function maskLocalLinks(value: string): string {
  return value
    .replace(/\bfile:\S+/gi, '[local link removed]')
    .replace(
      /\b(?:https?:\/\/)?(?:localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[::1\]|10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2})(?::\d+)?(?:\/\S*)?(?![\w.])/gi,
      '[local link removed]',
    )
    .replace(/\bhttps?:\/\/[^\s/]+\.local(?::\d+)?(?![\w.])\S*/gi, '[local link removed]')
    .replace(/(^|[\s("'=:])(?:~\/|\/(?:Users|home|private|var|tmp|Volumes)\/|[A-Za-z]:\\)\S+/g, '$1[local path removed]');
}

export interface DeskEvent {
  kind: 'submitted' | 'decision' | 'receipt'; stage: string; detail: string; actor: string; created_at: string;
}
