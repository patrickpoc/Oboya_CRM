"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { ListX, Plus } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { EmptyState } from "@/components/crm/common/states";
import { DataTable, type DataTableColumn } from "@/components/crm/data-table/DataTable";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useCrm } from "@/contexts/CrmContext";
import type { CampaignRow } from "@/lib/crm/campaigns/contract";
import { CampaignStatusPill } from "./shared";

export function CampaignsListView({ rows }: { rows: CampaignRow[] }) {
  const t = useTranslations("campaigns");
  const format = useFormatter();
  const router = useRouter();
  const { can } = useCrm();
  const when = (iso: string | null) => (iso ? format.dateTime(new Date(iso), { dateStyle: "medium", timeStyle: "short" }) : "—");

  const columns: DataTableColumn<CampaignRow>[] = [
    {
      key: "name",
      header: t("fields.name"),
      cell: (c) => (
        <Link href={`/campaigns/${c.id}`} className="font-medium text-oboya-blue hover:underline" onClick={(e) => e.stopPropagation()}>
          {c.name}
        </Link>
      ),
    },
    { key: "kind", header: t("fields.kind"), cell: (c) => t(`kinds.${c.kind}`) },
    { key: "status", header: t("log.status"), cell: (c) => <CampaignStatusPill status={c.status} /> },
    { key: "audience", header: t("fields.audience"), cell: (c) => c.counts?.total ?? "—" },
    { key: "sent", header: t("fields.sent"), cell: (c) => c.counts?.sent ?? 0 },
    { key: "failed", header: t("fields.failed"), cell: (c) => c.counts?.failed ?? 0 },
    { key: "scheduledAt", header: t("fields.scheduledAt"), cell: (c) => when(c.scheduled_at) },
  ];

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">{t("count", { count: rows.length })}</p>
        <div className="flex flex-wrap items-center gap-2">
          <Link href="/campaigns/suppressions" className={cn(buttonVariants({ variant: "outline", size: "sm" }), "rounded-full")}>
            <ListX />
            {t("suppressions.open")}
          </Link>
          {can("campaigns", "create") ? (
            <Link href="/campaigns/new" className={cn(buttonVariants({ size: "sm" }), "rounded-full bg-oboya-blue text-white hover:bg-oboya-blue/90")}>
              <Plus />
              {t("new")}
            </Link>
          ) : null}
        </div>
      </div>
      <p className="rounded-lg border border-border/60 bg-oboya-soft-white/60 p-3 text-xs text-oboya-blue-dark/80">
        <span className="font-medium">{t("howSending.title")}. </span>
        {t("howSending.body")}
      </p>
      <DataTable
        data={rows}
        columns={columns}
        getRowId={(c) => c.id}
        mobileLayout="cards"
        onRowClick={(c) => router.push(`/campaigns/${c.id}`)}
        emptyState={<EmptyState title={t("empty.title")} description={t("empty.description")} />}
      />
    </div>
  );
}
