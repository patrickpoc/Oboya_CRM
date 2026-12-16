import "server-only";

import { jsonError } from "@/lib/crm/setup/api.server";

type PgError = { code?: string; message?: string };

/** RPC errors of crm_capture_match / crm_capture_commit: the message is the code. Nothing else is echoed. */
export function captureRpcError(error: PgError, context: string) {
  const msg = (error.message ?? "").trim();
  if (error.code === "42501" || msg === "forbidden") return jsonError(403, "forbidden", "Forbidden");
  if (error.code === "23505" || msg === "exists") return jsonError(409, "exists", "Already exists");
  if (error.code === "54000" || msg === "rate_limited") return jsonError(429, "rate_limited", "Too many requests");
  if (msg === "bad_nominee" || msg === "owner_taken") return jsonError(422, msg, msg);
  if (error.code === "22023" || msg === "validation") return jsonError(422, "validation", "Invalid input");
  console.error(`[crm capture] ${context}:`, error.code);
  return jsonError(500, "unavailable", "Request failed");
}
