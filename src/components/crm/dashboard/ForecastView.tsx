"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useFormatter, useTranslations } from "next-intl";
import { FilterBar, FilterSelect, FilterTabs } from "@/components/crm/common/FilterBar";
import { ErrorState } from "@/components/crm/common/states";
import { ForecastChart, type ForecastGroup, type ForecastMetric } from "@/components/crm/dashboard/ForecastChart";
import { ForecastDrilldown } from "@/components/crm/dashboard/ForecastDrilldown";
import { CrmPageHeader } from "@/components/crm/layout/CrmPageHeader";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import {
  NO_CATEGORY,
  type ForecastDrilldown as Drilldown,
  type ForecastFilterOptions,
  type ForecastSeries,
} from "@/lib/crm/opportunities/forecast-contract";

const FILTER_KEYS = ["owner", "team", "entity", "pipeline", "category"] as const;

type FetchState<T> = { data: T | null; error: boolean; loading: boolean };

/**
 * GETs the forecast API for a query string (null = idle). Loading is derived
 * from the key of the last settled response, so no state is set in the effect
 * body; the previous data stays visible while the next request runs.
 */
function useForecastFetch<T>(query: string | null): FetchState<T> {
  const [done, setDone] = useState<{ query: string; data: T | null; error: boolean } | null>(null);
  useEffect(() => {
    if (query === null) return;
    const controller = new AbortController();
    fetch(`/api/crm/opportunities/forecast?${query.split("#")[0]}`, { signal: controller.signal })
      .then((res) => (res.ok ? (res.json() as Promise<T>) : Promise.reject(new Error(String(res.status)))))
      .then((data) => setDone({ query, data, error: false }))
      .catch((e) => {
        if (controller.signal.aborted) return;
        console.error("forecast load failed:", e);
        setDone((prev) => ({ query, data: prev?.data ?? null, error: true }));
      });
    return () => controller.abort();
  }, [query]);
  if (query === null) return { data: null, error: false, loading: false };
  const settled = done?.query === query;
  return { data: done?.data ?? null, error: settled && done.error, loading: !settled };
}

function Chip({ label, value, title }: { label: string; value: string; title?: string }) {
  return (
    <div title={title} className="rounded-lg border border-border/60 bg-white px-3 py-2">
      <p className="text-[11px] text-muted-foreground">{label}</p>
      <p className="text-base font-semibold tabular-nums text-oboya-blue-dark">{value}</p>
    </div>
  );
}

/** Forecast page body: filters live in the URL, data comes from the user-scoped API. */
export function ForecastView({ options, meId }: { options: ForecastFilterOptions; meId: string }) {
  const t = useTranslations("forecasting");
  const format = useFormatter();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();

  const get = (key: string) => params.get(key) ?? "";
  const filters = Object.fromEntries(FILTER_KEYS.map((k) => [k, get(k)])) as Record<(typeof FILTER_KEYS)[number], string>;
  const group: ForecastGroup = get("group") === "category" ? "category" : "none";
  const metric: ForecastMetric = get("metric") === "weighted" ? "weighted" : "total";
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(get("month")) ? get("month") : "";
  const drillCategory = get("dcat");

  const setParams = useCallback(
    (patch: Record<string, string | null>) => {
      const next = new URLSearchParams(params.toString());
      for (const [k, v] of Object.entries(patch)) {
        if (v) next.set(k, v);
        else next.delete(k);
      }
      const qs = next.toString();
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    },
    [params, pathname, router]
  );

  // The series depends on filters and grouping only; the drill-down also on month and segment.
  const baseQuery = useMemo(() => {
    const q = new URLSearchParams();
    q.set("tz", Intl.DateTimeFormat().resolvedOptions().timeZone);
    for (const k of FILTER_KEYS) if (filters[k]) q.set(k, filters[k]);
    return q;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filters.owner, filters.team, filters.entity, filters.pipeline, filters.category]);

  const [reloadKey, setReloadKey] = useState(0);
  const seriesQuery = useMemo(() => {
    const q = new URLSearchParams(baseQuery);
    if (group === "category") q.set("group", "category");
    return `${q}#${reloadKey}`;
  }, [baseQuery, group, reloadKey]);
  const seriesState = useForecastFetch<ForecastSeries>(seriesQuery);
  const series = seriesState.data;
  const seriesError = seriesState.error;
  const seriesLoading = seriesState.loading;

  const [drillKey, setDrillKey] = useState(0);
  const drillQuery = useMemo(() => {
    if (!month) return null;
    const q = new URLSearchParams(baseQuery);
    q.set("month", month);
    if (drillCategory) q.set("category", drillCategory);
    return `${q}#${drillKey}`;
  }, [baseQuery, month, drillCategory, drillKey]);
  const drillState = useForecastFetch<Drilldown>(drillQuery);
  const drill = drillState.data;
  const drillLoading = drillState.loading;
  const drillError = drillState.error ? t("errors.load") : null;

  const categoryLabel = useCallback(
    (value: string) =>
      value === NO_CATEGORY || value === "none"
        ? t("filters.uncategorized")
        : (options.categories.find((c) => c.value === value)?.label ?? value),
    [options.categories, t]
  );

  const hasFilter = FILTER_KEYS.some((k) => filters[k]);
  const money = (n: number | null, base: string | null) =>
    n === null || !base ? "—" : format.number(n, { style: "currency", currency: base, maximumFractionDigits: 0 });

  const summary = useMemo(() => {
    if (!series) return null;
    const sum = (f: "total" | "weighted") =>
      series.base ? series.months.reduce((n, m) => n + (m[f] ?? 0), 0) : null;
    return { total: sum("total"), weighted: sum("weighted"), count: series.months.reduce((n, m) => n + m.count, 0) };
  }, [series]);

  // "Open in list" only when every active filter has a list equivalent.
  const effectiveCategory = drillCategory || filters.category;
  const listHref = useMemo(() => {
    if (!month || filters.team || filters.pipeline || effectiveCategory === "none" || effectiveCategory === NO_CATEGORY)
      return null;
    const [y, m] = [Number(month.slice(0, 4)), Number(month.slice(5, 7))];
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const q = new URLSearchParams({
      view: "all",
      close_date: `${month}-01..${month}-${String(last).padStart(2, "0")}`,
      stage_kind: "open",
    });
    if (filters.owner) q.set("owner_id", filters.owner);
    if (filters.entity) q.set("entity_id", filters.entity);
    if (effectiveCategory) q.set("product_category", effectiveCategory);
    return `/opportunities?${q}`;
  }, [month, filters.team, filters.pipeline, filters.owner, filters.entity, effectiveCategory]);

  const selectedMonth = month && series?.months.some((m) => m.key === month) ? month : null;

  return (
    <>
      <CrmPageHeader title={t("title")} description={t("description")} />
      <div className="space-y-4">
        <FilterBar
          showReset={hasFilter}
          onReset={() => setParams({ owner: null, team: null, entity: null, pipeline: null, category: null, dcat: null })}
          actions={
            <>
              <span className="text-xs text-muted-foreground">{t("view.groupBy")}</span>
              <FilterTabs
                value={group}
                onChange={(v) => setParams({ group: v === "category" ? "category" : null, dcat: null })}
                options={[
                  { value: "none", label: t("view.groupNone") },
                  { value: "category", label: t("view.groupCategory") },
                ]}
              />
            </>
          }
        >
          <FilterSelect
            label={t("filters.owner")}
            value={filters.owner}
            onChange={(v) => setParams({ owner: v || null, dcat: null })}
            options={options.users}
            allLabel={t("filters.allOwners")}
          />
          <button
            type="button"
            aria-pressed={filters.owner === meId}
            onClick={() => setParams({ owner: filters.owner === meId ? null : meId })}
            className={
              filters.owner === meId
                ? "h-8 rounded-md border border-oboya-blue bg-oboya-blue px-2.5 text-xs font-medium text-white"
                : "h-8 rounded-md border border-border/70 bg-white px-2.5 text-xs font-medium text-oboya-blue-dark hover:border-oboya-blue/50"
            }
          >
            {t("filters.mine")}
          </button>
          <FilterSelect
            label={t("filters.team")}
            value={filters.team}
            onChange={(v) => setParams({ team: v || null })}
            options={options.teams}
            allLabel={t("filters.allTeams")}
          />
          <FilterSelect
            label={t("filters.entity")}
            value={filters.entity}
            onChange={(v) => setParams({ entity: v || null })}
            options={options.entities}
            allLabel={t("filters.allEntities")}
          />
          <FilterSelect
            label={t("filters.pipeline")}
            value={filters.pipeline}
            onChange={(v) => setParams({ pipeline: v || null })}
            options={options.pipelines}
            allLabel={t("filters.allPipelines")}
          />
          <FilterSelect
            label={t("filters.category")}
            value={filters.category}
            onChange={(v) => setParams({ category: v || null, dcat: null })}
            options={[...options.categories, { value: "none", label: t("filters.uncategorized") }]}
            allLabel={t("filters.allCategories")}
          />
        </FilterBar>

        {seriesError ? (
          <ErrorState message={t("errors.load")} onRetry={() => setReloadKey((k) => k + 1)} />
        ) : !series ? (
          <Card>
            <CardContent className="pt-6">
              <Skeleton className="h-80 w-full" />
            </CardContent>
          </Card>
        ) : (
          <div className={seriesLoading ? "opacity-60 transition-opacity" : "transition-opacity"} aria-busy={seriesLoading}>
            <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
              <Chip label={t("summary.total")} value={money(summary?.total ?? null, series.base)} />
              <Chip label={t("summary.weighted")} value={money(summary?.weighted ?? null, series.base)} />
              <Chip label={t("summary.count")} value={format.number(summary?.count ?? 0)} />
              <Chip
                label={t("summary.overdue")}
                value={format.number(series.overdue.count)}
                title={t("summary.overdueHint", {
                  count: series.overdue.count,
                  amount: series.base ? money(series.overdue.total, series.base) : "—",
                })}
              />
              <Chip
                label={t("summary.undated")}
                value={format.number(series.undated.count)}
                title={t("summary.undatedHint", { count: series.undated.count })}
              />
            </div>
            <p className="mb-3 text-xs text-muted-foreground">{t("summary.scopeNote")}</p>
            {!series.base ? <p className="mb-3 text-xs text-muted-foreground">{t("summary.noFx")}</p> : null}
            {series.missing.length > 0 ? (
              <p className="mb-3 text-xs text-oboya-orange">
                {t("summary.missingRates", { currencies: series.missing.join(", ") })}
              </p>
            ) : null}
            {series.truncated ? <p className="mb-3 text-xs text-oboya-orange">{t("summary.truncated")}</p> : null}
            <ForecastChart
              series={series}
              group={group}
              metric={metric}
              selectedMonth={selectedMonth}
              onSelect={(m, c) => setParams({ month: m, dcat: c ?? null })}
              actions={
                group === "category" && series.base ? (
                  <FilterTabs
                    value={metric}
                    onChange={(v) => setParams({ metric: v === "weighted" ? "weighted" : null })}
                    options={[
                      { value: "total", label: t("view.total") },
                      { value: "weighted", label: t("view.weighted") },
                    ]}
                    className="shrink-0"
                  />
                ) : null
              }
            />
          </div>
        )}

        {month ? (
          <ForecastDrilldown
            data={drill?.month === month ? drill : null}
            month={month}
            loading={drillLoading}
            error={drillError}
            onRetry={() => setDrillKey((k) => k + 1)}
            onClose={() => setParams({ month: null, dcat: null })}
            listHref={listHref}
            categoryLabel={categoryLabel}
            subtitle={drillCategory ? `${t("filters.category")}: ${categoryLabel(drillCategory)}` : undefined}
          />
        ) : null}
      </div>
    </>
  );
}
