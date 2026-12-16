"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { useApiErrorMessage } from "@/components/crm/common/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Sheet, SheetContent, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { EVENT_TYPES, type CrmEvent, type EventType } from "@/lib/crm/events/api-contract";
import type { Option } from "@/lib/crm/objects/types";
import { createEventApi, updateEventApi } from "./events-api";

const SELECT =
  "h-9 w-full rounded-md border bg-white px-2 text-sm text-oboya-blue-dark outline-none focus-visible:ring-3 focus-visible:ring-ring/50";

type FormState = {
  name: string;
  type: EventType;
  startsOn: string;
  endsOn: string;
  location: string;
  countryCode: string;
  entityId: string;
  description: string;
};

const toForm = (e: CrmEvent | null): FormState => ({
  name: e?.name ?? "",
  type: e?.type ?? "exhibition",
  startsOn: e?.startsOn ?? "",
  endsOn: e?.endsOn ?? "",
  location: e?.location ?? "",
  countryCode: e?.countryCode ?? "",
  entityId: e?.entityId ?? "",
  description: e?.description ?? "",
});

/** Create (event = null) or edit an event. Mount with `key` so the form resets per event. */
export function EventFormDrawer({
  open,
  event,
  entities,
  onClose,
}: {
  open: boolean;
  event: CrmEvent | null;
  entities: Option[];
  onClose: () => void;
}) {
  const t = useTranslations("events");
  const router = useRouter();
  const errorMessage = useApiErrorMessage();
  const [form, setForm] = useState(() => toForm(event));
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => setForm((f) => ({ ...f, [key]: value }));
  const datesInvalid = !!form.startsOn && !!form.endsOn && form.endsOn < form.startsOn;

  const submit = async () => {
    if (!form.name.trim() || datesInvalid) return;
    setBusy(true);
    const body = {
      name: form.name,
      type: form.type,
      startsOn: form.startsOn || null,
      endsOn: form.endsOn || null,
      location: form.location || null,
      countryCode: form.countryCode || null,
      entityId: form.entityId || null,
      description: form.description || null,
    };
    try {
      if (event) await updateEventApi(event.id, body);
      else {
        const { id } = await createEventApi(body);
        router.push(`/events/${id}`);
      }
      toast.success(t("form.saved"));
      onClose();
      router.refresh();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open={open} onOpenChange={(next) => !next && !busy && onClose()}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-md">
        <SheetHeader>
          <SheetTitle>{event ? t("form.editTitle") : t("form.createTitle")}</SheetTitle>
        </SheetHeader>
        <div className="space-y-3 px-4">
          <div className="space-y-1">
            <Label htmlFor="ev-name">{t("fields.name")}</Label>
            <Input id="ev-name" maxLength={200} value={form.name} onChange={(e) => set("name", e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="ev-type">{t("fields.type")}</Label>
            <select id="ev-type" className={SELECT} value={form.type} onChange={(e) => set("type", e.target.value as EventType)}>
              {EVENT_TYPES.map((type) => (
                <option key={type} value={type}>
                  {t(`type.${type}`)}
                </option>
              ))}
            </select>
          </div>
          <div className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor="ev-start">{t("fields.startsOn")}</Label>
              <Input id="ev-start" type="date" value={form.startsOn} onChange={(e) => set("startsOn", e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="ev-end">{t("fields.endsOn")}</Label>
              <Input id="ev-end" type="date" value={form.endsOn} min={form.startsOn || undefined} onChange={(e) => set("endsOn", e.target.value)} />
            </div>
          </div>
          {datesInvalid ? <p className="text-xs text-oboya-orange">{t("errors.datesOrder")}</p> : null}
          <div className="space-y-1">
            <Label htmlFor="ev-location">{t("fields.location")}</Label>
            <Input id="ev-location" maxLength={200} value={form.location} onChange={(e) => set("location", e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="ev-country">{t("fields.country")}</Label>
            <Input id="ev-country" maxLength={2} value={form.countryCode} onChange={(e) => set("countryCode", e.target.value.toUpperCase())} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="ev-entity">{t("fields.entity")}</Label>
            <select id="ev-entity" className={SELECT} value={form.entityId} onChange={(e) => set("entityId", e.target.value)}>
              <option value="" />
              {entities.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="ev-desc">{t("fields.description")}</Label>
            <Textarea id="ev-desc" rows={4} maxLength={5000} value={form.description} onChange={(e) => set("description", e.target.value)} />
          </div>
        </div>
        <SheetFooter>
          <Button variant="ghost" className="rounded-full" onClick={onClose} disabled={busy}>
            {t("form.cancel")}
          </Button>
          <Button
            className="rounded-full bg-oboya-blue text-white hover:bg-oboya-blue/90"
            onClick={submit}
            disabled={busy || !form.name.trim() || datesInvalid}
          >
            {t("form.save")}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
