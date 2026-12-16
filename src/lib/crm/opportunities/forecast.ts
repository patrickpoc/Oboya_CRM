import { addDays } from "@/lib/crm/activities/due";
import { convertTotals, round2, sumByCurrency, type FxTable } from "@/lib/crm/dashboard/aggregate";
import {
  FORECAST_MONTHS,
  NO_CATEGORY,
  type ForecastAmounts,
  type ForecastMonth,
  type ForecastSeries,
} from "./forecast-contract";

/** Pure forecast aggregation (no server or React imports). */

export type ForecastRow = {
  stage_id?: unknown;
  amount?: unknown;
  currency?: unknown;
  probability?: unknown;
  close_date?: unknown;
  product_category?: unknown;
};

/** The 12 month keys from the month of `todayKey` plus the first/last day of the window. */
export function forecastWindow(todayKey: string): { months: string[]; from: string; to: string } {
  const [y, m] = todayKey.split("-").map(Number);
  const months: string[] = [];
  for (let i = 0; i < FORECAST_MONTHS; i++) {
    const d = new Date(Date.UTC(y, m - 1 + i, 1));
    months.push(d.toISOString().slice(0, 7));
  }
  const from = `${months[0]}-01`;
  const last = months[months.length - 1];
  const nextFirst = new Date(Date.UTC(Number(last.slice(0, 4)), Number(last.slice(5, 7)), 1))
    .toISOString()
    .slice(0, 10);
  return { months, from, to: addDays(nextFirst, -1) };
}

/** First and last day of a YYYY-MM month key. */
export function monthRange(key: string): { from: string; to: string } {
  const [y, m] = key.split("-").map(Number);
  const next = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10);
  return { from: `${key}-01`, to: addDays(next, -1) };
}

function num(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

/** amount x (opportunity probability, else stage probability) / 100; null without an amount. */
export function weightedAmount(amount: unknown, oppProb: unknown, stageProb: unknown): number | null {
  const a = num(amount);
  if (a === null) return null;
  const p = num(oppProb) ?? num(stageProb) ?? 0;
  return round2((a * p) / 100);
}

type Bucket = { count: number; rows: Array<{ amount: unknown; currency: unknown }>; weighted: Array<{ amount: unknown; currency: unknown }> };
const emptyBucket = (): Bucket => ({ count: 0, rows: [], weighted: [] });

export function buildForecast(
  rows: ForecastRow[],
  stageProbById: Record<string, number>,
  fx: FxTable | null,
  opts: {
    window: { months: string[]; from: string; to: string };
    group: "none" | "category";
    categoryLabels?: Record<string, string>;
    truncated?: boolean;
  }
): ForecastSeries {
  const { window } = opts;
  const missing = new Set<string>();
  const month = new Map<string, Bucket>(window.months.map((k) => [k, emptyBucket()]));
  const byCat = new Map<string, Map<string, Bucket>>();
  const overdue = emptyBucket();
  let undated = 0;
  const seen = new Set<string>();

  const add = (b: Bucket, row: ForecastRow, w: number | null) => {
    b.count++;
    b.rows.push({ amount: row.amount, currency: row.currency });
    if (w !== null) b.weighted.push({ amount: w, currency: row.currency });
  };
  const finish = (b: Bucket): ForecastAmounts => {
    const total = convertTotals(sumByCurrency(b.rows), fx);
    const weighted = convertTotals(sumByCurrency(b.weighted), fx);
    for (const c of [...total.missing, ...weighted.missing]) missing.add(c);
    return { count: b.count, total: total.total, weighted: weighted.total };
  };

  for (const row of rows) {
    const date = typeof row.close_date === "string" ? row.close_date.slice(0, 10) : null;
    if (!date) {
      undated++;
      continue;
    }
    const w = weightedAmount(
      row.amount,
      row.probability,
      typeof row.stage_id === "string" ? stageProbById[row.stage_id] : undefined
    );
    if (date < window.from) {
      add(overdue, row, w);
      continue;
    }
    if (date > window.to) continue;
    const key = date.slice(0, 7);
    const bucket = month.get(key);
    if (!bucket) continue;
    add(bucket, row, w);
    if (opts.group === "category") {
      const cat = typeof row.product_category === "string" && row.product_category ? row.product_category : NO_CATEGORY;
      seen.add(cat);
      const cats = byCat.get(key) ?? new Map<string, Bucket>();
      const cb = cats.get(cat) ?? emptyBucket();
      add(cb, row, w);
      cats.set(cat, cb);
      byCat.set(key, cats);
    }
  }

  const months: ForecastMonth[] = window.months.map((key) => {
    const out: ForecastMonth = { key, ...finish(month.get(key)!) };
    if (opts.group === "category") {
      out.byCategory = {};
      for (const [cat, b] of byCat.get(key) ?? []) out.byCategory[cat] = finish(b);
    }
    return out;
  });

  const labels = opts.categoryLabels ?? {};
  const order = Object.keys(labels);
  const rank = (c: string) => (order.includes(c) ? order.indexOf(c) : order.length);
  const categories =
    opts.group === "category"
      ? [
          ...[...seen]
            .filter((c) => c !== NO_CATEGORY)
            .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
            .map((value) => ({ value, label: labels[value] ?? value })),
          ...(seen.has(NO_CATEGORY) ? [{ value: NO_CATEGORY, label: NO_CATEGORY }] : []),
        ]
      : [];

  return {
    window: { from: window.from, to: window.to },
    base: fx?.base ?? null,
    missing: [...missing].sort(),
    truncated: opts.truncated ?? false,
    months,
    categories,
    overdue: finish(overdue),
    undated: { count: undated },
  };
}
