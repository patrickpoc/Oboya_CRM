"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { StatusPill } from "@/components/crm/common/StatusPill";
import { DataTable, type DataTableColumn } from "@/components/crm/data-table/DataTable";
import type { PoolAccountRow } from "@/lib/crm/account-pool/repository";
import type { RecordLookups } from "@/lib/crm/objects/types";
import { AssignDialog } from "./AssignDialog";
import { ClaimDialog, type PoolTarget } from "./ClaimDialog";
import { ReclaimRequestDrawer } from "./ReclaimRequestDrawer";
import { usePoolDate } from "./pool-api";

type Dialog = { kind: "claim" | "request" | "assign"; target: PoolTarget };

/** Available accounts: claim, request a reclaim (locked former owner) or assign (management). */
export function PoolTable({
  rows,
  lookups,
  canClaim,
  canAssign,
}: {
  rows: PoolAccountRow[];
  lookups: RecordLookups;
  canClaim: boolean;
  canAssign: boolean;
}) {
  const t = useTranslations("accountPool");
  const formatDate = usePoolDate();
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const close = () => setDialog(null);

  const columns = useMemo<DataTableColumn<PoolAccountRow>[]>(() => {
    const entityName = new Map(lookups.entities.map((e) => [e.value, e.label]));
    const segmentName = new Map((lookups.picklists.segment ?? []).map((o) => [o.value, o.label]));
    return [
      {
        key: "name",
        header: t("columns.name"),
        sortable: true,
        cell: (r) => (
          <Link href={`/accounts/${r.id}`} className="font-medium text-oboya-blue-light hover:underline">
            {r.name}
          </Link>
        ),
      },
      { key: "country_code", header: t("columns.country"), sortable: true, cell: (r) => r.country_code ?? "—" },
      {
        key: "entities",
        header: t("columns.entities"),
        cell: (r) => r.entities.map((l) => entityName.get(l.entityId)).filter(Boolean).join(", ") || "—",
      },
      { key: "segment", header: t("columns.segment"), cell: (r) => (r.segment ? (segmentName.get(r.segment) ?? r.segment) : "—") },
      { key: "former_owner_name", header: t("columns.formerOwner"), sortable: true, cell: (r) => r.former_owner_name ?? "—" },
      { key: "pooled_at", header: t("columns.pooledAt"), sortable: true, cell: (r) => formatDate(r.pooled_at) },
      { key: "last_activity_at", header: t("columns.lastActivity"), sortable: true, cell: (r) => formatDate(r.last_activity_at) },
      {
        key: "actions",
        header: "",
        cell: (r) => {
          const target = { id: r.id, name: r.name, lockedUntil: r.locked_until };
          return (
            <div className="flex flex-wrap items-center gap-2">
              {r.locked_until ? (
                <>
                  <StatusPill tone="danger" size="xs">
                    {t("banner.locked", { date: formatDate(r.locked_until) })}
                  </StatusPill>
                  {canClaim ? (
                    <Button
                      size="sm"
                      variant="outline"
                      className="rounded-full"
                      disabled={r.request_pending}
                      onClick={() => setDialog({ kind: "request", target })}
                    >
                      {t("actions.requestReclaim")}
                    </Button>
                  ) : null}
                </>
              ) : canClaim ? (
                <Button
                  size="sm"
                  className="rounded-full bg-oboya-blue text-white hover:bg-oboya-blue/90"
                  onClick={() => setDialog({ kind: "claim", target })}
                >
                  {t("actions.claim")}
                </Button>
              ) : null}
              {canAssign ? (
                <Button size="sm" variant="outline" className="rounded-full" onClick={() => setDialog({ kind: "assign", target })}>
                  {t("actions.assign")}
                </Button>
              ) : null}
            </div>
          );
        },
      },
    ];
  }, [lookups, t, formatDate, canClaim, canAssign]);

  return (
    <>
      <DataTable
        data={rows}
        columns={columns}
        getRowId={(r) => r.id}
        searchKey="name"
        mobileLayout="cards"
        emptyMessage={t("empty.available")}
      />
      <ClaimDialog account={dialog?.kind === "claim" ? dialog.target : null} onClose={close} />
      <ReclaimRequestDrawer account={dialog?.kind === "request" ? dialog.target : null} onClose={close} />
      <AssignDialog account={dialog?.kind === "assign" ? dialog.target : null} users={lookups.users} onClose={close} />
    </>
  );
}
