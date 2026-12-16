"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronLeft, Pencil, ScanLine, Trash2 } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { toast } from "sonner";
import { useApiErrorMessage } from "@/components/crm/common/api";
import { useCrmDocumentTitle } from "@/components/crm/layout/CrmRouteDocumentTitle";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useCrm } from "@/contexts/CrmContext";
import type { CrmEvent, CrmEventMember } from "@/lib/crm/events/api-contract";
import type { Option } from "@/lib/crm/objects/types";
import { cn } from "@/lib/utils";
import { deleteEventApi } from "./events-api";
import { EventFormDrawer } from "./EventFormDrawer";
import { EventMembersTable } from "./EventMembersTable";

/** Event overview, actions (capture, edit, delete) and the members table. */
export function EventDetail({ event, members, entities }: { event: CrmEvent; members: CrmEventMember[]; entities: Option[] }) {
  const t = useTranslations("events");
  const tc = useTranslations("record");
  const format = useFormatter();
  const router = useRouter();
  const { can } = useCrm();
  const errorMessage = useApiErrorMessage();
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);
  useCrmDocumentTitle(event.name);

  const date = (iso: string | null) => (iso ? format.dateTime(new Date(`${iso}T00:00:00`), { dateStyle: "medium" }) : "—");
  const entity = entities.find((e) => e.value === event.entityId)?.label;
  const facts: Array<[string, string]> = [
    [t("fields.type"), t(`type.${event.type}`)],
    [t("fields.startsOn"), date(event.startsOn)],
    [t("fields.endsOn"), date(event.endsOn)],
    [t("fields.location"), event.location ?? "—"],
    [t("fields.country"), event.countryCode ?? "—"],
    [t("fields.entity"), entity ?? "—"],
    [t("fields.owner"), event.ownerName ?? "—"],
  ];

  const remove = async () => {
    setBusy(true);
    try {
      await deleteEventApi(event.id);
      toast.success(t("form.deleted"));
      router.push("/events");
      router.refresh();
    } catch (error) {
      toast.error(errorMessage(error));
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <Link href="/events" className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-oboya-blue-dark">
        <ChevronLeft className="size-3.5" />
        {t("title")}
      </Link>
      <section className="rounded-xl border border-border/60 bg-white p-4 shadow-sm">
        <div className="flex flex-wrap items-start gap-3">
          <div className="min-w-0 flex-1">
            <p className="text-xs font-medium text-muted-foreground">{t("singular")}</p>
            <h1 className="font-display text-xl font-semibold break-words text-oboya-blue-dark sm:text-2xl">{event.name}</h1>
          </div>
          <div className="flex w-full flex-wrap gap-2 sm:w-auto">
            {can("events", "create") ? (
              <Link
                href={`/capture?event=${event.id}`}
                className={cn(buttonVariants({ size: "sm" }), "rounded-full bg-oboya-blue text-white hover:bg-oboya-blue/90")}
              >
                <ScanLine />
                {t("detail.captureMore")}
              </Link>
            ) : null}
            {can("events", "edit") ? (
              <Button size="sm" variant="outline" className="rounded-full" onClick={() => setEditing(true)}>
                <Pencil />
                {t("form.editTitle")}
              </Button>
            ) : null}
            {can("events", "delete") ? (
              <Button size="sm" variant="outline" className="rounded-full text-oboya-orange hover:text-oboya-orange" onClick={() => setDeleting(true)}>
                <Trash2 />
                {tc("actions.delete")}
              </Button>
            ) : null}
          </div>
        </div>
        <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-3 border-t border-border/50 pt-3 sm:grid-cols-3 lg:grid-cols-4">
          {facts.map(([label, value]) => (
            <div key={label} className="min-w-0">
              <dt className="text-[11px] font-medium text-muted-foreground">{label}</dt>
              <dd className="mt-0.5 truncate text-sm text-oboya-blue-dark">{value}</dd>
            </div>
          ))}
        </dl>
        {event.description ? <p className="mt-3 text-sm whitespace-pre-wrap text-oboya-blue-dark">{event.description}</p> : null}
      </section>
      <section className="min-w-0 rounded-xl border border-border/60 bg-white p-4">
        <h2 className="mb-3 font-display text-base font-semibold text-oboya-blue-dark">{t("detail.members")}</h2>
        <EventMembersTable eventId={event.id} members={members} canEdit={can("events", "edit")} />
      </section>
      {editing ? <EventFormDrawer open event={event} entities={entities} onClose={() => setEditing(false)} /> : null}
      <Dialog open={deleting} onOpenChange={(open) => !open && !busy && setDeleting(false)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{event.name}</DialogTitle>
            <DialogDescription>{t("form.confirmDelete")}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" className="rounded-full" onClick={() => setDeleting(false)} disabled={busy}>
              {t("form.cancel")}
            </Button>
            <Button className="rounded-full bg-oboya-orange text-white hover:bg-oboya-orange/90" onClick={remove} disabled={busy}>
              {tc("actions.delete")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
