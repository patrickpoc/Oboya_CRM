import { NextResponse } from "next/server";
import { z } from "zod";
import {
  TEMPLATE_COLUMNS,
  campaignDbError,
  invalidId,
  loadCampaign,
  notFound,
  parseQuery,
} from "@/lib/crm/campaigns/api.server";
import { CAMPAIGN_LOCALES, CampaignTemplateSchema } from "@/lib/crm/campaigns/contract";
import { crmGuard } from "@/lib/crm/server/require-crm-auth";
import { jsonError, parseBody, type IdParams } from "@/lib/crm/setup/api.server";

export const dynamic = "force-dynamic";

async function draftCampaign(supabase: Parameters<typeof loadCampaign>[0], id: string) {
  const campaign = await loadCampaign(supabase, id);
  if (!campaign) return notFound();
  if (campaign.status !== "draft") return jsonError(409, "campaign_not_draft", "campaign_not_draft");
  return null;
}

/** PUT: create or replace the template of one locale (draft only). `{ template }`. */
export async function PUT(request: Request, { params }: IdParams) {
  const guard = await crmGuard("campaigns", "edit");
  if (guard instanceof NextResponse) return guard;
  const { id } = await params;
  const bad = invalidId(id);
  if (bad) return bad;
  const parsed = await parseBody(request, CampaignTemplateSchema);
  if (parsed instanceof NextResponse) return parsed;
  const v = parsed.data;
  try {
    const blocked = await draftCampaign(guard.supabase, id);
    if (blocked) return blocked;
    const values = { subject: v.subject, preheader: v.preheader ?? null, body: v.body };
    const existing = await guard.supabase
      .from("crm_campaign_templates")
      .select("id")
      .eq("campaign_id", id)
      .eq("locale", v.locale)
      .maybeSingle();
    if (existing.error) throw existing.error;
    const { data, error } = existing.data
      ? await guard.supabase.from("crm_campaign_templates").update(values).eq("id", existing.data.id).select(TEMPLATE_COLUMNS).single()
      : await guard.supabase
          .from("crm_campaign_templates")
          .insert({ campaign_id: id, locale: v.locale, ...values })
          .select(TEMPLATE_COLUMNS)
          .single();
    if (error) throw error;
    return NextResponse.json({ template: data });
  } catch (error) {
    return campaignDbError(error as { code?: string; message?: string }, "Campaign template save");
  }
}

const LocaleQuery = z.object({ locale: z.enum(CAMPAIGN_LOCALES) });

/** DELETE `?locale=`: removes one locale template (draft only). `{ ok: true }`. */
export async function DELETE(request: Request, { params }: IdParams) {
  const guard = await crmGuard("campaigns", "edit");
  if (guard instanceof NextResponse) return guard;
  const { id } = await params;
  const bad = invalidId(id);
  if (bad) return bad;
  const q = parseQuery(request, LocaleQuery);
  if (q instanceof NextResponse) return q;
  try {
    const blocked = await draftCampaign(guard.supabase, id);
    if (blocked) return blocked;
    const { error } = await guard.supabase.from("crm_campaign_templates").delete().eq("campaign_id", id).eq("locale", q.data.locale);
    if (error) throw error;
    return NextResponse.json({ ok: true });
  } catch (error) {
    return campaignDbError(error as { code?: string; message?: string }, "Campaign template delete");
  }
}
