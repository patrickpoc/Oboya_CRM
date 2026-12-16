import { NextResponse } from "next/server";
import {
  RECIPIENT_COLUMNS,
  campaignDbError,
  invalidId,
  loadCampaign,
  notFound,
  parseQuery,
} from "@/lib/crm/campaigns/api.server";
import { CAMPAIGN_AUDIENCE_MAX, RecipientsQuerySchema, type CampaignRecipientRow } from "@/lib/crm/campaigns/contract";
import { canAccessUser } from "@/lib/crm/permissions/access-resolve";
import { crmGuard } from "@/lib/crm/server/require-crm-auth";
import { jsonError, type IdParams } from "@/lib/crm/setup/api.server";

export const dynamic = "force-dynamic";

const CSV_COLUMNS = ["email_norm", "locale", "status", "attempts", "last_error", "sent_at"] as const;
const CSV_PAGE = 1000;

/** Quotes a cell and defuses spreadsheet formulas. */
function cell(v: unknown): string {
  let s = v === null || v === undefined ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

/**
 * GET `?status&page&pageSize` -> `{ recipients: CampaignRecipientRow[], total, page, pageSize }`.
 * `?format=csv` streams the whole log as text/csv and needs campaigns.export.
 */
export async function GET(request: Request, { params }: IdParams) {
  const guard = await crmGuard("campaigns", "view");
  if (guard instanceof NextResponse) return guard;
  const { id } = await params;
  const bad = invalidId(id);
  if (bad) return bad;
  const q = parseQuery(request, RecipientsQuerySchema);
  if (q instanceof NextResponse) return q;
  const { status, page, pageSize, format } = q.data;
  if (format === "csv" && !canAccessUser(guard.user, "campaigns", "export", guard.matrix)) {
    return jsonError(403, "forbidden", "Forbidden");
  }

  try {
    const campaign = await loadCampaign(guard.supabase, id);
    if (!campaign) return notFound();
    const base = () => {
      let req = guard.supabase.from("crm_campaign_recipients").select(RECIPIENT_COLUMNS, { count: "exact" }).eq("campaign_id", id);
      if (status) req = req.eq("status", status);
      return req.order("created_at").order("id");
    };

    if (format === "csv") {
      const lines = [CSV_COLUMNS.join(",")];
      for (let from = 0; from < CAMPAIGN_AUDIENCE_MAX; from += CSV_PAGE) {
        const { data, error } = await base().range(from, from + CSV_PAGE - 1);
        if (error) throw error;
        const rows = (data ?? []) as unknown as CampaignRecipientRow[];
        for (const r of rows) lines.push(CSV_COLUMNS.map((c) => cell(r[c])).join(","));
        if (rows.length < CSV_PAGE) break;
      }
      return new Response(lines.join("\r\n"), {
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="campaign-${id}-recipients.csv"`,
          "Cache-Control": "no-store",
        },
      });
    }

    const from = (page - 1) * pageSize;
    const { data, error, count } = await base().range(from, from + pageSize - 1);
    if (error) throw error;
    return NextResponse.json({ recipients: data ?? [], total: count ?? 0, page, pageSize });
  } catch (error) {
    return campaignDbError(error as { code?: string; message?: string }, "Campaign recipients");
  }
}
