import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const guard = vi.fn();
const run = vi.fn();
const rpc = vi.fn();
const sendMail = vi.fn();
const campaign = vi.fn();
vi.mock("@/lib/crm/server/require-crm-auth", () => ({ crmGuard: (...a: unknown[]) => guard(...a) }));
vi.mock("@/lib/crm/server/admin-only/campaigns-send", () => ({ runCampaignSend: (...a: unknown[]) => run(...a) }));
vi.mock("@/lib/crm/email/smtp", () => ({ sendMail: (...a: unknown[]) => sendMail(...a) }));

import { GET as cronGet } from "../cron/route";
import { POST as dispatch } from "../[id]/dispatch/route";
import { POST as testSend } from "../[id]/test/route";
import { POST as schedule } from "../[id]/schedule/route";

const ID = "11111111-1111-4111-8111-111111111111";
const ctx = { params: Promise.resolve({ id: ID }) };
const req = (body: unknown = {}) => new Request("http://x/api", { method: "POST", body: JSON.stringify(body) });

function client(status = "scheduled") {
  const q: Record<string, unknown> = {};
  for (const m of ["select", "eq", "is"]) q[m] = () => q;
  q.maybeSingle = () => campaign(status);
  return { rpc, from: () => q };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
  campaign.mockImplementation(async (status: string) => ({ data: { id: ID, status, counts: {}, sender_account_id: null }, error: null }));
});

describe("cron", () => {
  const cron = (auth?: string) => new Request("http://x/api/crm/campaigns/cron", { headers: auth ? { authorization: auth } : {} });
  it("503 without CRON_SECRET, 401 on a bad bearer, 200 with a summary", async () => {
    vi.stubEnv("CRON_SECRET", "");
    expect((await cronGet(cron("Bearer x"))).status).toBe(503);
    vi.stubEnv("CRON_SECRET", "right");
    expect((await cronGet(cron("Bearer wrong"))).status).toBe(401);
    expect(run).not.toHaveBeenCalled();
    run.mockResolvedValue({ claimed: 0 });
    const res = await cronGet(cron("Bearer right"));
    expect([res.status, await res.json()]).toEqual([200, { run: { claimed: 0 } }]);
  });
});

describe("guards", () => {
  it("403 without campaigns permission", async () => {
    guard.mockResolvedValue(NextResponse.json({ error: "Forbidden" }, { status: 403 }));
    for (const fn of [dispatch, testSend, schedule]) expect((await fn(req(), ctx)).status).toBe(403);
    expect(run).not.toHaveBeenCalled();
  });
});

describe("dispatch", () => {
  it("429 when rate limited, 409 when not active, 200 runs the batch", async () => {
    guard.mockResolvedValue({ supabase: client("draft"), user: { id: "u1" } });
    rpc.mockResolvedValue({ data: false, error: null });
    expect((await dispatch(req(), ctx)).status).toBe(429);
    expect(rpc).toHaveBeenCalledWith("crm_rate_limit_hit", { p_bucket: "campaigns.dispatch", p_max: 12, p_window_seconds: 300 });
    rpc.mockResolvedValue({ data: true, error: null });
    expect((await dispatch(req(), ctx)).status).toBe(409);
    guard.mockResolvedValue({ supabase: client("sending"), user: { id: "u1" } });
    run.mockResolvedValue({ claimed: 2, sent: 2 });
    expect((await dispatch(req(), ctx)).status).toBe(200);
    expect(run).toHaveBeenCalledWith({ campaignId: ID, maxBatches: 1 });
  });
});

describe("test send", () => {
  it("400 above 5 recipients, 429 when rate limited, nothing sent", async () => {
    guard.mockResolvedValue({ supabase: client(), user: { id: "u1" } });
    rpc.mockResolvedValue({ data: true, error: null });
    const many = Array.from({ length: 6 }, (_, i) => `a${i}@example.com`);
    expect((await testSend(req({ recipients: many }), ctx)).status).toBe(400);
    rpc.mockResolvedValue({ data: false, error: null });
    expect((await testSend(req({ recipients: ["a@example.com"] }), ctx)).status).toBe(429);
    expect(rpc).toHaveBeenCalledWith("crm_rate_limit_hit", { p_bucket: "campaigns.test", p_max: 10, p_window_seconds: 600 });
    expect(sendMail).not.toHaveBeenCalled();
  });
});

describe("schedule", () => {
  it("maps RPC errors to stable codes", async () => {
    guard.mockResolvedValue({ supabase: client(), user: { id: "u1" } });
    rpc.mockResolvedValue({ data: null, error: { code: "P0001", message: "en_template_required" } });
    const res = await schedule(req({}), ctx);
    expect([res.status, (await res.json()).code]).toEqual([422, "en_template_required"]);
    rpc.mockResolvedValue({ data: null, error: { code: "P0001", message: "campaign_not_draft" } });
    expect((await schedule(req({}), ctx)).status).toBe(409);
    rpc.mockResolvedValue({ data: { total: 3, scheduled_at: "2026-12-15T00:00:00Z" }, error: null });
    expect((await schedule(req({ scheduledAt: "2026-12-15T00:00:00Z" }), ctx)).status).toBe(200);
  });
});
