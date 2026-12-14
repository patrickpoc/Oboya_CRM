import { NextResponse } from "next/server";
import {
  CAMPAIGN_COLUMNS,
  campaignDbError,
  invalidId,
  loadCampaign,
  loadTemplates,
  notFound,
} from "@/lib/crm/campaigns/api.server";
import { CampaignUpdateSchema } from "@/lib/crm/campaigns/contract";
import { crmGuard } from "@/lib/crm/server/require-crm-auth";
import { parseBody, type IdParams } from "@/lib/crm/setup/api.server";

export const dynamic = "force-dynamic";

/** GET: `{ campaign: CampaignRow, templates: CampaignTemplateRow[] }`. */
export async function GET(_request: Request, { params }: IdParams) {
  const guard = await crmGuard("campaigns", "view");
  if (guard instanceof NextResponse) return guard;
  const { id } = await params;
  const bad = invalidId(id);
  if (bad) return bad;
  try {
    const campaign = await loadCampaign(guard.supabase, id);
    if (!campaign) return notFound();
    return NextResponse.json({ campaign, templates: await loadTemplates(guard.supabase, id) });
  } catch (error) {
    return campaignDbError(error as { code?: string; message?: string }, "Campaign read");
  }
}

/** PATCH (draft only; the DB guard answers 409 `campaign_not_draft`): `{ campaign }`. */
export async function PATCH(request: Request, { params }: IdParams) {
  const guard = await crmGuard("campaigns", "edit");
  if (guard instanceof NextResponse) return guard;
  const { id } = await params;
  const bad = invalidId(id);
  if (bad) return bad;
  const parsed = await parseBody(request, CampaignUpdateSchema);
  if (parsed instanceof NextResponse) return parsed;
  const v = parsed.data;
  const patch = {
    ...(v.name !== undefined && { name: v.name }),
    ...(v.kind !== undefined && { kind: v.kind }),
    ...(v.senderAccountId !== undefined && { sender_account_id: v.senderAccountId }),
    ...(v.segment !== undefined && { segment: v.segment }),
    ...(v.productIds !== undefined && { product_ids: v.productIds }),
    ...(v.batchSize !== undefined && { batch_size: v.batchSize }),
    ...(v.sendIntervalMs !== undefined && { send_interval_ms: v.sendIntervalMs }),
  };
  const { data, error } = await guard.supabase
    .from("crm_campaigns")
    .update(patch)
    .eq("id", id)
    .is("deleted_at", null)
    .select(CAMPAIGN_COLUMNS)
    .maybeSingle();
  if (error) return campaignDbError(error, "Campaign update");
  if (!data) return notFound();
  return NextResponse.json({ campaign: data });
}

/** DELETE: soft delete (draft/cancelled/sent/failed; the DB guard enforces it). `{ ok: true }`. */
export async function DELETE(_request: Request, { params }: IdParams) {
  const guard = await crmGuard("campaigns", "delete");
  if (guard instanceof NextResponse) return guard;
  const { id } = await params;
  const bad = invalidId(id);
  if (bad) return bad;
  const { data, error } = await guard.supabase
    .from("crm_campaigns")
    .update({ deleted_at: new Date().toISOString() })
    .eq("id", id)
    .is("deleted_at", null)
    .select("id")
    .maybeSingle();
  if (error) return campaignDbError(error, "Campaign delete");
  if (!data) return notFound();
  return NextResponse.json({ ok: true });
}
