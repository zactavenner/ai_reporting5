import { supabase } from '@/integrations/supabase/client';
import { dashboardAuthHeaders } from '@/lib/dashboardAuthHeaders';
import type {
  DeskAccount, DeskDetail, DeskEvent, DeskJob, DeskJobKind, DeskJobStatus, DeskSource, DeskStatus, DeskSummary,
} from '../../supabase/functions/_shared/creativeDesk/contract';

export * from '../../supabase/functions/_shared/creativeDesk/contract';

export class DeskError extends Error {
  constructor(public status: number, message: string) {
    super(message);
    this.name = 'DeskError';
  }
}

export interface DeskResponses {
  admin_overview: {
    snapshot: { as_of: string; received_at: string; accounts: DeskAccount[]; sources: DeskSource[] } | null;
    last_contact_at: string | null;
    active_client_ids: string[];
  };
  admin_jobs: { jobs: DeskJob[] };
  admin_enqueue: { id: string; duplicate: boolean };
  admin_list: {
    items: DeskSummary[]; total: number; counts: Record<DeskStatus, number>;
    clients: Array<{ client_id: string; client: string }>;
  };
  admin_detail: { item: DeskDetail; events: DeskEvent[] };
  admin_preview: { preview: string };
  admin_decide: { status: DeskStatus };
}

export type DeskCall = <A extends keyof DeskResponses>(action: A, params?: Record<string, unknown>) => Promise<DeskResponses[A]>;

/** Only admin_* actions exist here; nothing on this page can publish, launch or notify. */
export const deskCall: DeskCall = async (action, params = {}) => {
  let headers: Record<string, string>;
  try {
    headers = dashboardAuthHeaders();
  } catch (error) {
    throw new DeskError(403, (error as Error).message);
  }
  const { data, error } = await supabase.functions.invoke('creative-desk', { body: { action, ...params }, headers });
  if (error) {
    const response = (error as { context?: Response }).context;
    let message = error.message;
    try {
      message = (await response?.json())?.error || message;
    } catch {
      /* not a JSON error body */
    }
    throw new DeskError(response?.status ?? 0, message);
  }
  return data;
};

export const isDeskAuthError = (error: unknown) =>
  error instanceof DeskError && (error.status === 401 || error.status === 403);

export const deskRetry = (failures: number, error: unknown) =>
  failures < 2 && (!(error instanceof DeskError) || error.status === 0 || error.status >= 500);

export const DESK_KEY = 'creative-desk';
export const DESK_REFRESH_MS = 20_000;

export const STATUS_LABEL: Record<DeskStatus, string> = {
  pending: 'Pending', approved: 'Approved', changes: 'Changes', rejected: 'Rejected',
};

export const JOB_LABEL: Record<DeskJobKind, string> = {
  refresh: 'Check performance',
  cycle: 'Run creative cycle',
  paid: 'Find public ads',
  organic: 'Find organic posts',
  draft: 'Create review draft',
};

export const JOB_STATUS_LABEL: Record<DeskJobStatus, string> = {
  queued: 'Queued', running: 'Running', completed: 'Completed', failed: 'Failed',
};
