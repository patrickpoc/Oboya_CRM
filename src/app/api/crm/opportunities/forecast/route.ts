import { NextResponse } from "next/server";
import { invalid } from "@/lib/crm/objects/route-helpers";
import { ForecastQuerySchema } from "@/lib/crm/opportunities/forecast-contract";
import { loadForecastDrilldown, loadForecastSeries, windowFor } from "@/lib/crm/opportunities/forecast-query";
import { crmGuard } from "@/lib/crm/server/require-crm-auth";

const NO_STORE = { "cache-control": "no-store" };

/**
 * GET /api/crm/opportunities/forecast?tz=&owner=&team=&entity=&pipeline=&category=&group=&month=
 * Open opportunities by close month for 12 months (current month in `tz`), or
 * with `month=YYYY-MM` the opportunities behind that month. RLS scopes every
 * number; filters only narrow it.
 */
export async function GET(request: Request) {
  const guard = await crmGuard("opportunities", "view");
  if (guard instanceof NextResponse) return guard;
  const params = new URL(request.url).searchParams;
  const parsed = ForecastQuerySchema.safeParse({
    tz: params.get("tz") || undefined,
    owner: params.getAll("owner").flatMap((v) => v.split(",")).filter(Boolean),
    team: params.get("team") || undefined,
    entity: params.get("entity") || undefined,
    pipeline: params.get("pipeline") || undefined,
    category: params.get("category") || undefined,
    group: params.get("group") || undefined,
    month: params.get("month") || undefined,
  });
  if (!parsed.success) return invalid();
  const query = parsed.data;
  const now = new Date();
  try {
    if (query.month) {
      if (!windowFor(query, now).months.includes(query.month)) return invalid({ month: "out_of_window" });
      const data = await loadForecastDrilldown(guard.supabase, { ...query, month: query.month }, now);
      return NextResponse.json(data, { headers: NO_STORE });
    }
    return NextResponse.json(await loadForecastSeries(guard.supabase, query, now), { headers: NO_STORE });
  } catch (error) {
    console.error("[crm forecast]", (error as { pg?: { code?: string } })?.pg?.code ?? "unknown");
    return NextResponse.json({ error: "Request failed", code: "unavailable" }, { status: 500, headers: NO_STORE });
  }
}
