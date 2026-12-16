import { NextResponse } from "next/server";
import { campaignDbError, invalidId, loadCampaign, notFound, rateLimited } from "@/lib/crm/campaigns/api.server";
import { runCampaignSend } from "@/lib/crm/server/admin-only/campaigns-send";
import { crmGuard } from "@/lib/crm/server/require-crm-auth";
import { jsonError, type IdParams } from "@/lib/crm/setup/api.server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * "Process now": sends one batch of this campaign (campaigns.edit, 12 per 5 minutes per user).
 * `{ run: { claimed, sent, failed, retried, stopped }, campaign: { status, counts } }`.
 * 409 `campaign_not_active` unless the campaign is scheduled or sending.
 */
export async function POST(_request: Request, { params }: IdParams) {
  const guard = await crmGuard("campaigns", "edit");
  if (guard instanceof NextResponse) return guard;
  const { id } = await params;
  const bad = invalidId(id);
  if (bad) return bad;
  const limited = await rateLimited(guard.supabase, "campaigns.dispatch", 12, 300);
  if (limited) return limited;

  try {
    // Visibility + status are checked with the user-scoped client before the service role runs.
    const before = await loadCampaign(guard.supabase, id);
    if (!before) return notFound();
    if (before.status !== "scheduled" && before.status !== "sending") {
      return jsonError(409, "campaign_not_active", "campaign_not_active");
    }
    const run = await runCampaignSend({ campaignId: id, maxBatches: 1 });
    const after = await loadCampaign(guard.supabase, id);
    return NextResponse.json({ run, campaign: after ? { status: after.status, counts: after.counts } : null });
  } catch (error) {
    return campaignDbError(error as { code?: string; message?: string }, "Campaign dispatch");
  }
}
