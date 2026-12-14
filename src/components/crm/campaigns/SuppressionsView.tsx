"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Plus, Trash2 } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { toast } from "sonner";
import { EmptyState, ErrorState } from "@/components/crm/common/states";
import { DataTable, type DataTableColumn } from "@/components/crm/data-table/DataTable";
import { CrmPageHeader } from "@/components/crm/layout/CrmPageHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { SuppressionRow } from "@/lib/crm/campaigns/contract";
import { addSuppression, fetchSuppressions, removeSuppression } from "./campaigns-api";
import { useCampaignError } from "./shared";

export function SuppressionsView({ canEdit, canDelete }: { canEdit: boolean; canDelete: boolean }) {
  const t = useTranslations("campaigns");
  const format = useFormatter();
  const errorMessage = useCampaignError();
  const [rows, setRows] = useState<SuppressionRow[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    setFailed(false);
    fetchSuppressions()
      .then(setRows)
      .catch(() => setFailed(true));
  }, []);
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(load, [load]);

  const add = async () => {
    setBusy(true);
    try {
      await addSuppression(email.trim().toLowerCase());
      setEmail("");
      load();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const remove = async (row: SuppressionRow) => {
    if (!window.confirm(t("suppressions.removeConfirm", { email: row.email_norm }))) return;
    try {
      await removeSuppression(row.email_norm);
      load();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const columns: DataTableColumn<SuppressionRow>[] = [
    { key: "email", header: t("suppressions.email"), cell: (r) => <span className="break-all">{r.email_norm}</span> },
    { key: "reason", header: t("suppressions.reason"), cell: (r) => t(`suppressions.reasons.${r.reason}`) },
    { key: "date", header: t("suppressions.date"), cell: (r) => format.dateTime(new Date(r.created_at), { dateStyle: "medium" }) },
    ...(canDelete
      ? [
          {
            key: "remove",
            header: "",
            cell: (r: SuppressionRow) => (
              <Button type="button" variant="ghost" size="icon-sm" aria-label={t("suppressions.remove")} onClick={() => void remove(r)}>
                <Trash2 />
              </Button>
            ),
          } satisfies DataTableColumn<SuppressionRow>,
        ]
      : []),
  ];

  return (
    <div className="space-y-3">
      <Link href="/campaigns" className="inline-flex items-center gap-1 text-sm text-oboya-blue hover:underline">
        <ArrowLeft className="size-4" />
        {t("back")}
      </Link>
      <CrmPageHeader title={t("suppressions.title")} description={t("suppressions.description")} />
      {canEdit ? (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (email.trim()) void add();
          }}
        >
          <label className="min-w-0 flex-1 text-xs font-medium text-oboya-blue-dark sm:max-w-sm">
            {t("suppressions.email")}
            <Input type="email" className="mt-1.5 h-9 font-normal" value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
          <Button type="submit" disabled={busy || !email.trim()} className="rounded-full bg-oboya-blue text-white hover:bg-oboya-blue/90">
            <Plus />
            {t("suppressions.add")}
          </Button>
        </form>
      ) : null}
      {failed ? (
        <ErrorState onRetry={load} />
      ) : (
        <DataTable
          data={rows ?? []}
          columns={columns}
          getRowId={(r) => r.email_norm}
          mobileLayout="cards"
          emptyState={<EmptyState title={t("suppressions.empty")} />}
        />
      )}
    </div>
  );
}
