import "server-only";

import { dayKey } from "@/lib/crm/activities/due";
import { parseFxTable, round2, type FxTable } from "@/lib/crm/dashboard/aggregate";
import { safeTimeZone } from "@/lib/crm/dashboard/time";
import { opportunityConfig } from "@/lib/crm/objects/opportunity";
import type { RecordRow } from "@/lib/crm/objects/types";
import { attachDisplay } from "@/lib/crm/repositories/object-repository";
import { getPicklists, getUsers } from "@/lib/crm/repositories/lookups";
import type { CrmSupabaseClient } from "@/lib/supabase/server";
import { buildForecast, forecastWindow, monthRange, weightedAmount, type ForecastRow } from "./forecast";
import {
  DRILLDOWN_LIMIT,
  type ForecastDrilldown,
  type ForecastFilterOptions,
  type ForecastQuery,
  type ForecastSeries,
} from "./forecast-contract";

/**
 * Forecast queries. Always the user-scoped client: RLS decides which
 * opportunities count; every filter only narrows that set.
 */

const CHUNK = 1000;
/** Scan cap (denial-of-service guard); `truncated` is reported past it. */
export const SCAN_CAP = 20_000;

function check<T>(result: { data: T; error: { message: string } | null }, context: string): T {
  if (result.error) throw new Error(`forecast ${context}: ${result.error.message}`);
  return result.data;
}

type Stage = { id: string; label: string; probability: number };

async function readFx(client: CrmSupabaseClient): Promise<FxTable | null> {
  const row = check(
    await client.from("crm_settings").select("value").eq("key", "fx_rates").maybeSingle(),
    "settings"
  ) as { value?: unknown } | null;
  return parseFxTable(row?.value);
}

async function openStages(client: CrmSupabaseClient, pipeline?: string): Promise<Stage[]> {
  let q = client.from("crm_pipeline_stages").select("id, label, probability").eq("kind", "open");
  if (pipeline) q = q.eq("pipeline_id", pipeline);
  return check(await q, "stages") as Stage[];
}

/** Owner ids to filter by (owner list intersected with the team); null = no owner filter. */
async function ownerIds(client: CrmSupabaseClient, query: ForecastQuery): Promise<string[] | null> {
  let ids: string[] | null = query.owner.length ? query.owner : null;
  if (query.team) {
    const members = (
      check(await client.from("crm_users").select("id").eq("team_id", query.team), "team") as Array<{ id: string }>
    ).map((m) => m.id);
    ids = ids ? ids.filter((id) => members.includes(id)) : members;
  }
  return ids;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
function narrow(q: any, query: ForecastQuery, owners: string[] | null, stageIds: string[]): any {
  let b = q;
  b = b.in("stage_id", stageIds).is("deleted_at", null);
  if (owners) b = b.in("owner_id", owners);
  if (query.entity) b = b.eq("entity_id", query.entity);
  if (query.category === "none") b = b.is("product_category", null);
  else if (query.category) b = b.eq("product_category", query.category);
  return b;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

function todayKey(query: ForecastQuery, now: Date) {
  return dayKey(now, safeTimeZone(query.tz));
}

/** The 12-month window for a viewer's "today" (used by the route to validate `month`). */
export function windowFor(query: ForecastQuery, now: Date) {
  return forecastWindow(todayKey(query, now));
}

export async function loadForecastSeries(
  client: CrmSupabaseClient,
  query: ForecastQuery,
  now: Date
): Promise<ForecastSeries> {
  const window = windowFor(query, now);
  const [fx, stages, owners, picklists] = await Promise.all([
    readFx(client),
    openStages(client, query.pipeline),
    ownerIds(client, query),
    getPicklists(client),
  ]);
  const categoryLabels = Object.fromEntries((picklists.product_category ?? []).map((o) => [o.value, o.label]));
  const opts = { window, group: query.group, categoryLabels };
  const stageProb = Object.fromEntries(stages.map((s) => [s.id, s.probability]));
  if (stages.length === 0 || (owners && owners.length === 0)) return buildForecast([], stageProb, fx, opts);

  const rows: ForecastRow[] = [];
  let truncated = false;
  for (let from = 0; ; from += CHUNK) {
    const q = narrow(
      client.from("crm_opportunities").select("stage_id, amount, currency, probability, close_date, product_category"),
      query,
      owners,
      stages.map((s) => s.id)
    )
      // Dated after the window are ignored; undated rows are counted.
      .or(`close_date.is.null,close_date.lte.${window.to}`)
      .order("id")
      .range(from, from + CHUNK - 1);
    const chunk = check(await q, "opportunities") as ForecastRow[];
    rows.push(...chunk);
    if (rows.length >= SCAN_CAP) {
      truncated = chunk.length === CHUNK;
      break;
    }
    if (chunk.length < CHUNK) break;
  }
  return buildForecast(rows, stageProb, fx, { ...opts, truncated });
}

export async function loadForecastDrilldown(
  client: CrmSupabaseClient,
  query: ForecastQuery & { month: string },
  now: Date
): Promise<ForecastDrilldown> {
  const range = monthRange(query.month);
  const [fx, stages, owners] = await Promise.all([readFx(client), openStages(client, query.pipeline), ownerIds(client, query)]);
  const empty = { month: query.month, total: 0, truncated: false, rows: [] };
  if (stages.length === 0 || (owners && owners.length === 0)) return empty;
  void now;

  const res = await narrow(
    client
      .from("crm_opportunities")
      .select(
        "id, name, account_id, owner_id, stage_id, probability, amount, currency, close_date, product_category",
        { count: "exact" }
      ),
    query,
    owners,
    stages.map((s) => s.id)
  )
    .gte("close_date", range.from)
    .lte("close_date", range.to)
    .order("amount", { ascending: false, nullsFirst: false })
    .order("id")
    .limit(DRILLDOWN_LIMIT);
  const data = check(res as { data: unknown; error: { message: string } | null }, "drilldown") as RecordRow[];
  const total = res.count ?? data.length;

  await attachDisplay(client, opportunityConfig, data);
  const stageById = new Map(stages.map((s) => [s.id, s]));
  const rows = data.map((r) => {
    const display = (r._display ?? {}) as Record<string, string>;
    const stage = stageById.get(String(r.stage_id));
    const amount = r.amount === null || r.amount === undefined ? null : Number(r.amount);
    const currency = String(r.currency ?? "USD");
    const rate = fx?.rates[currency];
    const probability = r.probability === null || r.probability === undefined ? (stage?.probability ?? 0) : Number(r.probability);
    const weighted = weightedAmount(amount, probability, stage?.probability);
    return {
      id: r.id,
      name: String(r.name ?? ""),
      accountLabel: display.account_id ?? null,
      ownerLabel: display.owner_id ?? null,
      stageLabel: stage?.label ?? "",
      probability,
      amount,
      currency,
      converted: amount !== null && rate !== undefined ? round2(amount * rate) : null,
      weighted: weighted !== null && rate !== undefined ? round2(weighted * rate) : null,
      closeDate: String(r.close_date).slice(0, 10),
      productCategory: typeof r.product_category === "string" ? r.product_category : null,
    };
  });
  return { month: query.month, total, truncated: total > rows.length, rows };
}

export async function loadForecastFilterOptions(client: CrmSupabaseClient): Promise<ForecastFilterOptions> {
  const [users, picklists, teams, entities, pipelines] = await Promise.all([
    getUsers(client),
    getPicklists(client),
    client.from("crm_teams").select("id, name").eq("active", true).order("name"),
    client.from("crm_entities").select("id, name, country_code").eq("active", true).order("sort_order").order("name"),
    client.from("crm_pipelines").select("id, name").eq("active", true).order("is_default", { ascending: false }).order("name"),
  ]);
  return {
    users: users.filter((u) => u.active).map((u) => ({ value: u.value, label: u.label })),
    teams: (check(teams, "teams") as Array<{ id: string; name: string }>).map((t) => ({ value: t.id, label: t.name })),
    entities: (check(entities, "entities") as Array<{ id: string; name: string; country_code: string | null }>).map(
      (e) => ({
        value: e.id,
        label: e.country_code ? `${e.name} (${e.country_code})` : e.name,
        country: e.country_code,
      })
    ),
    pipelines: (check(pipelines, "pipelines") as Array<{ id: string; name: string }>).map((p) => ({
      value: p.id,
      label: p.name,
    })),
    categories: picklists.product_category ?? [],
  };
}
