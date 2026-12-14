import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const guard = vi.fn();
const rpc = vi.fn();
vi.mock("@/lib/crm/server/require-crm-auth", () => ({ crmGuard: (...a: unknown[]) => guard(...a) }));

import { POST as commit } from "../commit/route";
import { POST as match } from "../match/route";
import { GET as search } from "../atlas/search/route";
import { POST as create } from "../atlas/companies/route";

const KEY = "00000000-0000-4000-8000-000000000000";
const post = (body: unknown) => new Request("http://x/api/crm/capture", { method: "POST", body: JSON.stringify(body) });

beforeEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
  guard.mockResolvedValue({ supabase: { rpc }, user: { id: "u1", email: "u@x.com" } });
});

describe("match", () => {
  it("403 from the guard, 400 on bad input", async () => {
    guard.mockResolvedValueOnce(NextResponse.json({ error: "Forbidden" }, { status: 403 }));
    expect((await match(post({}))).status).toBe(403);
    expect((await match(post({ country: "ZA" }))).status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("drops a similar match in another city but keeps exact ones", async () => {
    const base = { visible: false, name: "A", country: "ZA", ownerName: null, unowned: false, score: 0.9 };
    rpc.mockResolvedValue({
      data: {
        accounts: [
          { ...base, city: "Durban", match: "similar", reason: "name" },
          { ...base, city: "Durban", match: "exact", reason: "tax_id" },
          { ...base, city: "Cape Town", match: "similar", reason: "name" },
        ],
        contacts: [],
      },
      error: null,
    });
    const res = await match(post({ country: "ZA", company: { name: "A", city: "Cape Town" } }));
    const json = await res.json();
    expect(json.accounts.map((a: { reason: string }) => a.reason)).toEqual(["tax_id", "name"]);
  });
});

describe("commit", () => {
  const body = { captureKey: KEY, account: { mode: "none" }, contact: { mode: "none" }, nominate: { mode: "none" } };
  it.each([
    ["forbidden", "42501", 403],
    ["exists", "23505", 409],
    ["validation", "22023", 422],
    ["rate_limited", "54000", 429],
    ["bad_nominee", "P0001", 422],
    ["owner_taken", "P0001", 422],
  ])("%s -> %i", async (message, code, status) => {
    rpc.mockResolvedValue({ data: null, error: { message, code } });
    const res = await commit(post(body));
    expect(res.status).toBe(status);
    expect((await res.json()).code).toBe(message);
  });

  it("200 with the validated result", async () => {
    rpc.mockResolvedValue({ data: { memberIds: [], replayed: false }, error: null });
    expect((await commit(post(body))).status).toBe(200);
  });
});

describe("atlas proxy", () => {
  const get = (qs: string) => new Request(`http://x/api/crm/capture/atlas/search?${qs}`);

  it("429 when rate limited, no fetch", async () => {
    const f = vi.fn();
    vi.stubGlobal("fetch", f);
    rpc.mockResolvedValue({ data: false, error: null });
    expect((await search(get("country=ZA&name=Flores"))).status).toBe(429);
    expect(f).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("503 not_configured when the country has no target", async () => {
    rpc.mockResolvedValue({ data: true, error: null });
    expect((await search(get("country=ZA&name=Flores"))).status).toBe(503);
    expect((await search(get("country=ZA"))).status).toBe(400);
    const res = await create(post({ country: "BR", captureKey: KEY, company: { name: "A", segmentId: "1", activityCode: "1" } }));
    expect([res.status, (await res.json()).code]).toEqual([503, "not_configured"]);
    expect(guard).toHaveBeenLastCalledWith("accounts", "create");
  });
});
