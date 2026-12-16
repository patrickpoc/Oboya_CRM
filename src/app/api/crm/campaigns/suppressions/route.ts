import { NextResponse } from "next/server";
import { z } from "zod";
import { campaignDbError, parseQuery } from "@/lib/crm/campaigns/api.server";
import { SuppressionCreateSchema } from "@/lib/crm/campaigns/contract";
import { likePattern } from "@/lib/crm/products/query";
import { crmGuard } from "@/lib/crm/server/require-crm-auth";
import { parseBody } from "@/lib/crm/setup/api.server";

export const dynamic = "force-dynamic";

const COLUMNS = "email_norm, reason, campaign_id, created_at, created_by";
const ListQuery = z.object({
  q: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).max(100000).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});

/** GET `?q&page&pageSize` -> `{ suppressions: SuppressionRow[], total, page, pageSize }` (newest first). */
export async function GET(request: Request) {
  const guard = await crmGuard("campaigns", "view");
  if (guard instanceof NextResponse) return guard;
  const query = parseQuery(request, ListQuery);
  if (query instanceof NextResponse) return query;
  const { q, page, pageSize } = query.data;
  let req = guard.supabase.from("crm_email_suppressions").select(COLUMNS, { count: "exact" });
  if (q) req = req.ilike("email_norm", likePattern(q));
  const from = (page - 1) * pageSize;
  const { data, error, count } = await req.order("created_at", { ascending: false }).order("email_norm").range(from, from + pageSize - 1);
  if (error) return campaignDbError(error, "Suppression list");
  return NextResponse.json({ suppressions: data ?? [], total: count ?? 0, page, pageSize });
}

/** POST `{ email }` -> 201 `{ suppression }` (reason `manual`); 409 `duplicate` when already listed. */
export async function POST(request: Request) {
  const guard = await crmGuard("campaigns", "edit");
  if (guard instanceof NextResponse) return guard;
  const parsed = await parseBody(request, SuppressionCreateSchema);
  if (parsed instanceof NextResponse) return parsed;
  const { data, error } = await guard.supabase
    .from("crm_email_suppressions")
    .insert({ email_norm: parsed.data.email, reason: "manual" })
    .select(COLUMNS)
    .single();
  if (error) return campaignDbError(error, "Suppression create");
  return NextResponse.json({ suppression: data }, { status: 201 });
}
