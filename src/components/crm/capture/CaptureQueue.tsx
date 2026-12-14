"use client";

import { X } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { CaptureItem, ItemStatus } from "./types";

const TONE: Record<ItemStatus, string> = {
  pending: "bg-oboya-soft-white text-oboya-blue-dark",
  reading: "bg-oboya-soft-white text-oboya-blue",
  review: "bg-oboya-yellow-light/50 text-oboya-blue-dark",
  ready: "bg-oboya-blue-light/20 text-oboya-blue",
  saving: "bg-oboya-soft-white text-oboya-blue",
  saved: "bg-oboya-green-light/30 text-oboya-green",
  error: "bg-oboya-orange/10 text-oboya-orange",
};

export function CaptureQueue({
  items,
  selectedId,
  readyCount,
  saving,
  onSelect,
  onRemove,
  onSaveAll,
}: {
  items: CaptureItem[];
  selectedId: string;
  readyCount: number;
  saving: boolean;
  onSelect: (id: string) => void;
  onRemove: (id: string) => void;
  onSaveAll: () => void;
}) {
  const t = useTranslations("capture.queue");
  return (
    <div className="space-y-2 rounded-xl border bg-white p-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-oboya-blue-dark">
          {t("title")} <span className="font-normal text-muted-foreground">({t("count", { count: items.length })})</span>
        </h2>
        {items.length > 1 ? (
          <Button type="button" size="sm" disabled={saving || readyCount === 0} onClick={onSaveAll}>
            {t("saveAllReady")} ({readyCount})
          </Button>
        ) : null}
      </div>
      <ul className="space-y-1">
        {items.map((item) => (
          <li key={item.id} className={cn("flex items-center gap-2 rounded-lg border px-2 py-1.5", item.id === selectedId && "border-oboya-blue")}>
            <button type="button" className="min-w-0 flex-1 text-left text-sm" onClick={() => onSelect(item.id)}>
              <span className="block truncate text-oboya-blue-dark">{item.fields.company || item.fields.lastName || item.label}</span>
            </button>
            <span className={cn("shrink-0 rounded-full px-2 py-0.5 text-xs", TONE[item.status])}>{t(`status.${item.status}`)}</span>
            <Button type="button" variant="ghost" size="icon-sm" aria-label={t("remove")} disabled={item.status === "saving"} onClick={() => onRemove(item.id)}>
              <X className="size-4" />
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}
