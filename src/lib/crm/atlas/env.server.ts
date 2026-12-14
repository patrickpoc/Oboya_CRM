import "server-only";

import { secretForCountry } from "./signature";

type Env = Record<string, string | undefined>;

export const ATLAS_COUNTRIES = ["BR", "ZA", "US"] as const;
export type AtlasTargetReason = "missing_url" | "invalid_url" | "missing_secret";
export type AtlasTarget = { ok: true; baseUrl: string; secret: string } | { ok: false; reason: AtlasTargetReason };

/** The Atlas of one country: ATLAS_API_URL_<CC> (an origin) plus the integration secret of that country. */
export function atlasTarget(env: Env, country: string): AtlasTarget {
  const cc = country.trim().toUpperCase();
  const raw = env[`ATLAS_API_URL_${cc}`]?.trim();
  if (!raw) return { ok: false, reason: "missing_url" };
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: "invalid_url" };
  }
  const local = url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1");
  if (
    (url.protocol !== "https:" && !(local && env.NODE_ENV !== "production")) ||
    url.search || url.hash || url.username || url.password || (url.pathname !== "/" && url.pathname !== "")
  ) {
    return { ok: false, reason: "invalid_url" };
  }
  const secret = secretForCountry(env, cc);
  if (!secret) return { ok: false, reason: "missing_secret" };
  return { ok: true, baseUrl: url.origin, secret };
}

/** Every country with a resolved target (url and secret). */
export function atlasTargets(env: Env): Record<string, AtlasTarget> {
  return Object.fromEntries(ATLAS_COUNTRIES.map((cc) => [cc, atlasTarget(env, cc)]));
}

/** Country codes where Atlas is usable (safe for pages: codes only). */
export function atlasEnabledCountries(env: Env = process.env): string[] {
  return ATLAS_COUNTRIES.filter((cc) => atlasTarget(env, cc).ok);
}
