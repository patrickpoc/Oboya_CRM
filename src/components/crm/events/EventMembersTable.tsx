"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Unlink } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { toast } from "sonner";
import { useApiErrorMessage } from "@/components/crm/common/api";
import { EmptyState } from "@/components/crm/common/states";
import { DataTable, type DataTableColumn } from "@/components/crm/data-table/DataTable";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { CrmEventMember } from "@/lib/crm/events/api-contract";
import { noActivitySince } from "@/lib/crm/events/query";
import { unlinkMemberApi } from "./events-api";

const HREF = { lead: "/leads", account: "/accounts", contact: "/contacts" } as const;

/** Records captured at an event, with the "no activity since the event" filter and soft unlink. */
export function EventMembersTable({ eventId, members, canEdit }: { eventId: string; members: CrmEventMember[]; canEdit: boolean }) {
  const t = useTranslations("events");
  const format = useFormatter();
  const router = useRouter();
  const errorMessage = useApiErrorMessage();
  const [onlyIdle, setOnlyIdle] = useState(false);
  const [target, setTarget] = useState<CrmEventMember | null>(null);
  const [busy, setBusy] = useState(false);

  const when = (iso: string | null) => (iso ? format.dateTime(new Date(iso), { dateStyle: "medium" }) : "—");
  const rows = onlyIdle ? members.filter(noActivitySince) : members;

  const unlink = async () => {
    if (!target) return;
    setBusy(true);
    try {
      await unlinkMemberApi(eventId, target.id);
      setTarget(null);
      router.refresh();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const columns: DataTableColumn<CrmEventMember>[] = [
    { key: "object", header: t("detail.members"), cell: (m) => t(`detail.object.${m.object}`) },
    {
      key: "name",
      header: t("fields.name"),
      cell: (m) => (
        <Link href={`${HREF[m.object]}/${m.recordId}`} className="font-medium text-oboya-blue hover:underline">
          {m.recordName || "—"}
        </Link>
      ),
    },
    { key: "by", header: t("detail.capturedBy"), cell: (m) => m.capturedByName ?? "—" },
    { key: "at", header: t("detail.capturedAt"), cell: (m) => when(m.capturedAt) },
    { key: "last", header: t("detail.lastActivity"), cell: (m) => when(m.lastActivityAt) },
    ...(canEdit
      ? [
          {
            key: "unlink",
            header: "",
            cell: (m: CrmEventMember) => (
              <Button variant="ghost" size="sm" className="rounded-full" onClick={() => setTarget(m)} aria-label={t("detail.unlink")}>
                <Unlink />
                <span className="sm:sr-only">{t("detail.unlink")}</span>
              </Button>
            ),
          } satisfies DataTableColumn<CrmEventMember>,
        ]
      : []),
  ];

  return (
    <div className="space-y-3">
      <label className="flex items-center gap-2 text-sm text-oboya-blue-dark">
        <input type="checkbox" className="size-4 accent-oboya-blue" checked={onlyIdle} onChange={(e) => setOnlyIdle(e.target.checked)} />
        {t("detail.noActivitySince")}
      </label>
      <DataTable
        data={rows}
        columns={columns}
        getRowId={(m) => m.id}
        mobileLayout="cards"
        emptyState={<EmptyState title={t("detail.noMembers")} />}
      />
      <Dialog open={target !== null} onOpenChange={(open) => !open && !busy && setTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("detail.unlink")}</DialogTitle>
            <DialogDescription>{t("detail.confirmUnlink")}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" className="rounded-full" onClick={() => setTarget(null)} disabled={busy}>
              {t("form.cancel")}
            </Button>
            <Button className="rounded-full bg-oboya-orange text-white hover:bg-oboya-orange/90" onClick={unlink} disabled={busy}>
              {t("detail.unlink")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
