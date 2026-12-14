import { NextResponse } from "next/server";
import { CAMPAIGN_COLUMNS, campaignDbError } from "@/lib/crm/campaigns/api.server";
import { CampaignCreateSchema } from "@/lib/crm/campaigns/contract";
import { crmGuard } from "@/lib/crm/server/require-crm-auth";
import { parseBody } from "@/lib/crm/setup/api.server";

export const dynamic = "force-dynamic";

/** GET: `{ campaigns: CampaignRow[] }`, newest first (max 200). */
export async function GET() {
  const guard = await crmGuard("campaigns", "view");
  if (guard instanceof NextResponse) return guard;
  const { data, error } = await guard.supabase
    .from("crm_campaigns")
    .select(CAMPAIGN_COLUMNS)
    .is("deleted_at", null)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(200);
  if (error) return campaignDbError(error, "Campaign list");
  return NextResponse.json({ campaigns: data ?? [] });
}

/** POST: creates a draft. 201 `{ campaign: CampaignRow }`. */
export async function POST(request: Request) {
  const guard = await crmGuard("campaigns", "create");
  if (guard instanceof NextResponse) return guard;
  const parsed = await parseBody(request, CampaignCreateSchema);
  if (parsed instanceof NextResponse) return parsed;
  const v = parsed.data;
  const { data, error } = await guard.supabase
    .from("crm_campaigns")
    .insert({
      name: v.name,
      kind: v.kind,
      sender_account_id: v.senderAccountId ?? null,
      segment: v.segment,
      product_ids: v.productIds,
      batch_size: v.batchSize,
      send_interval_ms: v.sendIntervalMs,
    })
    .select(CAMPAIGN_COLUMNS)
    .single();
  if (error) return campaignDbError(error, "Campaign create");
  return NextResponse.json({ campaign: data }, { status: 201 });
}
