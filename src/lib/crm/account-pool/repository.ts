import "server-only";

import type { CrmSupabaseClient } from "@/lib/supabase/server";
import { RepositoryError } from "@/lib/crm/objects/errors";
import { accountConfig } from "@/lib/crm/objects/account";
import type { EntityLink, RecordRow } from "@/lib/crm/objects/types";
import { fetchInChunks } from "@/lib/crm/repositories/chunk";
import { getUsers } from "@/lib/crm/repositories/lookups";
import { attachVirtual } from "@/lib/crm/repositories/object-repository";
import type { AccountClaimRequest, PoolRequestStatus } from "./types";

/**
 * Pool data access. Reads use the user-scoped client (RLS decides); every
 * state change is a definer RPC that re-checks permissions itself.
 */

const LIST_LIMIT = 500;
type Pg = { code?: string; message?: string };
const fail = (error: Pg, context: string): never => {
  throw new RepositoryError(error, context);
};

// ---------------------------------------------------------------------------
// Pool list and requests
// ---------------------------------------------------------------------------

export type PoolAccountRow = {
  id: string;
  name: string;
  country_code: string | null;
  segment: string | null;
  entities: EntityLink[];
  pooled_at: string;
  last_activity_at: string | null;
  former_owner_id: string | null;
  former_owner_name: string | null;
  /** Active reclaim lock of the caller on this account (ISO), if any. */
  locked_until: string | null;
  /** The caller already has a pending reclaim request. */
  request_pending: boolean;
};

type PooledDb = {
  id: string;
  name: string;
  country_code: string | null;
  segment: string | null;
  pooled_at: string;
  pool_former_owner_id: string | null;
  pool_last_activity_at: string | null;
};

export async function listPool(client: CrmSupabaseClient, userId: string, now = new Date()): Promise<PoolAccountRow[]> {
  const { data, error } = await client
    .from("crm_accounts")
    .select("id, name, country_code, segment, pooled_at, pool_former_owner_id, pool_last_activity_at")
    .not("pooled_at", "is", null)
    .is("deleted_at", null)
    .order("pooled_at", { ascending: false })
    .limit(LIST_LIMIT);
  if (error) fail(error, "pool list");
  const accounts = (data ?? []) as unknown as PooledDb[];
  if (accounts.length === 0) return [];

  const rows = accounts.map((a) => ({ id: a.id }) as RecordRow);
  const [users, locks, pending] = await Promise.all([
    getUsers(client),
    activeLocks(client, userId, now),
    pendingRequestAccounts(client, userId),
    attachVirtual(client, accountConfig, rows, new Set(["entities"])),
  ]);
  const names = new Map(users.map((u) => [u.value, u.label]));
  return accounts.map((a, i) => ({
    id: a.id,
    name: a.name,
    country_code: a.country_code,
    segment: a.segment,
    entities: (rows[i].entities as EntityLink[] | undefined) ?? [],
    pooled_at: a.pooled_at,
    last_activity_at: a.pool_last_activity_at,
    former_owner_id: a.pool_former_owner_id,
    former_owner_name: a.pool_former_owner_id ? (names.get(a.pool_former_owner_id) ?? null) : null,
    locked_until: locks.get(a.id) ?? null,
    request_pending: pending.has(a.id),
  }));
}

/** Caller's own active locks: account id -> locked_until. */
async function activeLocks(client: CrmSupabaseClient, userId: string, now: Date) {
  const { data, error } = await client
    .from("crm_account_reclaim_locks")
    .select("account_id, locked_until")
    .eq("user_id", userId)
    .is("lifted_at", null)
    .gt("locked_until", now.toISOString());
  if (error) fail(error, "reclaim locks");
  return new Map(((data ?? []) as Array<{ account_id: string; locked_until: string }>).map((l) => [l.account_id, l.locked_until]));
}

async function pendingRequestAccounts(client: CrmSupabaseClient, userId: string) {
  const { data, error } = await client
    .from("crm_account_claim_requests")
    .select("account_id")
    .eq("owner_id", userId)
    .eq("status", "pending")
    .is("deleted_at", null);
  if (error) fail(error, "pending requests");
  return new Set(((data ?? []) as Array<{ account_id: string }>).map((r) => r.account_id));
}

export type PoolRequestRow = Pick<
  AccountClaimRequest,
  "id" | "account_id" | "reason" | "status" | "decided_at" | "decision_note" | "created_at"
> & {
  account_name: string | null;
  requester_id: string;
  requester_name: string | null;
  /** The caller may approve/reject: pending, not their own request (RLS limits who sees it). */
  can_decide: boolean;
  is_mine: boolean;
};

export async function listRequests(
  client: CrmSupabaseClient,
  userId: string,
  canDecide: boolean,
  status?: PoolRequestStatus
): Promise<PoolRequestRow[]> {
  let query = client
    .from("crm_account_claim_requests")
    .select("id, account_id, owner_id, reason, status, decided_at, decision_note, created_at")
    .is("deleted_at", null)
    .order("created_at", { ascending: false })
    .limit(LIST_LIMIT);
  if (status) query = query.eq("status", status);
  const { data, error } = await query;
  if (error) fail(error, "requests list");
  const reqs = (data ?? []) as unknown as Array<AccountClaimRequest>;
  if (reqs.length === 0) return [];

  const [users, accounts] = await Promise.all([
    getUsers(client),
    fetchInChunks([...new Set(reqs.map((r) => r.account_id))], async (part) => {
      const res = await client.from("crm_accounts").select("id, name").in("id", part);
      if (res.error) fail(res.error, "request accounts");
      return (res.data ?? []) as unknown as Array<{ id: string; name: string }>;
    }),
  ]);
  const userName = new Map(users.map((u) => [u.value, u.label]));
  const accountName = new Map(accounts.map((a) => [a.id, a.name]));
  return reqs.map((r) => ({
    id: r.id,
    account_id: r.account_id,
    reason: r.reason,
    status: r.status,
    decided_at: r.decided_at,
    decision_note: r.decision_note,
    created_at: r.created_at,
    account_name: accountName.get(r.account_id) ?? null,
    requester_id: r.owner_id,
    requester_name: userName.get(r.owner_id) ?? null,
    is_mine: r.owner_id === userId,
    can_decide: canDecide && r.status === "pending" && r.owner_id !== userId,
  }));
}

export type PooledAccountState = { lockedUntil: string | null; pendingRequestId: string | null };

/** The caller's lock and pending request on one pooled account. */
export async function getPooledState(
  client: CrmSupabaseClient,
  accountId: string,
  userId: string,
  now = new Date()
): Promise<PooledAccountState> {
  const [locks, pending] = await Promise.all([
    client
      .from("crm_account_reclaim_locks")
      .select("locked_until")
      .eq("account_id", accountId)
      .eq("user_id", userId)
      .is("lifted_at", null)
      .gt("locked_until", now.toISOString())
      .order("locked_until", { ascending: false })
      .limit(1),
    client
      .from("crm_account_claim_requests")
      .select("id")
      .eq("account_id", accountId)
      .eq("owner_id", userId)
      .eq("status", "pending")
      .is("deleted_at", null)
      .limit(1),
  ]);
  if (locks.error) fail(locks.error, "pooled state locks");
  if (pending.error) fail(pending.error, "pooled state requests");
  return {
    lockedUntil: ((locks.data ?? []) as unknown as Array<{ locked_until: string }>)[0]?.locked_until ?? null,
    pendingRequestId: ((pending.data ?? []) as unknown as Array<{ id: string }>)[0]?.id ?? null,
  };
}

// ---------------------------------------------------------------------------
// RPCs (security definer; they re-check auth, permission and rate limits)
// ---------------------------------------------------------------------------

async function rpc(client: CrmSupabaseClient, fn: string, args: Record<string, unknown>, context: string) {
  const { data, error } = await client.rpc(fn, args);
  if (error) fail(error, context);
  return data as unknown;
}

export const claimAccount = (client: CrmSupabaseClient, accountId: string) =>
  rpc(client, "crm_account_pool_claim", { p_account: accountId }, "pool claim");

export const assignAccount = (client: CrmSupabaseClient, accountId: string, userId: string) =>
  rpc(client, "crm_account_pool_assign", { p_account: accountId, p_user: userId }, "pool assign");

export const requestReclaim = (client: CrmSupabaseClient, accountId: string, reason: string) =>
  rpc(client, "crm_account_pool_request_reclaim", { p_account: accountId, p_reason: reason }, "pool request");

export const decideRequest = (
  client: CrmSupabaseClient,
  requestId: string,
  decision: "approve" | "reject",
  note: string | null
) => rpc(client, "crm_account_pool_decide", { p_request: requestId, p_decision: decision, p_note: note }, "pool decide");

export const cancelRequest = (client: CrmSupabaseClient, requestId: string) =>
  rpc(client, "crm_account_pool_cancel_request", { p_request: requestId }, "pool cancel");
