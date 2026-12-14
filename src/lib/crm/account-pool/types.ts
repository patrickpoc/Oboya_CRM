export const POOL_REQUEST_STATUSES = ["pending", "approved", "rejected", "cancelled", "expired"] as const;
export type PoolRequestStatus = (typeof POOL_REQUEST_STATUSES)[number];

export const POOL_REASONS = ["inactivity", "manual"] as const;
export type PoolReason = (typeof POOL_REASONS)[number];

export type AccountPoolSettings = {
  enabled: boolean;
  warn_after_months: number;
  release_after_months: number;
  lock_months: number;
  notify_manager_on_release: boolean;
  active_since: string | null;
  updated_at?: string;
};

export type AccountClaimRequest = {
  id: string;
  account_id: string;
  lock_id: string | null;
  owner_id: string;
  reason: string;
  status: PoolRequestStatus;
  decided_by: string | null;
  decided_at: string | null;
  decision_note: string | null;
  created_at: string;
};

/** Counts written to crm_automation_runs by crm_run_account_pool. */
export type AccountPoolRunCounts = { poolWarned: number; poolReleased: number; poolRequestsExpired: number };
