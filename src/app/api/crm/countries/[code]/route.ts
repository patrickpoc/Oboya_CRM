import { NextResponse } from "next/server";
import { crmGuard } from "@/lib/crm/server/require-crm-auth";
import { dbErrorResponse, jsonError, parseBody } from "@/lib/crm/setup/api.server";
import { countryPatchSchema } from "@/lib/crm/setup/countries";

type Ctx = { params: Promise<{ code: string }> };

/** PATCH /api/crm/countries/:code: rename a country or open/close it (a closed one is hidden from everybody but super admins). */
export async function PATCH(request: Request, { params }: Ctx) {
  const guard = await crmGuard("setup_users", "edit");
  if (guard instanceof NextResponse) return guard;
  if (guard.user.role !== "super_admin") return jsonError(403, "forbidden", "Forbidden");
  const code = (await params).code.toUpperCase();
  if (!/^[A-Z]{2}$/.test(code)) return jsonError(400, "invalid_input", "Invalid input");
  const body = await parseBody(request, countryPatchSchema);
  if (body instanceof NextResponse) return body;

  const { data, error } = await guard.supabase
    .from("crm_countries")
    .update({
      ...(body.data.name !== undefined ? { name: body.data.name } : {}),
      ...(body.data.active !== undefined ? { active: body.data.active } : {}),
    })
    .eq("code", code)
    .select("code")
    .maybeSingle();
  if (error) return dbErrorResponse(error, "Country update");
  if (!data) return jsonError(404, "not_found", "Not found");
  return NextResponse.json({ ok: true });
}