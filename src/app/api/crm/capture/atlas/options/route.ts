import { NextResponse } from "next/server";
import { atlasErrorResponse, atlasOptions, atlasRateLimitHit } from "@/lib/crm/atlas/client.server";
import { atlasOptionsQuerySchema } from "@/lib/crm/capture/contract";
import { crmGuard } from "@/lib/crm/server/require-crm-auth";
import { jsonError } from "@/lib/crm/setup/api.server";

export const dynamic = "force-dynamic";

/** GET /api/crm/capture/atlas/options: events.create -> signed Atlas options (60 calls / 60 s per user). */
export async function GET(request: Request) {
  const guard = await crmGuard("events", "create");
  if (guard instanceof NextResponse) return guard;
  const parsed = atlasOptionsQuerySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!parsed.success) return jsonError(400, "invalid_input", "Invalid input");
  if (!(await atlasRateLimitHit(guard.supabase))) return jsonError(429, "rate_limited", "Too many requests");

  const result = await atlasOptions(parsed.data);
  return result.ok ? NextResponse.json(result.data) : atlasErrorResponse(result);
}
