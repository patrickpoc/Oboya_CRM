import { NextResponse } from "next/server";
import { crmGuard } from "@/lib/crm/server/require-crm-auth";
import { dbErrorResponse, jsonError } from "@/lib/crm/setup/api.server";
import { loadDefaultPipeline } from "@/lib/crm/setup/stages.server";

export const dynamic = "force-dynamic";

/**
 * POST /api/crm/stages/country-pipeline: the country on screen gets its own pipeline, a copy of the shared one that its own
 * administrators can then edit (Setup -> Pipeline stages). Super admins only; the database function checks it again.
 */
export async function POST() {
  const guard = await crmGuard("setup_pipeline", "create");
  if (guard instanceof NextResponse) return guard;
  if (guard.user.role !== "super_admin") return jsonError(403, "forbidden", "Forbidden");
  if (!guard.activeCountry) return jsonError(400, "no_country", "Choose a country first");

  const { error } = await guard.supabase.rpc("crm_create_country_pipeline", { p_country: guard.activeCountry });
  if (error) return dbErrorResponse(error, "Country pipeline create");

  const result = await loadDefaultPipeline(guard.supabase, guard.activeCountry);
  if ("error" in result) return dbErrorResponse(result.error, "Stages read");
  return NextResponse.json(result, { status: 201 });
}