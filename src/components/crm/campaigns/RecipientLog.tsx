"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Download } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { ErrorState } from "@/components/crm/common/states";
import { FilterBar, FilterSelect } from "@/components/crm/common/FilterBar";
import { EmptyState } from "@/components/crm/common/states";
import { DataTable, type DataTableColumn } from "@/components/crm/data-table/DataTable";
import { CrmPageHeader } from "@/components/crm/layout/CrmPageHeader";
import { buttonVariants } from "@/components/ui/button";
import { RECIPIENT_STATUSES, type CampaignRecipientRow, type RecipientStatus } from "@/lib/crm/campaigns/contract";
import { cn } from "@/lib/utils";
import { fetchRecipients, recipientsCsvUrl } from "./campaigns-api";
import { RecipientStatusPill } from "./shared";

const PAGE_SIZE = 50;

export function RecipientLog({ campaignId, name, canExport }: { campaignId: string; name: string; canExport: boolean }) {
  const t = useTranslations("campaigns");
  const format = useFormatter();
  const [status, setStatus] = useState<RecipientStatus | "">("");
  const [page, setPage] = useState(1);
  const [state, setState] = useState<{ items: CampaignRecipientRow[]; total: number; failed: boolean }>({ items: [], total: 0, failed: false });
  const [reloadKey, setReloadKey] = useState(0);

  const load = useCallback(() => setReloadKey((k) => k + 1), []);
  useEffect(() => {
    let live = true;
    fetchRecipients(campaignId, { status: status || undefined, page, pageSize: PAGE_SIZE })
      .then((r) => live && setState({ ...r, failed: false }))
      .catch(() => live && setState({ items: [], total: 0, failed: true }));
    return () => {
      live = false;
    };
  }, [campaignId, status, page, reloadKey]);

  const columns: DataTableColumn<CampaignRecipientRow>[] = [
    { key: "email", header: t("log.email"), cell: (r) => <span className="break-all">{r.email_norm}</span> },
    { key: "language", header: t("log.language"), cell: (r) => t(`templates.locales.${r.locale}`) },
    { key: "status", header: t("log.status"), cell: (r) => <RecipientStatusPill status={r.status} /> },
    { key: "attempts", header: t("log.attempts"), cell: (r) => r.attempts },
    { key: "sentAt", header: t("log.sentAt"), cell: (r) => (r.sent_at ? format.dateTime(new Date(r.sent_at), { dateStyle: "medium", timeStyle: "short" }) : "—") },
    { key: "error", header: t("log.error"), cell: (r) => r.last_error ?? "—" },
  ];

  return (
    <div className="space-y-3">
      <Link href={`/campaigns/${campaignId}`} className="inline-flex items-center gap-1 text-sm text-oboya-blue hover:underline">
        <ArrowLeft className="size-4" />
        {name}
      </Link>
      <CrmPageHeader
        title={t("log.title")}
        description={name}
        actions={
          canExport ? (
            <a href={recipientsCsvUrl(campaignId)} className={cn(buttonVariants({ variant: "outline", size: "sm" }), "rounded-full")}>
              <Download />
              {t("log.export")}
            </a>
          ) : null
        }
      />
      <FilterBar
        showReset={status !== ""}
        onReset={() => {
          setStatus("");
          setPage(1);
        }}
      >
        <FilterSelect
          label={t("log.status")}
          allLabel={t("log.filterAll")}
          value={status}
          onChange={(v) => {
            setStatus((RECIPIENT_STATUSES.find((s) => s === v) ?? "") as RecipientStatus | "");
            setPage(1);
          }}
          options={RECIPIENT_STATUSES.map((s) => ({ value: s, label: t(`recipientStatus.${s}`) }))}
        />
      </FilterBar>
      {state.failed ? (
        <ErrorState onRetry={load} />
      ) : (
        <DataTable
          data={state.items}
          columns={columns}
          getRowId={(r) => r.id}
          mobileLayout="cards"
          emptyState={<EmptyState title={t("log.empty")} />}
          server={{
            total: state.total,
            page: page - 1,
            pageSize: PAGE_SIZE,
            sortKey: null,
            sortDir: "asc",
            onChange: (next) => setPage(next.page + 1),
          }}
        />
      )}
    </div>
  );
}
