import "server-only";

import type { z } from "zod";
import type {
  AtlasCreateRequest,
  AtlasCreateResponse,
  AtlasErrorCode,
  AtlasOptions,
  AtlasOptionsQuery,
  AtlasSearchQuery,
  AtlasSearchResponse,
  AtlasSearchResult,
} from "@/lib/crm/capture/contract";
import { atlasTarget } from "./env.server";
import {
  allowlistedCode,
  atlasCreateResponseSchema,
  atlasErrorBodySchema,
  atlasOptionsSchema,
  atlasSearchResponseSchema,
} from "./outbound-schema";
import { atlasSignatureHeader, COUNTRY_HEADER, SIGNATURE_HEADER } from "./signature";

const BASE_PATH = "/api/v1/integrations/crm";
const MAX_BODY = 1_000_000;
const TIMEOUT_MS = 10_000;

export type AtlasResult<T> =
  | { ok: true; data: T }
  | { ok: false; code: AtlasErrorCode; companies?: AtlasSearchResult[] };

type Opts = { env?: Record<string, string | undefined>; now?: number };

async function readCapped(res: Response): Promise<unknown> {
  const len = Number(res.headers.get("content-length") ?? 0);
  if (len > MAX_BODY || !res.body) throw new Error("too_large");
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > MAX_BODY) {
      await reader.cancel();
      throw new Error("too_large");
    }
    chunks.push(value);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

/** Signs and sends one request. The exact path+query string is signed and fetched; nothing from Atlas is echoed. */
async function call<S extends z.ZodType>(
  country: string,
  method: "GET" | "POST",
  route: string,
  query: URLSearchParams | null,
  body: string,
  schema: S,
  opts: Opts
): Promise<AtlasResult<z.output<S>>> {
  const cc = country.trim().toUpperCase();
  const target = atlasTarget(opts.env ?? process.env, cc);
  if (!target.ok) return { ok: false, code: "not_configured" };

  const qs = query?.toString();
  const pathWithQuery = `${BASE_PATH}${route}${qs ? `?${qs}` : ""}`;
  const headers: Record<string, string> = {
    accept: "application/json",
    [COUNTRY_HEADER]: cc,
    [SIGNATURE_HEADER]: atlasSignatureHeader(target.secret, method, pathWithQuery, cc, body, opts.now),
  };
  if (method === "POST") headers["content-type"] = "application/json";

  let res: Response;
  try {
    res = await fetch(target.baseUrl + pathWithQuery, {
      method,
      headers,
      body: method === "POST" ? body : undefined,
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    return { ok: false, code: "unavailable" };
  }

  let json: unknown;
  try {
    json = await readCapped(res);
  } catch {
    await res.body?.cancel().catch(() => undefined);
    return { ok: false, code: res.ok ? "invalid_response" : errorFor(res.status) };
  }

  if (!res.ok) {
    const err = atlasErrorBodySchema.safeParse(json);
    if (res.status === 409 && err.success && err.data.error === "exists") {
      return { ok: false, code: "exists", companies: err.data.companies ?? [] };
    }
    const byStatus = errorFor(res.status);
    return { ok: false, code: byStatus !== "unavailable" ? byStatus : allowlistedCode(err.success ? err.data.error : undefined) };
  }
  const parsed = schema.safeParse(json);
  return parsed.success ? { ok: true, data: parsed.data } : { ok: false, code: "invalid_response" };
}

function errorFor(status: number): AtlasErrorCode {
  if (status === 401) return "unauthorized";
  if (status === 403) return "wrong_country";
  if (status === 404) return "crm_off";
  if (status === 429) return "rate_limited";
  return "unavailable";
}

export function searchAtlas(q: AtlasSearchQuery, opts: Opts = {}): Promise<AtlasResult<AtlasSearchResponse>> {
  const p = new URLSearchParams();
  if (q.name) p.set("name", q.name);
  if (q.registration) p.set("registration", q.registration);
  if (q.domain) p.set("domain", q.domain);
  if (q.city) p.set("city", q.city);
  p.set("limit", String(q.limit ?? 10));
  return call(q.country, "GET", "/companies/search", p, "", atlasSearchResponseSchema, opts);
}

export function atlasOptions(q: AtlasOptionsQuery, opts: Opts = {}): Promise<AtlasResult<AtlasOptions>> {
  const p = new URLSearchParams();
  if (q.city) p.set("city", q.city);
  if (q.state) p.set("state", q.state);
  return call(q.country, "GET", "/options", p, "", atlasOptionsSchema, opts);
}

export function createAtlasCompany(
  req: AtlasCreateRequest,
  userEmail: string,
  opts: Opts = {}
): Promise<AtlasResult<AtlasCreateResponse>> {
  const body = JSON.stringify({ captureKey: req.captureKey, userEmail, company: req.company });
  return call(req.country, "POST", "/companies", null, body, atlasCreateResponseSchema, opts);
}

type RpcClient = { rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message?: string } | null }> };

/** 60 Atlas calls per 60 s per user (Atlas has no rate limit of its own). Fails closed. */
export async function atlasRateLimitHit(supabase: RpcClient): Promise<boolean> {
  const { data, error } = await supabase.rpc("crm_rate_limit_hit", {
    p_bucket: "capture.atlas",
    p_max: 60,
    p_window_seconds: 60,
  });
  return !error && data === true;
}

const STATUS: Record<AtlasErrorCode, number> = {
  not_configured: 503,
  unauthorized: 502,
  wrong_country: 502,
  crm_off: 503,
  rate_limited: 429,
  invalid_response: 502,
  unavailable: 502,
  exists: 409,
  name_required: 422,
  bad_cnpj: 422,
  bad_cnae: 422,
  bad_municipality: 422,
  bad_phone: 422,
  bad_segment: 422,
  busy: 503,
  capture_key_reused: 409,
};
export const atlasHttpStatus = (code: AtlasErrorCode) => STATUS[code];

/** The error body relayed to the browser: an allowlisted code (and the existing companies on 409). */
export function atlasErrorResponse(r: { code: AtlasErrorCode; companies?: AtlasSearchResult[] }) {
  return Response.json({ error: r.code, code: r.code, ...(r.companies ? { companies: r.companies } : {}) }, { status: STATUS[r.code] });
}
