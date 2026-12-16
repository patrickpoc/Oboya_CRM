import { z } from "zod";

/**
 * Contract of GET /api/crm/opportunities/forecast, shared by the route, the
 * query layer and the Forecast page. Client-safe: no server or React imports.
 */

/** Series key for opportunities without a product category. */
export const NO_CATEGORY = "__none__";

export const FORECAST_MONTHS = 12;
export const DRILLDOWN_LIMIT = 200;

export const ForecastQuerySchema = z.object({
  tz: z.string().max(64).optional(),
  owner: z.array(z.guid()).max(50).default([]),
  team: z.guid().optional(),
  entity: z.guid().optional(),
  pipeline: z.guid().optional(),
  category: z.union([z.literal("none"), z.string().regex(/^[a-z0-9][a-z0-9_-]{0,39}$/)]).optional(),
  group: z.enum(["none", "category"]).default("none"),
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional(),
});
export type ForecastQuery = z.infer<typeof ForecastQuerySchema>;

export type ForecastAmounts = { count: number; total: number | null; weighted: number | null };

export type ForecastMonth = ForecastAmounts & {
  key: string;
  byCategory?: Record<string, ForecastAmounts>;
};

export type ForecastSeries = {
  window: { from: string; to: string };
  base: string | null;
  missing: string[];
  truncated: boolean;
  months: ForecastMonth[];
  categories: { value: string; label: string }[];
  overdue: ForecastAmounts;
  undated: { count: number };
};

export type ForecastDrilldownRow = {
  id: string;
  name: string;
  accountLabel: string | null;
  ownerLabel: string | null;
  stageLabel: string;
  probability: number;
  amount: number | null;
  currency: string;
  converted: number | null;
  weighted: number | null;
  closeDate: string;
  productCategory: string | null;
};

export type ForecastDrilldown = {
  month: string;
  total: number;
  truncated: boolean;
  rows: ForecastDrilldownRow[];
};

type Option = { value: string; label: string };
export type ForecastFilterOptions = {
  users: Option[];
  teams: Option[];
  entities: { value: string; label: string; country: string | null }[];
  pipelines: Option[];
  categories: Option[];
};
