import { NextResponse } from "next/server";
import { z } from "zod";
import { campaignDbError, parseQuery } from "@/lib/crm/campaigns/api.server";
import { fetchCampaignProducts, searchCampaignProducts } from "@/lib/crm/campaigns/products";
import { crmGuard } from "@/lib/crm/server/require-crm-auth";

export const dynamic = "force-dynamic";

const Query = z.object({
  q: z.string().trim().max(100).default(""),
  ids: z.string().max(5000).optional(),
});

/** GET `?q` (picker search) or `?ids=a,b` (resolve selected) -> `{ products: CampaignProduct[] }` (active products only). */
export async function GET(request: Request) {
  const guard = await crmGuard("campaigns", "view");
  if (guard instanceof NextResponse) return guard;
  const query = parseQuery(request, Query);
  if (query instanceof NextResponse) return query;
  try {
    const products = query.data.ids
      ? await fetchCampaignProducts(guard.supabase, query.data.ids.split(",").map((s) => s.trim()).filter(Boolean))
      : await searchCampaignProducts(guard.supabase, query.data.q);
    return NextResponse.json({ products });
  } catch (error) {
    return campaignDbError(error as { code?: string; message?: string }, "Campaign products");
  }
}
