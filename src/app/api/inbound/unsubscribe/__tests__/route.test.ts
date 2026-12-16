import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.fn();
vi.mock("@/lib/supabase/admin", () => ({
  createServiceClient: () => ({ rpc }),
  isServiceRoleConfigured: () => true,
}));

import { GET, POST } from "../route";

const token = "ab".repeat(32);
const hash = createHash("sha256").update(token).digest("hex");
const url = (t: string) => `http://localhost/api/inbound/unsubscribe?t=${t}`;

beforeEach(() => rpc.mockReset());

describe("unsubscribe route", () => {
  it("GET shows the confirm form with privacy headers", async () => {
    rpc.mockResolvedValue({ data: { found: true, locale: "en" }, error: null });
    const res = await GET(new Request(url(token)));
    const html = await res.text();
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(res.headers.get("X-Robots-Tag")).toContain("noindex");
    expect(html).toContain("<form");
    expect(rpc).toHaveBeenCalledWith("crm_campaign_unsubscribe_lookup", { p_token_hash: hash });
  });

  it("GET gives the same page for an unknown token", async () => {
    rpc.mockResolvedValue({ data: { found: false }, error: null });
    const res = await GET(new Request(url(token)));
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("<form");
  });

  it("rejects a malformed token without calling the database", async () => {
    expect((await GET(new Request(url("nope")))).status).toBe(400);
    expect((await POST(new Request(url("script"), { method: "POST" }))).status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("POST one-click unsubscribes with the hashed token", async () => {
    rpc.mockResolvedValue({ data: { found: true, locale: "en" }, error: null });
    const res = await POST(
      new Request(url(token), {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: "List-Unsubscribe=One-Click",
      })
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(rpc).toHaveBeenCalledWith("crm_campaign_unsubscribe", { p_token_hash: hash });
  });

  it("POST answers an unknown token like a known one", async () => {
    rpc.mockResolvedValue({ data: { found: false }, error: null });
    const res = await POST(new Request(url(token), { method: "POST" }));
    expect(res.status).toBe(200);
  });

  it("POST accepts the token from a form field", async () => {
    rpc.mockResolvedValue({ data: { found: true, locale: "en" }, error: null });
    const res = await POST(
      new Request("http://localhost/api/inbound/unsubscribe", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: `t=${token}`,
      })
    );
    expect(res.status).toBe(200);
    expect(rpc).toHaveBeenCalledTimes(1);
  });
});

describe("unsubscribe route body cap", () => {
  it("rejects an oversized POST body (declared and chunked) before the database", async () => {
    const big = "x".repeat(5000);
    const declared = await POST(new Request(url(token), { method: "POST", body: big }));
    expect(declared.status).toBe(413);
    const stream = new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode(big));
        c.close();
      },
    });
    const chunked = await POST(
      new Request(url(token), { method: "POST", body: stream, duplex: "half" } as RequestInit)
    );
    expect(chunked.status).toBe(413);
    expect(rpc).not.toHaveBeenCalled();
  });
});
