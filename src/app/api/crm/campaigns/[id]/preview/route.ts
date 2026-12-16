import { NextResponse } from "next/server";
import { z } from "zod";
import {
  campaignDbError,
  invalidId,
  loadCampaign,
  notFound,
  renderCampaignSample,
  sampleUnsubscribeUrl,
} from "@/lib/crm/campaigns/api.server";
import { CAMPAIGN_LOCALES } from "@/lib/crm/campaigns/contract";
import { crmGuard } from "@/lib/crm/server/require-crm-auth";
import { jsonError, parseBody, type IdParams } from "@/lib/crm/setup/api.server";

export const dynamic = "force-dynamic";

const PreviewSchema = z.object({ locale: z.enum(CAMPAIGN_LOCALES).default("en") }).strict();

/** POST `{ locale }` -> `{ subject, html, text, locale }` rendered with sample merge data (English when the locale has no template). */
export async function POST(request: Request, { params }: IdParams) {
  const guard = await crmGuard("campaigns", "view");
  if (guard instanceof NextResponse) return guard;
  const { id } = await params;
  const bad = invalidId(id);
  if (bad) return bad;
  const parsed = await parseBody(request, PreviewSchema);
  if (parsed instanceof NextResponse) return parsed;
  try {
    const campaign = await loadCampaign(guard.supabase, id);
    if (!campaign) return notFound();
    const rendered = await renderCampaignSample(guard.supabase, campaign, parsed.data.locale, sampleUnsubscribeUrl());
    if (!rendered) return jsonError(422, "en_template_required", "en_template_required");
    return NextResponse.json(rendered);
  } catch (error) {
    return campaignDbError(error as { code?: string; message?: string }, "Campaign preview");
  }
}
