"use client";

import { useFormatter, useTranslations } from "next-intl";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Legend } from "@/components/crm/common/Legend";
import { ChartCard } from "@/components/crm/dashboard/ChartCard";
import { REPORT_CHART_COLORS } from "@/components/crm/dashboard/ReportChart";
import { NO_CATEGORY, type ForecastAmounts, type ForecastSeries } from "@/lib/crm/opportunities/forecast-contract";
import { cn } from "@/lib/utils";

export type ForecastMetric = "total" | "weighted";
export type ForecastGroup = "none" | "category";

const MAX_SERIES = REPORT_CHART_COLORS.length;
const OTHER_KEY = "__other__";

type Segment = { key: string; label: string; color: string };

/** Month key as a Date at UTC midnight (labels are formatted in UTC, so no day shift). */
const monthDate = (key: string) => new Date(Date.UTC(Number(key.slice(0, 4)), Number(key.slice(5, 7)) - 1, 1));

/**
 * 12-month forecast bars. Ungrouped: Total (blue) and Weighted (green) side by
 * side. Grouped: one stacked bar per month, one segment per product category in
 * palette order, "Other" past 8 and "Uncategorised" last. Without an FX base the
 * chart falls back to counts. Month buttons give keyboard/touch access.
 */
export function ForecastChart({
  series,
  group,
  metric,
  selectedMonth,
  onSelect,
  actions,
}: {
  series: ForecastSeries;
  group: ForecastGroup;
  metric: ForecastMetric;
  selectedMonth: string | null;
  onSelect: (month: string, category?: string) => void;
  actions?: React.ReactNode;
}) {
  const t = useTranslations("forecasting.chart");
  const format = useFormatter();
  const base = series.base;
  const countMode = !base;
  const grouped = group === "category" && series.categories.length > 0;

  const monthLabel = (key: string, long = false) =>
    format.dateTime(monthDate(key), long ? { month: "long", year: "numeric", timeZone: "UTC" } : { month: "2-digit", year: "numeric", timeZone: "UTC" });
  const money = (n: number) => format.number(n, { style: "currency", currency: base ?? "USD", maximumFractionDigits: 0 });
  const compact = (n: number) =>
    countMode
      ? format.number(n, { maximumFractionDigits: 0 })
      : format.number(n, { style: "currency", currency: base!, notation: "compact", maximumFractionDigits: 1 });
  const fmt = (n: number) => (countMode ? format.number(n) : money(n));
  const pick = (a: ForecastAmounts | undefined) => (countMode ? (a?.count ?? 0) : (a?.[metric] ?? 0));

  // Segments: the first 7 categories keep a colour, the rest fold into "Other".
  let segments: Segment[] = [];
  let folded = new Set<string>();
  if (grouped) {
    const named = series.categories.filter((c) => c.value !== NO_CATEGORY);
    const none = series.categories.find((c) => c.value === NO_CATEGORY);
    const slots = MAX_SERIES - (none ? 1 : 0);
    const keep = named.length > slots ? named.slice(0, slots - 1) : named;
    folded = new Set(named.slice(keep.length).map((c) => c.value));
    segments = keep.map((c, i) => ({ key: c.value, label: c.label, color: REPORT_CHART_COLORS[i] }));
    if (folded.size > 0)
      segments.push({ key: OTHER_KEY, label: t("other"), color: REPORT_CHART_COLORS[segments.length] });
    if (none) segments.push({ key: NO_CATEGORY, label: t("uncategorized"), color: REPORT_CHART_COLORS[segments.length] });
  } else if (countMode) {
    segments = [{ key: "count", label: t("opportunities"), color: "var(--oboya-blue)" }];
  } else {
    segments = [
      { key: "total", label: t("total"), color: "var(--oboya-blue)" },
      { key: "weighted", label: t("weighted"), color: "var(--oboya-green)" },
    ];
  }

  const rows = series.months.map((m) => {
    const row: Record<string, string | number> = { key: m.key, label: monthLabel(m.key) };
    if (grouped) {
      for (const s of segments) {
        if (s.key === OTHER_KEY)
          row[s.key] = [...folded].reduce((n, v) => n + pick(m.byCategory?.[v]), 0);
        else row[s.key] = pick(m.byCategory?.[s.key]);
      }
    } else if (countMode) row.count = m.count;
    else {
      row.total = m.total ?? 0;
      row.weighted = m.weighted ?? 0;
    }
    return row;
  });

  const empty = series.months.every((m) => m.count === 0);
  const select = (month: string, category?: string) => onSelect(month, category);
  const monthValue = (m: ForecastSeries["months"][number]) => fmt(countMode ? m.count : (m.total ?? 0));

  return (
    <ChartCard
      title={countMode ? t("countTitle") : t("title")}
      description={base ? t("amountIn", { currency: base }) : undefined}
      actions={actions}
      chart={
        <>
          <ResponsiveContainer width="100%" height={280}>
            <BarChart data={rows} barCategoryGap="20%">
              <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
              <XAxis dataKey="label" tick={{ fontSize: 11 }} interval="preserveStartEnd" minTickGap={4} />
              <YAxis tick={{ fontSize: 11 }} width={56} tickFormatter={(v) => compact(Number(v))} />
              <Tooltip
                formatter={(v, name) => [fmt(Number(v)), String(name)]}
                cursor={{ fill: "var(--oboya-soft-white)" }}
                contentStyle={{ borderRadius: 8, border: "1px solid var(--border)", fontSize: 12 }}
              />
              {segments.map((s) => (
                <Bar
                  key={s.key}
                  dataKey={s.key}
                  name={s.label}
                  fill={s.color}
                  stackId={grouped ? "stack" : undefined}
                  radius={grouped ? undefined : [4, 4, 0, 0]}
                  isAnimationActive={false}
                  cursor="pointer"
                  onClick={(d: { payload?: { key?: string } }) => {
                    const month = d.payload?.key;
                    if (month) select(month, grouped && s.key !== OTHER_KEY ? (s.key === NO_CATEGORY ? "none" : s.key) : undefined);
                  }}
                />
              ))}
            </BarChart>
          </ResponsiveContainer>
          {segments.length > 1 ? (
            <Legend
              className="mt-3"
              items={segments.map((s) => ({
                key: s.key,
                swatch: <span aria-hidden className="size-2.5 shrink-0 rounded-sm" style={{ background: s.color }} />,
                label: s.label,
              }))}
            />
          ) : null}
          {empty ? <p className="mt-2 text-center text-xs text-muted-foreground">{t("empty")}</p> : null}
          <nav aria-label={t("monthsNav")} className="-mx-1 mt-4 overflow-x-auto px-1 pb-1">
            <ul className="flex min-w-max gap-1.5">
              {series.months.map((m) => {
                const active = m.key === selectedMonth;
                return (
                  <li key={m.key}>
                    <button
                      type="button"
                      aria-pressed={active}
                      aria-label={t("selectMonth", { month: monthLabel(m.key, true), value: monthValue(m) })}
                      onClick={() => select(m.key)}
                      className={cn(
                        "flex min-w-20 flex-col items-start rounded-md border px-2.5 py-1.5 text-left text-xs transition-colors",
                        active
                          ? "border-oboya-blue bg-oboya-blue text-white"
                          : "border-border/70 bg-white text-oboya-blue-dark hover:border-oboya-blue/50"
                      )}
                    >
                      <span className="font-medium">{monthLabel(m.key)}</span>
                      <span className={cn("tabular-nums", active ? "text-white/90" : "text-muted-foreground")}>
                        {monthValue(m)}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </nav>
          <table className="sr-only">
            <caption>{t("tableCaption")}</caption>
            <thead>
              <tr>
                <th scope="col">{t("month")}</th>
                <th scope="col">{t("opportunities")}</th>
                {countMode ? null : <th scope="col">{t("total")}</th>}
                {countMode ? null : <th scope="col">{t("weighted")}</th>}
              </tr>
            </thead>
            <tbody>
              {series.months.map((m) => (
                <tr key={m.key}>
                  <th scope="row">{monthLabel(m.key, true)}</th>
                  <td>{m.count}</td>
                  {countMode ? null : <td>{money(m.total ?? 0)}</td>}
                  {countMode ? null : <td>{money(m.weighted ?? 0)}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </>
      }
    />
  );
}
