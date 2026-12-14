// Events and contact capture against a real project: the match and commit RPCs, event and
// member RLS. Teams (seed): Ricardo (sales_manager) manages Lucas + Camila (reps); Pieter is a
// rep in another team; Wei is read_only. Every row is tagged with the run id and removed in afterAll.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { testEnv } from "../support/env";
import { as, ctx } from "./context";

let service: SupabaseClient;
const tag = () => `rls-capture:${ctx().run}`;
const taxOf = (n: number) => `${ctx().run.replace(/\D/g, "").slice(-6)}${n}`.padStart(10, "7");
const created = { events: [] as string[], accounts: [] as string[], contacts: [] as string[], leads: [] as string[], keys: [] as string[] };
let event = "";
let pieterAccount = "";

const refused = async (p: PromiseLike<{ data: unknown; error: unknown }>) => {
  const { data, error } = await p;
  return !!error || (Array.isArray(data) ? data.length === 0 : !data);
};
const match = (actor: "lucas" | "wei", company: Record<string, unknown>, contact?: Record<string, unknown>) =>
  as(actor).rpc("crm_capture_match", { p_country: "BR", p_company: company, p_contact: contact ?? null });
const commit = async (actor: "lucas" | "wei" | "pieter", payload: Record<string, unknown>) => {
  const captureKey = (payload.captureKey as string | undefined) ?? randomUUID();
  created.keys.push(captureKey);
  return as(actor).rpc("crm_capture_commit", { p_payload: { captureKey, ...payload } });
};

beforeAll(async () => {
  const env = testEnv();
  service = createClient(env.url, env.serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const ev = await as("lucas").from("crm_events").insert({ name: `${tag()} fair`, type: "exhibition" }).select("id").single();
  expect(ev.error).toBeNull();
  event = ev.data!.id;
  created.events.push(event);
  const acc = await service
    .from("crm_accounts")
    .insert({ name: `${tag()} Pieter Co`, owner_id: ctx().users.pieter, country_code: "BR", tax_id: taxOf(1) })
    .select("id")
    .single();
  expect(acc.error).toBeNull();
  pieterAccount = acc.data!.id;
  created.accounts.push(pieterAccount);
});

afterAll(async () => {
  const { keys, events, leads, contacts, accounts } = created;
  if (keys.length) {
    await service.from("crm_event_members").delete().in("capture_id", keys);
    await service.from("crm_captures").delete().in("capture_key", keys);
    await service.from("crm_notifications").delete().in("dedupe_key", keys.map((k) => `capture:${k}`));
  }
  const all = [...leads, ...contacts, ...accounts];
  if (all.length) await service.from("crm_activities").delete().in("what_id", all);
  if (events.length) await service.from("crm_event_members").delete().in("event_id", events);
  if (leads.length) await service.from("crm_leads").delete().in("id", leads);
  if (contacts.length) await service.from("crm_contacts").delete().in("id", contacts);
  if (accounts.length) await service.from("crm_accounts").delete().in("id", accounts);
  if (events.length) await service.from("crm_events").delete().in("id", events);
  const ids = [...all, ...events];
  if (ids.length) await service.from("crm_audit_logs").delete().in("record_id", ids);
});

describe("capture match", () => {
  it("a rep without events.create is refused; an invisible exact match leaks only name, city, owner name", async () => {
    expect((await match("wei", { name: "x" })).error).not.toBeNull();
    const { data, error } = await match("lucas", { name: `${tag()} Pieter Co`, registration: taxOf(1) });
    expect(error).toBeNull();
    const hit = data.accounts.find((a: { name: string }) => a.name.startsWith(tag()));
    expect(hit).toMatchObject({ visible: false, match: "exact", reason: "tax_id" });
    expect(hit.id).toBeUndefined();
    expect(JSON.stringify(data)).not.toContain(pieterAccount);
  });
});

describe("capture commit", () => {
  it("creates an account and a contact owned by the caller, replays idempotently, blocks an exact duplicate", async () => {
    const captureKey = randomUUID();
    const payload = {
      captureKey,
      eventId: event,
      account: { mode: "new", name: `${tag()} Gamma`, country: "BR", taxId: taxOf(2) },
      contact: { mode: "new", lastName: "Capture", email: `${captureKey}@example.com` },
      nominate: { mode: "self" },
      comment: "Met at the fair",
    };
    const first = await commit("lucas", payload);
    expect(first.error).toBeNull();
    const r = first.data;
    created.accounts.push(r.accountId);
    created.contacts.push(r.contactId);
    expect(r.replayed).toBe(false);
    const owner = await service.from("crm_accounts").select("owner_id, created_by").eq("id", r.accountId).single();
    expect(owner.data).toEqual({ owner_id: ctx().users.lucas, created_by: ctx().users.lucas });

    const replay = await commit("lucas", payload);
    expect(replay.data).toEqual({ ...r, replayed: true });
    expect((await commit("pieter", payload)).error).not.toBeNull();

    const dup = await commit("lucas", { account: { mode: "new", name: "Other", country: "BR", taxId: taxOf(2) }, contact: { mode: "none" }, nominate: { mode: "none" } });
    expect(dup.error?.message).toBe("exists");
  });

  it("an existing record outside the caller's scope is forbidden; an owned account cannot be taken", async () => {
    const hidden = await commit("lucas", { account: { mode: "existing", id: pieterAccount }, contact: { mode: "none" }, nominate: { mode: "none" }, comment: "x" });
    expect(hidden.error).not.toBeNull();
    const taken = await commit("lucas", { account: { mode: "existing", id: pieterAccount }, contact: { mode: "none" }, nominate: { mode: "self" } });
    expect(taken.error?.message).toBe("owner_taken");
  });

  it("nominating a colleague creates a lead they own and notifies them; a read-only user is not a nominee", async () => {
    const captureKey = randomUUID();
    const r = await commit("lucas", {
      captureKey,
      account: { mode: "new", name: `${tag()} Delta`, country: "BR" },
      contact: { mode: "new", lastName: "Nominee" },
      nominate: { mode: "user", userId: ctx().users.camila },
    });
    expect(r.error).toBeNull();
    created.leads.push(r.data.leadId);
    expect(r.data.accountId).toBeNull();
    const lead = await service.from("crm_leads").select("owner_id, source").eq("id", r.data.leadId).single();
    expect(lead.data).toEqual({ owner_id: ctx().users.camila, source: "business_card" });
    const note = await as("camila").from("crm_notifications").select("kind").eq("dedupe_key", `capture:${captureKey}`);
    expect(note.data).toEqual([{ kind: "lead_nominated" }]);

    const bad = await commit("lucas", { account: { mode: "none" }, contact: { mode: "new", lastName: "Z" }, nominate: { mode: "user", userId: ctx().users.wei } });
    expect(bad.error?.message).toBe("bad_nominee");
  });

  it("a read-only user cannot commit", async () => {
    expect((await commit("wei", { account: { mode: "none" }, contact: { mode: "new", lastName: "Z" }, nominate: { mode: "none" } })).error).not.toBeNull();
  });
});

describe("events and members RLS", () => {
  it("read_only sees events but cannot create; a rep cannot edit a colleague's event, the manager can", async () => {
    expect((await as("wei").from("crm_events").select("id").eq("id", event)).data).toHaveLength(1);
    expect(await refused(as("wei").from("crm_events").insert({ name: `${tag()} ro`, type: "other" }).select("id"))).toBe(true);
    expect(await refused(as("camila").from("crm_events").update({ name: "x" }).eq("id", event).select("id"))).toBe(true);
    expect((await as("ricardo").from("crm_events").update({ description: tag() }).eq("id", event).select("id")).data).toHaveLength(1);
  });

  it("a member row is hidden from users who cannot see the linked record", async () => {
    const own = await as("lucas").from("crm_event_members").select("object").eq("event_id", event);
    expect((own.data ?? []).length).toBeGreaterThan(0);
    const other = await as("pieter").from("crm_event_members").select("id").eq("event_id", event);
    expect(other.data ?? []).toEqual([]);
  });

  it("soft delete is limited to events.delete holders and hides the event from non-admins", async () => {
    const own = await as("lucas").from("crm_events").insert({ name: `${tag()} gone`, type: "other" }).select("id").single();
    created.events.push(own.data!.id);
    expect((await as("lucas").rpc("crm_event_soft_delete", { p_id: own.data!.id })).error).not.toBeNull();
    expect((await as("ricardo").rpc("crm_event_soft_delete", { p_id: own.data!.id })).data).toBe(true);
    expect((await as("lucas").from("crm_events").select("id").eq("id", own.data!.id)).data).toEqual([]);
    expect((await as("admin").from("crm_events").select("id").eq("id", own.data!.id)).data).toHaveLength(1);
  });

  it("clients cannot read other users' captures or write the capture table", async () => {
    expect((await as("pieter").from("crm_captures").select("capture_key").in("capture_key", created.keys)).data ?? []).toEqual([]);
    expect(await refused(as("lucas").from("crm_captures").insert({ capture_key: randomUUID(), user_id: ctx().users.lucas }).select("capture_key"))).toBe(true);
  });
});
