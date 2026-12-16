"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { StatusPill, type PillTone } from "@/components/crm/common/StatusPill";
import { DataTable, type DataTableColumn } from "@/components/crm/data-table/DataTable";
import type { PoolRequestRow } from "@/lib/crm/account-pool/repository";
import type { PoolRequestStatus } from "@/lib/crm/account-pool/types";
import { DecideDialog, type DecideTarget } from "./DecideDialog";
import { cancelRequestApi, usePoolDate, usePoolErrorMessage } from "./pool-api";

const TONE: Record<PoolRequestStatus, PillTone> = {
  pending: "warning",
  approved: "success",
  rejected: "danger",
  cancelled: "muted",
  expired: "muted",
};

/** Reclaim requests: management approves/rejects, the requester can cancel a pending one. */
export function RequestsTable({ rows }: { rows: PoolRequestRow[] }) {
  const t = useTranslations("accountPool");
  const router = useRouter();
  const formatDate = usePoolDate();
  const errorMessage = usePoolErrorMessage();
  const [decide, setDecide] = useState<DecideTarget | null>(null);
  const [busy, setBusy] = useState(false);

  const cancel = async (id: string) => {
    setBusy(true);
    try {
      await cancelRequestApi(id);
      router.refresh();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const columns = useMemo<DataTableColumn<PoolRequestRow>[]>(
    () => [
      {
        key: "account_name",
        header: t("columns.name"),
        sortable: true,
        cell: (r) => (
          <Link href={`/accounts/${r.account_id}`} className="font-medium text-oboya-blue-light hover:underline">
            {r.account_name ?? "—"}
          </Link>
        ),
      },
      { key: "requester_name", header: t("columns.requester"), sortable: true, cell: (r) => r.requester_name ?? "—" },
      { key: "reason", header: t("columns.reason"), cell: (r) => <span className="line-clamp-2 break-words">{r.reason}</span> },
      {
        key: "status",
        header: t("columns.status"),
        sortable: true,
        cell: (r) => (
          <StatusPill tone={TONE[r.status]} size="xs">
            {t(`request.status.${r.status}`)}
          </StatusPill>
        ),
      },
      { key: "created_at", header: t("columns.requestedAt"), sortable: true, cell: (r) => formatDate(r.created_at) },
      {
        key: "actions",
        header: "",
        cell: (r) => (
          <div className="flex flex-wrap gap-2">
            {r.can_decide ? (
              <Button
                size="sm"
                className="rounded-full bg-oboya-blue text-white hover:bg-oboya-blue/90"
                onClick={() =>
                  setDecide({ id: r.id, accountName: r.account_name ?? "", requesterName: r.requester_name ?? "", reason: r.reason })
                }
              >
                {t("decide.title")}
              </Button>
            ) : null}
            {r.is_mine && r.status === "pending" ? (
              <Button size="sm" variant="outline" className="rounded-full" disabled={busy} onClick={() => cancel(r.id)}>
                {t("actions.cancelRequest")}
              </Button>
            ) : null}
          </div>
        ),
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [t, formatDate, busy]
  );

  return (
    <>
      <DataTable
        data={rows}
        columns={columns}
        getRowId={(r) => r.id}
        searchKey="account_name"
        mobileLayout="cards"
        emptyMessage={t("empty.requests")}
      />
      <DecideDialog request={decide} onClose={() => setDecide(null)} />
    </>
  );
}
