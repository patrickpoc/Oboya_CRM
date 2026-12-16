import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const guard = vi.fn();
const rpc = vi.fn();
const updateUser = vi.fn();
const clearFlag = vi.fn();
vi.mock("@/lib/crm/server/require-crm-auth", () => ({ crmGuard: (...a: unknown[]) => guard(...a) }));
vi.mock("@/lib/crm/server/admin-only/auth-metadata", () => ({
  clearMustChangePassword: (...a: unknown[]) => clearFlag(...a),
}));

import { POST } from "../route";

const req = (body: unknown) => new Request("http://x/api", { method: "POST", body: JSON.stringify(body) });
const body = { currentPassword: "old-password", password: "new-password-1" };

beforeEach(() => {
  vi.resetAllMocks();
  guard.mockResolvedValue({
    user: { id: "u1", email: "a@b.c", mustChangePassword: false },
    supabase: { rpc, auth: { updateUser } },
  });
  updateUser.mockResolvedValue({ error: null });
});

describe("change-password", () => {
  it("returns the guard response when not allowed", async () => {
    guard.mockResolvedValue(NextResponse.json({}, { status: 401 }));
    expect((await POST(req(body))).status).toBe(401);
  });

  it("updates the password when the current one is valid", async () => {
    rpc.mockResolvedValue({ data: true, error: null });
    const res = await POST(req(body));
    expect(res.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("crm_verify_current_password", { p_password: "old-password" });
    expect(updateUser).toHaveBeenCalled();
  });

  it("400 wrong_current_password when the check is false", async () => {
    rpc.mockResolvedValue({ data: false, error: null });
    const res = await POST(req(body));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "wrong_current_password" });
    expect(updateUser).not.toHaveBeenCalled();
  });

  it("429 on P0429", async () => {
    rpc.mockResolvedValue({ data: null, error: { code: "P0429", message: "rate_limited" } });
    expect((await POST(req(body))).status).toBe(429);
  });

  it("503 on any other error", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    rpc.mockResolvedValue({ data: null, error: { code: "XX000", message: "boom" } });
    expect((await POST(req(body))).status).toBe(503);
  });
});
