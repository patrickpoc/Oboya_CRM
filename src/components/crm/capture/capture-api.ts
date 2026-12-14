"use client";

import { ApiError, apiFetch } from "@/components/crm/common/api";
import { ATLAS_ERROR_CODES } from "@/lib/crm/capture/contract";
import type {
  AtlasCreateRequest,
  AtlasCreateResponse,
  AtlasOptions,
  AtlasSearchResponse,
  CaptureCommitRequest,
  CaptureCommitResponse,
  CaptureMatchRequest,
  CaptureMatchResponse,
} from "@/lib/crm/capture/contract";
import type { EventCreate } from "@/lib/crm/events/api-contract";

/** Key under `capture.atlas.errors` for an Atlas proxy failure (unknown codes fall back by status, then "unavailable"). */
export function atlasErrorKey(e: unknown): string {
  if (!(e instanceof ApiError)) return "unavailable";
  if ((ATLAS_ERROR_CODES as readonly string[]).includes(e.code)) return e.code;
  return e.status === 503 ? "busy" : "unavailable";
}

const qs = (params: Record<string, string | undefined>) => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v) q.set(k, v);
  return q.toString();
};

export const searchAtlasApi = (p: { country: string; name?: string; registration?: string; domain?: string; city?: string }) =>
  apiFetch<AtlasSearchResponse>(`/api/crm/capture/atlas/search?${qs(p)}`, { quiet: true });
export const atlasOptionsApi = (p: { country: string; city?: string; state?: string }) =>
  apiFetch<AtlasOptions>(`/api/crm/capture/atlas/options?${qs(p)}`, { quiet: true });
export const createAtlasCompanyApi = (body: AtlasCreateRequest) =>
  apiFetch<AtlasCreateResponse>("/api/crm/capture/atlas/companies", { method: "POST", body: JSON.stringify(body) });
export const captureMatchApi = (body: CaptureMatchRequest) =>
  apiFetch<CaptureMatchResponse>("/api/crm/capture/match", { method: "POST", body: JSON.stringify(body), quiet: true });
export const captureCommitApi = (body: CaptureCommitRequest) =>
  apiFetch<CaptureCommitResponse>("/api/crm/capture/commit", { method: "POST", body: JSON.stringify(body), quiet: true });
export const quickCreateEventApi = (body: EventCreate) =>
  apiFetch<{ id: string }>("/api/crm/events", { method: "POST", body: JSON.stringify(body) });
