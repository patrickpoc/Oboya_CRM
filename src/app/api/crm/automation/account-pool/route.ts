import { NextResponse } from "next/server";
import { poolSettingsPatchSchema } from "@/lib/crm/account-pool/schemas";
import type { AccountPoolSettings } from "@/lib/crm/account-pool/types";
import { parsePatch } from "@/lib/crm/automation/api.server";
import { crmGuard } from "@/lib/crm/server/require-crm-auth";
import { dbErrorResponse, jsonError } from "@/lib/crm/setup/api.server";

export const dynamic = "force-dynamic";

const COLUMNS =
  "enabled,warn_after_months,release_after_months,lock_months,notify_manager_on_release,active_since,updated_at";

/** GET account-pool policy settings (automation.view). */
export async function GET() {
  const guard = await crmGuard("automation", "view");
  if (guard instanceof NextResponse) return guard;
  const { data, error } = await guard.supabase.from("crm_account_pool_settings").select(COLUMNS).eq("id", true).maybeSingle();
  if (error) return dbErrorResponse(error, "Account pool settings read");
  if (!data) return jsonError(404, "not_found", "Settings not found");
  return NextResponse.json({ settings: data as AccountPoolSettings }, { headers: { "cache-control": "no-store" } });
}

/** PATCH account-pool policy settings (automation.edit; RLS enforces it again). */
export async function PATCH(request: Request) {
  const guard = await crmGuard("automation", "edit");
  if (guard instanceof NextResponse) return guard;
  const body = await parsePatch(request, poolSettingsPatchSchema);
  if (body instanceof NextResponse) return body;
  const { data, error } = await guard.supabase
    .from("crm_account_pool_settings")
    .update(body.data)
    .eq("id", true)
    .select(COLUMNS)
    .maybeSingle();
  if (error) return dbErrorResponse(error, "Account pool settings update");
  if (!data) return jsonError(404, "not_found", "Settings not found");
  return NextResponse.json({ settings: data as AccountPoolSettings });
}
