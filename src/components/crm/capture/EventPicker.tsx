"use client";

import { useState } from "react";
import { Plus } from "lucide-react";
import { useTranslations } from "next-intl";
import { useApiErrorMessage } from "@/components/crm/common/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { Option } from "@/lib/crm/objects/types";
import { NATIVE_SELECT } from "./AtlasCreateForm";
import { quickCreateEventApi } from "./capture-api";

/** Optional event for the whole batch, with an inline quick-create (name only; details are edited in /events). */
export function EventPicker({
  events,
  value,
  onChange,
  onCreated,
  defaultCountry,
}: {
  events: Option[];
  value: string;
  onChange: (id: string) => void;
  onCreated: (event: Option) => void;
  defaultCountry: string;
}) {
  const t = useTranslations("capture.event");
  const errorMessage = useApiErrorMessage();
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const create = async () => {
    setBusy(true);
    setError("");
    try {
      const { id } = await quickCreateEventApi({ name: name.trim(), type: "exhibition", countryCode: defaultCountry || undefined });
      onCreated({ value: id, label: name.trim() });
      onChange(id);
      setCreating(false);
      setName("");
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2 rounded-xl border bg-white p-4">
      <Label htmlFor="capture-event">{t("label")}</Label>
      <div className="flex gap-2">
        <select id="capture-event" className={NATIVE_SELECT} value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">{t("standalone")}</option>
          {events.map((e) => (
            <option key={e.value} value={e.value}>
              {e.label}
            </option>
          ))}
        </select>
        <Button type="button" variant="outline" size="sm" className="shrink-0" onClick={() => setCreating((v) => !v)}>
          <Plus className="size-4" /> {t("createNew")}
        </Button>
      </div>
      {creating ? (
        <div className="space-y-2 rounded-lg border p-2">
          <Label htmlFor="capture-event-name">{t("quickCreateTitle")}</Label>
          <Input id="capture-event-name" value={name} maxLength={200} onChange={(e) => setName(e.target.value)} />
          {error ? <p className="text-sm text-oboya-orange">{error}</p> : null}
          <Button type="button" size="sm" disabled={busy || !name.trim()} onClick={() => void create()}>
            {t("quickCreateTitle")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
