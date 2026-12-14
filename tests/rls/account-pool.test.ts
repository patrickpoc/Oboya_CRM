// Account pool: pooled accounts are readable with account_pool.view but never
// writable by clients; claims and reclaim requests only go through the RPCs.
// A pooled account is created with the service role and removed in afterAll.
// Teams (seed): Ricardo (sales_manager) manages Lucas + Camila; Pieter is in another team; Wei is read_only.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { testEnv } from "../support/env";
import { as, ctx } from "./context";

let service: SupabaseClient;
let pooled = "";
const requestIds: string[] = [];
const tag = () => `rls-test:${ctx().run}:pool`;

async function refused(p: PromiseLike<{ data: unknown; error: unknown }>) {
  const { data, error } = await p;
  return !!error || (Array.isArray(data) ? data.length === 0 : !data);
}

beforeAll(async () => {
  const env = testEnv();
  service = createClient(env.url, env.serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const made = await service
    .from("crm_accounts")
    .insert({ name: `${tag()} account`, owner_id: ctx().users.lucas, external_ref: tag() })
    .select("id")
    .single();
  if (made.error) throw new Error(made.error.message);
  pooled = made.data.id as string;
  const released = await service
    .from("crm_accounts")
    .update({ owner_id: null, pooled_at: new Date().toISOString(), pool_former_owner_id: ctx().users.lucas, pool_reason: "inactivity" })
    .eq("id", pooled);
  if (released.error) throw new Error(released.error.message);
  const lock = await service.from("crm_account_reclaim_locks").insert({
    account_id: pooled,
    user_id: ctx().users.lucas,
    locked_until: new Date(Date.now() + 30 * 86400_000).toISOString(),
  });
  if (lock.error) throw new Error(lock.error.message);
});

afterAll(async () => {
  if (requestIds.length) await service.from("crm_audit_logs").delete().in("record_id", requestIds);
  if (pooled) {
    await service.from("crm_notifications").delete().eq("record_id", pooled);
    await service.from("crm_account_claim_requests").delete().eq("account_id", pooled);
    await service.from("crm_account_reclaim_locks").delete().eq("account_id", pooled);
    await service.from("crm_accounts").delete().eq("id", pooled);
    await service.from("crm_audit_logs").delete().eq("record_id", pooled);
  }
});

describe("pooled account visibility", () => {
  it("reps and read_only with pool.view see it; nobody can update it directly", async () => {
    for (const actor of ["lucas", "pieter", "wei", "ricardo", "admin"] as const) {
      const seen = await as(actor).from("crm_accounts").select("id").eq("id", pooled);
      expect(seen.data?.map((r) => r.id), actor).toEqual([pooled]);
    }
    for (const actor of ["lucas", "pieter", "ricardo"] as const) {
      expect(await refused(as(actor).from("crm_accounts").update({ phone: "1" }).eq("id", pooled).select("id")), actor).toBe(true);
    }
  });

  it("anon sees nothing", async () => {
    const { anon } = await import("./context");
    const seen = await anon().from("crm_accounts").select("id").eq("id", pooled);
    expect(seen.data ?? []).toHaveLength(0);
  });
});

describe("claim and reclaim", () => {
  it("read_only cannot claim; the locked former owner cannot claim", async () => {
    const ro = await as("wei").rpc("crm_account_pool_claim", { p_account: pooled });
    expect(ro.error).not.toBeNull();
    const locked = await as("lucas").rpc("crm_account_pool_claim", { p_account: pooled });
    expect(locked.error?.message).toBe("reclaim_locked");
  });

  it("a locked former owner with account_pool.edit cannot assign the account to themselves", async () => {
    const lock = await service.from("crm_account_reclaim_locks").select("id").eq("account_id", pooled).limit(1).single();
    if (lock.error) throw new Error(lock.error.message);
    const locked = await service.from("crm_account_reclaim_locks").update({ user_id: ctx().users.ricardo }).eq("id", lock.data.id);
    if (locked.error) throw new Error(locked.error.message);
    try {
      const self = await as("ricardo").rpc("crm_account_pool_assign", { p_account: pooled, p_user: ctx().users.ricardo });
      expect(self.error?.message).toBe("reclaim_locked");
    } finally {
      await service.from("crm_account_reclaim_locks").update({ user_id: ctx().users.lucas }).eq("id", lock.data.id);
    }
  });

  it("the former owner requests a reclaim; only the team manager can decide it", async () => {
    const made = await as("lucas").rpc("crm_account_pool_request_reclaim", { p_account: pooled, p_reason: "rls test" });
    expect(made.error).toBeNull();
    const rid = (made.data as { id: string }).id;
    requestIds.push(rid);
    expect((await as("lucas").rpc("crm_account_pool_request_reclaim", { p_account: pooled, p_reason: "again" })).error?.message).toBe("request_pending");
    for (const actor of ["lucas", "pieter"] as const) {
      expect((await as(actor).rpc("crm_account_pool_decide", { p_request: rid, p_decision: "approve" })).error, actor).not.toBeNull();
    }
    expect((await as("pieter").from("crm_account_claim_requests").select("id").eq("id", rid)).data ?? []).toHaveLength(0);
    expect((await as("ricardo").from("crm_account_claim_requests").select("id").eq("id", rid)).data).toHaveLength(1);
    expect((await as("ricardo").rpc("crm_account_pool_decide", { p_request: rid, p_decision: "reject", p_note: "no" })).error).toBeNull();
  });

  it("clients cannot write the pool tables or call the runner", async () => {
    expect(await refused(as("admin").from("crm_account_reclaim_locks").insert({ account_id: pooled, user_id: ctx().users.lucas, locked_until: new Date().toISOString() }).select("id"))).toBe(true);
    expect(await refused(as("admin").from("crm_account_claim_requests").insert({ account_id: pooled, reason: "x" }).select("id"))).toBe(true);
    expect((await as("admin").rpc("crm_run_account_pool", { p_now: new Date().toISOString(), p_trigger: "manual" })).error).not.toBeNull();
  });
});

describe("settings", () => {
  it("readable with account_pool.view; writable only with automation.edit", async () => {
    expect((await as("lucas").from("crm_account_pool_settings").select("enabled")).data).toHaveLength(1);
    expect(await refused(as("ricardo").from("crm_account_pool_settings").update({ lock_months: 3 }).eq("id", true).select("id"))).toBe(true);
    expect(await refused(as("lucas").from("crm_account_pool_settings").update({ lock_months: 3 }).eq("id", true).select("id"))).toBe(true);
  });
});
