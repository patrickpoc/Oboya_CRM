// Forecast: the user-scoped queries return only what RLS lets each viewer see,
// and filters never widen it. Fixture opportunities (per-run, open stage) get a
// close date and amount through the service role.
import { beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { testEnv } from "../support/env";
import { loadForecastDrilldown, loadForecastSeries, windowFor } from "@/lib/crm/opportunities/forecast-query";
import { ForecastQuerySchema } from "@/lib/crm/opportunities/forecast-contract";
import type { CrmSupabaseClient } from "@/lib/supabase/server";
import { anon, as, ctx, visibleIds, type Actor } from "./context";

const now = new Date();
const query = (patch: Record<string, unknown> = {}) => ForecastQuerySchema.parse({ tz: "UTC", ...patch });
const month = windowFor(query(), now).months[1];
const closeDate = `${month}-15`;
let service: SupabaseClient;

const db = (actor: Actor) => as(actor) as unknown as CrmSupabaseClient;
async function drill(actor: Actor, patch: Record<string, unknown> = {}) {
  return loadForecastDrilldown(db(actor), { ...query(patch), month }, now);
}

beforeAll(async () => {
  const env = testEnv();
  service = createClient(env.url, env.serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const { fixtures } = ctx();
  const ids = [fixtures.lucas.opportunity, fixtures.pieter.opportunity];
  const { error } = await service
    .from("crm_opportunities")
    .update({ close_date: closeDate, amount: 1000, currency: "USD" })
    .in("id", ids);
  if (error) throw new Error(error.message);
});

describe("forecast visibility", () => {
  it("each viewer only counts opportunities they can select", async () => {
    const { fixtures } = ctx();
    const lucas = await drill("lucas");
    const ids = lucas.rows.map((r) => r.id);
    expect(ids).toContain(fixtures.lucas.opportunity);
    expect(ids).not.toContain(fixtures.pieter.opportunity);
    expect(await visibleIds(as("lucas"), "crm_opportunities", [fixtures.pieter.opportunity])).toEqual([]);
  });

  it("manager sees the team, admin sees everything, totals differ", async () => {
    const { fixtures } = ctx();
    const [lucas, ricardo, admin] = await Promise.all([drill("lucas"), drill("ricardo"), drill("admin")]);
    expect(ricardo.rows.map((r) => r.id)).toContain(fixtures.lucas.opportunity);
    expect(ricardo.rows.map((r) => r.id)).not.toContain(fixtures.pieter.opportunity);
    expect(admin.rows.map((r) => r.id)).toEqual(
      expect.arrayContaining([fixtures.lucas.opportunity, fixtures.pieter.opportunity])
    );
    expect(admin.total).toBeGreaterThan(lucas.total);
    const [sl, sa] = await Promise.all([
      loadForecastSeries(db("lucas"), query(), now),
      loadForecastSeries(db("admin"), query(), now),
    ]);
    expect(sa.months[1].count).toBeGreaterThan(sl.months[1].count);
  });

  it("a team filter never widens what the viewer can see", async () => {
    const { users, fixtures } = ctx();
    const { data } = await service.from("crm_users").select("team_id").eq("id", users.pieter).single();
    const pieterTeam = data?.team_id as string;
    const out = await drill("lucas", { team: pieterTeam });
    expect(out.rows.map((r) => r.id)).not.toContain(fixtures.pieter.opportunity);
    expect(out.total).toBe(0);
  });

  it("drill-down rows are all selectable by the viewer", async () => {
    const out = await drill("lucas");
    const ids = out.rows.map((r) => r.id);
    expect(await visibleIds(as("lucas"), "crm_opportunities", ids)).toEqual([...ids].sort());
  });

  it("anon cannot read opportunities", async () => {
    const { data } = await anon().from("crm_opportunities").select("id").limit(1);
    expect(data ?? []).toEqual([]);
  });
});
