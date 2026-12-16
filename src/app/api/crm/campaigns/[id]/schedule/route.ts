import { NextResponse } from "next/server";
import { campaignDbError, invalidId } from "@/lib/crm/campaigns/api.server";
import { ScheduleRequestSchema, type ScheduleResult } from "@/lib/crm/campaigns/contract";
import { crmGuard } from "@/lib/crm/server/require-crm-auth";
import { parseBody, type IdParams } from "@/lib/crm/setup/api.server";

export const dynamic = "force-dynamic";

/**
 * POST `{ scheduledAt? }` (absent = now) -> `{ result: { total, scheduled_at } }`. Snapshots
 * the audience visible to the caller. 409 `campaign_not_draft`, 422 `en_template_required |
 * sender_required | audience_empty | audience_too_large | invalid_schedule`.
 */
export async function POST(request: Request, { params }: IdParams) {
  const guard = await crmGuard("campaigns", "edit");
  if (guard instanceof NextResponse) return guard;
  const { id } = await params;
  const bad = invalidId(id);
  if (bad) return bad;
  const parsed = await parseBody(request, ScheduleRequestSchema);
  if (parsed instanceof NextResponse) return parsed;
  const { data, error } = await guard.supabase.rpc("crm_campaign_schedule", {
    p_id: id,
    p_at: parsed.data.scheduledAt ?? null,
  });
  if (error) return campaignDbError(error, "Campaign schedule");
  return NextResponse.json({ result: data as ScheduleResult });
}

/** DELETE: cancels a scheduled/sending campaign. `{ status: "cancelled" }`; 409 `campaign_not_cancellable`. */
export async function DELETE(_request: Request, { params }: IdParams) {
  const guard = await crmGuard("campaigns", "edit");
  if (guard instanceof NextResponse) return guard;
  const { id } = await params;
  const bad = invalidId(id);
  if (bad) return bad;
  const { data, error } = await guard.supabase.rpc("crm_campaign_cancel", { p_id: id });
  if (error) return campaignDbError(error, "Campaign cancel");
  return NextResponse.json(data as { status: "cancelled" });
}
