import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { atlasTarget, atlasTargets } from "../env.server";
import { atlasOptions, atlasRateLimitHit, createAtlasCompany, searchAtlas } from "../client.server";
import { atlasSignatureHeader } from "../signature";

const SECRET = "s".repeat(32);
const ENV = { ATLAS_API_URL_ZA: "https://atlas-za.example.com", ATLAS_INTEGRATION_SECRET: SECRET };
const T = 1_800_000_000;

describe("signature vector shared with Atlas", () => {
  it("matches the Go test vector", () => {
    expect(
      atlasSignatureHeader(SECRET, "GET", "/api/v1/integrations/crm/companies/search?name=Flores+Ltd&limit=10", "ZA", "", T)
    ).toBe("t=1800000000,v1=982b3e9a302578fa456ba98279a6f204556829271fa7234c797504a8c63b0c57");
  });
});

describe("env", () => {
  it("resolves url + secret, or says why not", () => {
    expect(atlasTarget(ENV, "ZA")).toEqual({ ok: true, baseUrl: "https://atlas-za.example.com", secret: SECRET });
    expect(atlasTarget(ENV, "BR")).toEqual({ ok: false, reason: "missing_url" });
    expect(atlasTarget({ ATLAS_API_URL_ZA: "https://a.com" }, "ZA")).toEqual({ ok: false, reason: "missing_secret" });
    for (const bad of ["http://a.com", "https://a.com/x", "https://u:p@a.com", "https://a.com/?q=1", "nope"]) {
      expect(atlasTarget({ ...ENV, ATLAS_API_URL_ZA: bad }, "ZA")).toEqual({ ok: false, reason: "invalid_url" });
    }
    expect(atlasTarget({ ...ENV, ATLAS_API_URL_ZA: "http://localhost:8080" }, "ZA").ok).toBe(true);
    expect(atlasTarget({ ...ENV, ATLAS_API_URL_ZA: "http://localhost:8080", NODE_ENV: "production" }, "ZA").ok).toBe(false);
    expect(Object.keys(atlasTargets(ENV))).toEqual(["BR", "ZA", "US"]);
  });
});

const company = {
  atlasRef: "atlas:ZA:1", id: 1, name: "Flores", match: "exact", reason: "name", score: 1,
};
const jsonRes = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("client", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("not_configured without a fetch", async () => {
    const r = await searchAtlas({ country: "BR", name: "Flores" }, { env: ENV });
    expect(r).toEqual({ ok: false, code: "not_configured" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fetches exactly the signed path and query", async () => {
    fetchMock.mockResolvedValue(jsonRes({ companies: [company] }));
    const r = await searchAtlas({ country: "ZA", name: "Flores Ltd", limit: 10 }, { env: ENV, now: T });
    expect(r.ok && r.data.companies[0].id).toBe("1");
    const [url, init] = fetchMock.mock.calls[0];
    const path = "/api/v1/integrations/crm/companies/search?name=Flores+Ltd&limit=10";
    expect(url).toBe(`https://atlas-za.example.com${path}`);
    expect(init.headers["x-oboya-signature"]).toBe(atlasSignatureHeader(SECRET, "GET", path, "ZA", "", T));
    expect(init.headers["x-atlas-country"]).toBe("ZA");
    expect(init).toMatchObject({ redirect: "error", cache: "no-store" });
  });

  it("maps errors to allowlisted codes", async () => {
    fetchMock.mockResolvedValueOnce(jsonRes({ error: "unauthorized", secret: "x" }, 401));
    expect(await searchAtlas({ country: "ZA", name: "Flores" }, { env: ENV })).toEqual({ ok: false, code: "unauthorized" });
    fetchMock.mockResolvedValueOnce(jsonRes({ error: "weird" }, 500));
    expect(await atlasOptions({ country: "ZA" }, { env: ENV })).toEqual({ ok: false, code: "unavailable" });
    fetchMock.mockResolvedValueOnce(jsonRes({ error: "bad_cnpj" }, 422));
    const input = { name: "A", segmentId: "1", activityCode: "1" };
    const req = { country: "ZA", captureKey: "00000000-0000-4000-8000-000000000000", company: input };
    expect(await createAtlasCompany(req, "a@b.c", { env: ENV })).toEqual({ ok: false, code: "bad_cnpj" });
    fetchMock.mockResolvedValueOnce(jsonRes({ error: "exists", companies: [company] }, 409));
    const r = await createAtlasCompany(req, "a@b.c", { env: ENV });
    expect(!r.ok && r.code === "exists" && r.companies?.length).toBe(1);
  });

  it("allowlists busy (503) and capture_key_reused (409)", async () => {
    fetchMock.mockResolvedValueOnce(jsonRes({ error: "busy" }, 503));
    expect(await searchAtlas({ country: "ZA", name: "Flores" }, { env: ENV })).toEqual({ ok: false, code: "busy" });
    const req = { country: "ZA", captureKey: "00000000-0000-4000-8000-000000000000", company: { name: "A", segmentId: "1", activityCode: "1" } };
    fetchMock.mockResolvedValueOnce(jsonRes({ error: "capture_key_reused" }, 409));
    expect(await createAtlasCompany(req, "a@b.c", { env: ENV })).toEqual({ ok: false, code: "capture_key_reused" });
  });

  it("invalid shape, redirect/network failure and oversize responses fail closed", async () => {
    fetchMock.mockResolvedValueOnce(jsonRes({ nope: 1 }));
    expect(await searchAtlas({ country: "ZA", name: "Flores" }, { env: ENV })).toEqual({ ok: false, code: "invalid_response" });
    fetchMock.mockRejectedValueOnce(new TypeError("redirect"));
    expect(await searchAtlas({ country: "ZA", name: "Flores" }, { env: ENV })).toEqual({ ok: false, code: "unavailable" });
    fetchMock.mockResolvedValueOnce(
      new Response("x".repeat(1_100_000), { status: 200, headers: { "content-type": "application/json" } })
    );
    expect(await searchAtlas({ country: "ZA", name: "Flores" }, { env: ENV })).toEqual({ ok: false, code: "invalid_response" });
  });

  it("signs the exact POST body", async () => {
    fetchMock.mockResolvedValue(jsonRes({ atlasRef: "atlas:ZA:9", id: 9 }, 201));
    const input = { name: "A", segmentId: "1", activityCode: "1" };
    const req = { country: "ZA", captureKey: "00000000-0000-4000-8000-000000000000", company: input };
    const r = await createAtlasCompany(req, "a@b.c", { env: ENV, now: T });
    expect(r.ok).toBe(true);
    const [, init] = fetchMock.mock.calls[0];
    expect(JSON.parse(init.body)).toMatchObject({ userEmail: "a@b.c", captureKey: req.captureKey });
    expect(init.headers["x-oboya-signature"]).toBe(
      atlasSignatureHeader(SECRET, "POST", "/api/v1/integrations/crm/companies", "ZA", init.body, T)
    );
  });
});

describe("rate limit", () => {
  it("60/60 s on capture.atlas, fails closed", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: true, error: null });
    expect(await atlasRateLimitHit({ rpc })).toBe(true);
    expect(rpc).toHaveBeenCalledWith("crm_rate_limit_hit", { p_bucket: "capture.atlas", p_max: 60, p_window_seconds: 60 });
    rpc.mockResolvedValue({ data: false, error: null });
    expect(await atlasRateLimitHit({ rpc })).toBe(false);
    rpc.mockResolvedValue({ data: null, error: { message: "x" } });
    expect(await atlasRateLimitHit({ rpc })).toBe(false);
  });
});
