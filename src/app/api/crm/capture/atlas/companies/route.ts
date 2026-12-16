import { NextResponse } from "next/server";
import { atlasErrorResponse, atlasRateLimitHit, createAtlasCompany } from "@/lib/crm/atlas/client.server";
import { atlasCreateRequestSchema } from "@/lib/crm/capture/contract";
import { crmGuard } from "@/lib/crm/server/require-crm-auth";
import { jsonError, parseBody } from "@/lib/crm/setup/api.server";

export const dynamic = "force-dynamic";

/** POST /api/crm/capture/atlas/companies: accounts.create -> signed Atlas create, as the caller's email. */
export async function POST(request: Request) {
  const guard = await crmGuard("accounts", "create");
  if (guard instanceof NextResponse) return guard;
  const body = await parseBody(request, atlasCreateRequestSchema);
  if (body instanceof NextResponse) return body;
  if (!(await atlasRateLimitHit(guard.supabase))) return jsonError(429, "rate_limited", "Too many requests");

  const result = await createAtlasCompany(body.data, guard.user.email);
  return result.ok ? NextResponse.json(result.data) : atlasErrorResponse(result);
}
