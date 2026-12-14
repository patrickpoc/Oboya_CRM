import { describe, expect, it } from "vitest";
import { dayKey } from "@/lib/crm/activities/due";
import { safeTimeZone } from "@/lib/crm/dashboard/time";
import type { FxTable } from "@/lib/crm/dashboard/aggregate";
import { buildForecast, forecastWindow, monthRange, weightedAmount } from "../forecast";
import { NO_CATEGORY } from "../forecast-contract";

const fx: FxTable = { base: "USD", rates: { USD: 1, BRL: 0.2 } };
const window = forecastWindow("2026-12-14");
const opts = { window, group: "none" as const };
const row = (patch: Record<string, unknown>) => ({
  stage_id: "s1",
  amount: 100,
  currency: "USD",
  probability: null,
  close_date: "2026-12-20",
  product_category: null,
  ...patch,
});

describe("forecastWindow", () => {
  it("covers 12 months from the current one", () => {
    expect(window.months[0]).toBe("2026-12");
    expect(window.months[11]).toBe("2027-11");
    expect(window.months).toHaveLength(12);
    expect(window.from).toBe("2026-12-01");
    expect(window.to).toBe("2027-11-30");
  });
  it("starts in the viewer's month across timezones", () => {
    const at = new Date("2026-11-30T17:00:00Z");
    expect(forecastWindow(dayKey(at, safeTimeZone("Asia/Shanghai"))).months[0]).toBe("2026-12");
    expect(forecastWindow(dayKey(at, "UTC")).months[0]).toBe("2026-11");
  });
  it("monthRange handles leap February", () => {
    expect(monthRange("2028-02")).toEqual({ from: "2028-02-01", to: "2028-02-29" });
  });
});

describe("weightedAmount", () => {
  it("uses the opportunity probability, else the stage's", () => {
    expect(weightedAmount(100, 40, 25)).toBe(40);
    expect(weightedAmount(100, null, 25)).toBe(25);
    expect(weightedAmount(null, 40, 25)).toBeNull();
  });
});

describe("buildForecast", () => {
  it("weights by stage probability and converts to base", () => {
    const s = buildForecast(
      [row({ probability: 40 }), row({ amount: 500, currency: "BRL" }), row({ amount: 50, currency: "CNY" })],
      { s1: 25 },
      fx,
      opts
    );
    expect(s.months[0]).toMatchObject({ key: "2026-12", count: 3, total: 200, weighted: 65 });
    expect(s.missing).toEqual(["CNY"]);
    expect(s.base).toBe("USD");
  });
  it("returns null amounts but correct counts without an FX table", () => {
    const s = buildForecast([row({})], { s1: 25 }, null, opts);
    expect(s.months[0]).toMatchObject({ count: 1, total: null, weighted: null });
    expect(s.base).toBeNull();
  });
  it("stacks by category with uncategorised last and sums matching the month", () => {
    const s = buildForecast(
      [row({ product_category: "pots" }), row({}), row({ product_category: "buckets", amount: 50 })],
      { s1: 50 },
      fx,
      { window, group: "category", categoryLabels: { pots: "Pots", buckets: "Buckets" } }
    );
    const m = s.months[0];
    expect(s.categories.map((c) => c.value)).toEqual(["pots", "buckets", NO_CATEGORY]);
    expect(s.categories[0].label).toBe("Pots");
    const sum = Object.values(m.byCategory!).reduce((a, c) => a + (c.total ?? 0), 0);
    expect(sum).toBe(m.total);
    expect(m.byCategory![NO_CATEGORY].count).toBe(1);
    expect(s.months[1].byCategory).toEqual({});
  });
  it("omits category data when not grouping", () => {
    const s = buildForecast([row({})], {}, fx, opts);
    expect(s.months[0].byCategory).toBeUndefined();
    expect(s.categories).toEqual([]);
  });
  it("counts overdue and undated, ignores dates past the window", () => {
    const s = buildForecast(
      [row({ close_date: "2026-11-30" }), row({ close_date: null }), row({ close_date: "2027-12-01" })],
      {},
      fx,
      opts
    );
    expect(s.overdue).toMatchObject({ count: 1, total: 100 });
    expect(s.undated.count).toBe(1);
    expect(s.months.reduce((n, m) => n + m.count, 0)).toBe(0);
  });
});
