import "server-only";

import type { CrmSupabaseClient } from "@/lib/supabase/server";
import { RepositoryError } from "@/lib/crm/objects/errors";
import { fetchInChunks } from "@/lib/crm/repositories/chunk";
import { inactivityClock, poolClockState, releaseOn, type PoolClockState, type PoolPolicy } from "./clock";
import type { AccountPoolSettings } from "./types";

const fail = (error: { code?: string; message?: string }, context: string): never => {
  throw new RepositoryError(error, context);
};

// ---------------------------------------------------------------------------
// Per-account inactivity (record page)
// ---------------------------------------------------------------------------

export async function getPoolSettings(client: CrmSupabaseClient): Promise<AccountPoolSettings | null> {
  // RLS: automation.view only; null for everyone else (the dates are then simply not shown).
  const { data, error } = await client
    .from("crm_account_pool_settings")
    .select("enabled, warn_after_months, release_after_months, lock_months, notify_manager_on_release, active_since")
    .maybeSingle();
  if (error) return null;
  return (data as AccountPoolSettings | null) ?? null;
}

export type InactivityRow = { account_id: string; last_activity_at: string; owner_since: string; warned_at: string | null };

export async function getInactivity(client: CrmSupabaseClient, ids: string[]): Promise<Map<string, InactivityRow>> {
  const rows = await fetchInChunks(ids, async (part) => {
    const { data, error } = await client
      .from("crm_account_inactivity")
      .select("account_id, last_activity_at, owner_since, warned_at")
      .in("account_id", part);
    if (error) fail(error, "inactivity");
    return (data ?? []) as unknown as InactivityRow[];
  });
  return new Map(rows.map((r) => [r.account_id, r]));
}

/** ISO date the account returns to the pool, or null when the policy is off/unreadable. */
export function releaseDate(row: InactivityRow | undefined, settings: AccountPoolSettings | null): string | null {
  if (!row || !settings?.enabled) return null;
  const clock = inactivityClock({
    lastActivityAt: row.last_activity_at,
    ownerSince: row.owner_since,
    activeSince: settings.active_since,
  });
  if (!clock) return null;
  const policy: PoolPolicy = { warnAfterMonths: settings.warn_after_months, releaseAfterMonths: settings.release_after_months };
  return releaseOn(clock, policy).toISOString();
}

/** Warning/release state of an owned account at `now` (null when the policy is off or unreadable). */
export function inactivityState(row: InactivityRow | undefined, settings: AccountPoolSettings | null, now = new Date()): PoolClockState | null {
  if (!row || !settings?.enabled) return null;
  const clock = inactivityClock({ lastActivityAt: row.last_activity_at, ownerSince: row.owner_since, activeSince: settings.active_since });
  if (!clock) return null;
  return poolClockState(clock, { warnAfterMonths: settings.warn_after_months, releaseAfterMonths: settings.release_after_months }, now);
}
