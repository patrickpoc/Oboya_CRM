import { NextResponse } from "next/server";
import { crmGuard } from "@/lib/crm/server/require-crm-auth";
import { dbErrorResponse, isUuid, jsonError, parseBody, type IdParams } from "@/lib/crm/setup/api.server";
import { userCountriesSchema } from "@/lib/crm/setup/countries";

/** PUT /api/crm/country-access/:userId { countries, defaultCode }: the countries a person works in (replaces the list). */
export async function PUT(request: Request, { params }: IdParams) {
  const guard = await crmGuard("setup_users", "edit");
  if (guard instanceof NextResponse) return guard;
  if (guard.user.role !== "super_admin") return jsonError(403, "forbidden", "Forbidden");
  const { id } = await params;
  if (!isUuid(id)) return jsonError(400, "invalid_input", "Invalid input");
  const body = await parseBody(request, userCountriesSchema);
  if (body instanceof NextResponse) return body;

  const { error } = await guard.supabase.rpc("crm_set_user_countries", {
    p_user: id,
    p_codes: body.data.countries,
    p_default: body.data.defaultCode,
  });
  if (error) return dbErrorResponse(error, "Country access update");
  return NextResponse.json({ ok: true });
}