"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { Button, buttonVariants } from "@/components/ui/button";
import type { CaptureItem } from "./types";

export function CaptureResult({ item, onNext }: { item: CaptureItem; onNext: (() => void) | null }) {
  const t = useTranslations("capture.commit");
  const r = item.result;
  if (!r) return null;
  const links: Array<[string, string]> = [];
  if (r.accountId) links.push([t("openAccount"), `/accounts/${r.accountId}`]);
  if (r.contactId) links.push([t("openContact"), `/contacts/${r.contactId}`]);
  if (r.leadId) links.push([t("openLead"), `/leads/${r.leadId}`]);
  if (item.resultEventId) links.push([t("openEvent"), `/events/${item.resultEventId}`]);
  return (
    <div className="space-y-3 rounded-xl border border-oboya-green/40 bg-oboya-green-light/20 p-4 text-sm">
      <p className="font-medium text-oboya-green">{t("saved")}</p>
      <div className="flex flex-wrap gap-2">
        {links.map(([label, href]) => (
          <Link key={href} href={href} className={buttonVariants({ variant: "outline", size: "sm" })}>
            {label}
          </Link>
        ))}
        {onNext ? (
          <Button size="sm" onClick={onNext}>
            {t("nextCard")}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
