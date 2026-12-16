import type { CrmSupabaseClient } from "@/lib/supabase/server";
import { RepositoryError } from "@/lib/crm/objects/errors";
import { CAMPAIGN_PRODUCTS_MAX } from "./contract";
import type { LocalizedText } from "@/lib/crm/products/format";
import { likePattern } from "@/lib/crm/products/query";

/** Product fields a campaign card needs (active `crm_products` rows only). */
export type CampaignProduct = {
  id: string;
  sku: string | null;
  name: LocalizedText;
  short_description: LocalizedText;
  image_url: string | null;
  prices: Record<string, number> | null;
};

const COLUMNS = "id, sku, name, short_description, image_url, prices";

/** Products for a campaign, in the order of `ids`; inactive/unknown ids are dropped. User-scoped client (RLS: products.view). */
export async function fetchCampaignProducts(client: CrmSupabaseClient, ids: readonly string[]): Promise<CampaignProduct[]> {
  const unique = [...new Set(ids)].slice(0, CAMPAIGN_PRODUCTS_MAX);
  if (unique.length === 0) return [];
  const { data, error } = await client.from("crm_products").select(COLUMNS).in("id", unique).eq("is_active", true);
  if (error) throw new RepositoryError(error, "products");
  const byId = new Map((data as unknown as CampaignProduct[]).map((p) => [p.id, p]));
  return unique.flatMap((id) => byId.get(id) ?? []);
}

/** Picker search over active products (sku / names). */
export async function searchCampaignProducts(client: CrmSupabaseClient, q: string, limit = 20): Promise<CampaignProduct[]> {
  let req = client.from("crm_products").select(COLUMNS).eq("is_active", true);
  const term = q.trim();
  if (term) req = req.ilike("search_text", likePattern(term));
  const { data, error } = await req.order("name->>en", { ascending: true }).order("id").limit(Math.min(Math.max(limit, 1), 50));
  if (error) throw new RepositoryError(error, "products");
  return (data ?? []) as unknown as CampaignProduct[];
}
