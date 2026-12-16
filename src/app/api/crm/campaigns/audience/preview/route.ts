import { NextResponse } from "next/server";
import { campaignDbError } from "@/lib/crm/campaigns/api.server";
import { AudiencePreviewRequestSchema, type AudiencePreview } from "@/lib/crm/campaigns/contract";
import { crmGuard } from "@/lib/crm/server/require-crm-auth";
import { parseBody } from "@/lib/crm/setup/api.server";

export const dynamic = "force-dynamic";

/** POST `{ segment }` -> `{ preview: AudiencePreview }` (counted with the caller's own visibility). */
export async function POST(request: Request) {
  const guard = await crmGuard("campaigns", "view");
  if (guard instanceof NextResponse) return guard;
  const parsed = await parseBody(request, AudiencePreviewRequestSchema);
  if (parsed instanceof NextResponse) return parsed;
  const { data, error } = await guard.supabase.rpc("crm_campaign_audience_preview", { p_segment: parsed.data.segment });
  if (error) return campaignDbError(error, "Audience preview");
  return NextResponse.json({ preview: data as AudiencePreview });
}
