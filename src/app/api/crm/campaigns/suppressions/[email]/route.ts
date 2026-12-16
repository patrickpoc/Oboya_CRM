import { NextResponse } from "next/server";
import { campaignDbError, notFound } from "@/lib/crm/campaigns/api.server";
import { SuppressionCreateSchema } from "@/lib/crm/campaigns/contract";
import { jsonError } from "@/lib/crm/setup/api.server";
import { crmGuard } from "@/lib/crm/server/require-crm-auth";

export const dynamic = "force-dynamic";

/** DELETE: removes an address from the suppression list (campaigns.delete). `{ ok: true }`; the address is URL-encoded. */
export async function DELETE(_request: Request, { params }: { params: Promise<{ email: string }> }) {
  const guard = await crmGuard("campaigns", "delete");
  if (guard instanceof NextResponse) return guard;
  const raw = (await params).email;
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return notFound();
  }
  const parsed = SuppressionCreateSchema.safeParse({ email: decoded });
  if (!parsed.success) return notFound();
  // Unsubscribe / complaint entries are protected (the delete policy only allows manual and bounce).
  const { data: existing, error: readError } = await guard.supabase
    .from("crm_email_suppressions")
    .select("reason")
    .eq("email_norm", parsed.data.email)
    .maybeSingle();
  if (readError) return campaignDbError(readError, "Suppression read");
  if (!existing) return notFound();
  if (existing.reason !== "manual" && existing.reason !== "bounce") {
    return jsonError(403, "suppression_protected", "suppression_protected");
  }
  const { data, error } = await guard.supabase
    .from("crm_email_suppressions")
    .delete()
    .eq("email_norm", parsed.data.email)
    .select("email_norm")
    .maybeSingle();
  if (error) return campaignDbError(error, "Suppression delete");
  if (!data) return notFound();
  return NextResponse.json({ ok: true });
}
