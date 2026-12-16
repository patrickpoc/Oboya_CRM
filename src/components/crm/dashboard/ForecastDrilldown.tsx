"use client";

import Link from "next/link";
import { useFormatter, useTranslations } from "next-intl";
import { X } from "lucide-react";
import { DataTable, type DataTableColumn } from "@/components/crm/data-table/DataTable";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { ForecastDrilldown as Drilldown, ForecastDrilldownRow } from "@/lib/crm/opportunities/forecast-contract";

/** Opportunities behind one forecast month (max 200, largest first). */
export function ForecastDrilldown({
  data,
  month,
  loading,
  error,
  onRetry,
  onClose,
  listHref,
  categoryLabel,
  subtitle,
}: {
  data: Drilldown | null;
  month: string;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  onClose: () => void;
  listHref: string | null;
  categoryLabel: (value: string) => string;
  subtitle?: string;
}) {
  const t = useTranslations("forecasting.drilldown");
  const format = useFormatter();
  const monthText = format.dateTime(new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1, 1)), {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
  const money = (n: number | null, currency: string) =>
    n === null ? "—" : format.number(n, { style: "currency", currency, maximumFractionDigits: 0 });
  const dash = (v: string | null) => v ?? "—";

  const columns: DataTableColumn<ForecastDrilldownRow>[] = [
    {
      key: "name",
      header: t("fields.name"),
      cell: (r) => (
        <Link href={`/opportunities/${r.id}`} className="font-medium text-oboya-blue hover:underline">
          {r.name}
        </Link>
      ),
    },
    {
      key: "account",
      header: t("fields.account"),
      cell: (r) =>
        r.accountLabel ?? <span className="italic text-muted-foreground">{t("restricted")}</span>,
    },
    { key: "owner", header: t("fields.owner"), cell: (r) => dash(r.ownerLabel) },
    { key: "stage", header: t("fields.stage"), cell: (r) => r.stageLabel },
    {
      key: "probability",
      header: t("fields.probability"),
      cell: (r) => `${format.number(r.probability)}%`,
    },
    { key: "amount", header: t("fields.amount"), cell: (r) => money(r.amount, r.currency), className: "text-right" },
    {
      key: "converted",
      header: t("fields.converted"),
      cell: (r) => money(r.converted, r.currency),
      className: "text-right",
    },
    {
      key: "weighted",
      header: t("fields.weighted"),
      cell: (r) => money(r.weighted, r.currency),
      className: "text-right",
    },
    {
      key: "closeDate",
      header: t("fields.closeDate"),
      cell: (r) => format.dateTime(new Date(`${r.closeDate}T00:00:00Z`), { dateStyle: "medium", timeZone: "UTC" }),
    },
    {
      key: "category",
      header: t("fields.category"),
      cell: (r) => (r.productCategory ? categoryLabel(r.productCategory) : "—"),
    },
  ];

  return (
    <Card data-testid="forecast-drilldown">
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 space-y-1">
          <CardTitle>{t("title", { month: monthText })}</CardTitle>
          {subtitle ? <p className="text-xs text-muted-foreground">{subtitle}</p> : null}
          {data ? <p className="text-xs text-muted-foreground">{t("count", { count: data.total })}</p> : null}
        </div>
        <div className="flex items-center gap-2">
          {listHref ? (
            <Link href={listHref} className={buttonVariants({ variant: "outline", size: "sm" })}>
              {t("openInList")}
            </Link>
          ) : null}
          <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label={t("close")}>
            <X className="size-4" />
          </Button>
        </div>
      </CardHeader>
      <CardContent>
        <DataTable
          data={data?.rows ?? []}
          columns={columns}
          getRowId={(r) => r.id}
          pageSize={25}
          mobileLayout="cards"
          loading={loading}
          error={error}
          onRetry={onRetry}
          emptyMessage={t("empty")}
        />
        {data?.truncated ? (
          <p className="mt-2 text-xs text-muted-foreground">
            {t("truncated", { shown: data.rows.length, total: data.total })}
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}
