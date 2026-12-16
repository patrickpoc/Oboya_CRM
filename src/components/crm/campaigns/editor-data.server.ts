import "server-only";

import { fetchCampaignProducts, type CampaignProduct } from "@/lib/crm/campaigns/products";
import type { CampaignRow, CampaignTemplateRow } from "@/lib/crm/campaigns/contract";
import { listAccounts } from "@/lib/crm/email/account-repository";
import type { Option } from "@/lib/crm/objects/types";
import { getPicklists } from "@/lib/crm/repositories/lookups";
import type { CrmSupabaseClient } from "@/lib/supabase/server";

export type SenderOption = { id: string; label: string; email: string; enabled: boolean };
export type EditorData = {
  campaign: CampaignRow | null;
  templates: CampaignTemplateRow[];
  senders: SenderOption[];
  products: CampaignProduct[];
  picklists: { segment: Option[]; industry: Option[]; productInterest: Option[] };
};

/** Everything the campaign editor needs, read with the user-scoped client (RLS decides visibility). */
export async function loadEditorData(
  supabase: CrmSupabaseClient,
  userId: string,
  campaign: CampaignRow | null,
): Promise<EditorData> {
  const [templates, accounts, picklists, selected] = await Promise.all([
    campaign
      ? supabase
          .from("crm_campaign_templates")
          .select("id, campaign_id, locale, subject, preheader, body")
          .eq("campaign_id", campaign.id)
      : Promise.resolve({ data: [] }),
    listAccounts(supabase, userId, undefined, 100).catch(() => ({ accounts: [] })),
    getPicklists(supabase),
    fetchCampaignProducts(supabase, campaign?.product_ids ?? []).catch(() => []),
  ]);
  const byId = new Map<string, CampaignProduct>();
  for (const p of selected) byId.set(p.id, p);
  return {
    campaign,
    templates: (templates.data ?? []) as CampaignTemplateRow[],
    senders: accounts.accounts.map((a) => ({ id: a.id, label: a.label, email: a.email, enabled: a.enabled })),
    products: [...byId.values()],
    picklists: {
      segment: picklists.segment ?? [],
      industry: picklists.industry ?? [],
      productInterest: picklists.product_interest ?? [],
    },
  };
}

const CAMPAIGN_COLUMNS =
  "id, name, kind, status, sender_account_id, segment, product_ids, batch_size, send_interval_ms, scheduled_at, scheduled_by, started_at, finished_at, counts, owner_id, created_by, created_at, updated_at";

export async function getCampaignRow(supabase: CrmSupabaseClient, id: string): Promise<CampaignRow | null> {
  const { data } = await supabase
    .from("crm_campaigns")
    .select(CAMPAIGN_COLUMNS)
    .eq("id", id)
    .is("deleted_at", null)
    .maybeSingle();
  return (data as CampaignRow | null) ?? null;
}

export async function listCampaignRows(supabase: CrmSupabaseClient): Promise<CampaignRow[]> {
  const { data } = await supabase
    .from("crm_campaigns")
    .select(CAMPAIGN_COLUMNS)
    .is("deleted_at", null)
    .order("created_at", { ascending: false })
    .limit(200);
  return (data ?? []) as CampaignRow[];
}
