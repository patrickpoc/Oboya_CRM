import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/crm/repositories/lookups", () => ({ getUsers: vi.fn(async () => [{ value: "u1", label: "Ana" }]) }));

import { RepositoryError } from "@/lib/crm/objects/errors";
import type { CrmSupabaseClient } from "@/lib/supabase/server";
import { deleteEvent, getEvent, listRecordEvents, unlinkMember, updateEvent } from "../repository";

const E = "11111111-1111-4111-8111-111111111111";
const M = "22222222-2222-4222-8222-222222222222";

/** Chainable, awaitable query mock that records every call. */
function chain(result: unknown, calls: Array<[string, unknown[]]>) {
  const proxy: unknown = new Proxy(() => undefined, {
    get(_t, prop: string) {
      if (prop === "then") return (resolve: (v: unknown) => void) => resolve(result);
      return (...args: unknown[]) => {
        calls.push([prop, args]);
        return proxy;
      };
    },
  });
  return proxy;
}

function client(opts: { rpc?: { data: unknown; error: unknown }; tables?: Record<string, unknown> }) {
  const calls: Array<[string, unknown[]]> = [];
  const c = {
    rpc: vi.fn(async (...args: unknown[]) => {
      calls.push(["rpc", args]);
      return opts.rpc;
    }),
    from: vi.fn((table: string) => {
      calls.push(["from", [table]]);
      return chain(opts.tables?.[table] ?? { data: [], error: null }, calls);
    }),
  };
  return { c: c as unknown as CrmSupabaseClient, raw: c, calls };
}

describe("events repository RPCs", () => {
  it("deleteEvent calls crm_event_soft_delete and returns the boolean", async () => {
    const t = client({ rpc: { data: true, error: null } });
    expect(await deleteEvent(t.c, E)).toBe(true);
    expect(t.raw.rpc).toHaveBeenCalledWith("crm_event_soft_delete", { p_id: E });
    expect(t.raw.from).not.toHaveBeenCalled();

    const none = client({ rpc: { data: false, error: null } });
    expect(await deleteEvent(none.c, E)).toBe(false);
  });

  it("deleteEvent surfaces RPC errors as RepositoryError", async () => {
    const t = client({ rpc: { data: null, error: { code: "42501", message: "Not allowed" } } });
    await expect(deleteEvent(t.c, E)).rejects.toBeInstanceOf(RepositoryError);
  });

  it("unlinkMember calls crm_event_member_unlink with p_event/p_member", async () => {
    const t = client({ rpc: { data: true, error: null } });
    expect(await unlinkMember(t.c, E, M)).toBe(true);
    expect(t.raw.rpc).toHaveBeenCalledWith("crm_event_member_unlink", { p_event: E, p_member: M });
    expect(t.raw.from).not.toHaveBeenCalled();

    const none = client({ rpc: { data: false, error: null } });
    expect(await unlinkMember(none.c, E, M)).toBe(false);
  });

  it("unlinkMember surfaces RPC errors", async () => {
    const t = client({ rpc: { data: null, error: { code: "42501", message: "Not allowed" } } });
    await expect(unlinkMember(t.c, E, M)).rejects.toBeInstanceOf(RepositoryError);
  });
});

describe("events repository reads and updates", () => {
  it("updateEvent returns false when RLS filters the row out", async () => {
    const t = client({ tables: { crm_events: { data: [], error: null } } });
    expect(await updateEvent(t.c, "u1", E, { name: "x" })).toBe(false);
    const update = t.calls.find(([m]) => m === "update");
    expect(update?.[1][0]).toMatchObject({ name: "x", updated_by: "u1" });
  });

  it("getEvent embeds members through crm_event_members and reads lead full_name/company", async () => {
    const event = {
      id: E, name: "Expo", type: "exhibition", starts_on: null, ends_on: null, location: null, country_code: null,
      entity_id: null, description: null, owner_id: "u1", created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
      members: [{ count: 1 }],
    };
    const t = client({
      tables: {
        crm_events: { data: event, error: null },
        crm_event_members: {
          data: [{ id: M, event_id: E, object: "lead", record_id: "L1", created_by: "u1", created_at: "2026-01-02T00:00:00Z" }],
          error: null,
        },
        crm_leads: { data: [{ id: "L1", full_name: "Jo Doe", company: "Acme", last_activity_at: null }], error: null },
        crm_activities: { data: [], error: null },
      },
    });
    const res = await getEvent(t.c, E);
    expect(res?.event.memberCount).toBe(1);
    expect(res?.members[0]).toMatchObject({ recordName: "Jo Doe · Acme", capturedByName: "Ana" });
    const selects = t.calls.filter(([m]) => m === "select").map(([, a]) => String(a[0]));
    expect(selects.some((s) => s.includes("members:crm_event_members(count)"))).toBe(true);
    expect(selects).toContain("id, full_name, company");
  });

  it("listRecordEvents uses the inner event embed and sorts newest first", async () => {
    const t = client({
      tables: {
        crm_event_members: {
          data: [
            { event: { id: "a", name: "A", type: "other", starts_on: "2026-01-01", location: null } },
            { event: { id: "b", name: "B", type: "other", starts_on: "2026-06-01", location: null } },
            { event: null },
          ],
          error: null,
        },
      },
    });
    const out = await listRecordEvents(t.c, "account", "acc");
    expect(out.map((e) => e.id)).toEqual(["b", "a"]);
    const sel = t.calls.find(([m]) => m === "select");
    expect(String(sel?.[1][0])).toContain("crm_events!inner");
  });
});
