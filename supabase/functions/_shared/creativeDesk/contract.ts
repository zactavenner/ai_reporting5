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

export interface DeskEvent {
  kind: 'submitted' | 'decision' | 'receipt'; stage: string; detail: string; actor: string; created_at: string;
}
