"use client";

import { useEffect, useState } from "react";
import { Plus, X } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CAMPAIGN_PRODUCTS_MAX } from "@/lib/crm/campaigns/contract";
import type { CampaignProduct } from "@/lib/crm/campaigns/products";
import { localized } from "@/lib/crm/products/format";
import { searchProducts } from "./campaigns-api";

/** Product cards appended to the mail. Catalog = active products preloaded by the page. */
export function ProductPicker({
  known,
  onKnown,
  value,
  onChange,
  readOnly,
}: {
  known: CampaignProduct[];
  onKnown: (p: CampaignProduct) => void;
  value: string[];
  onChange: (next: string[]) => void;
  readOnly: boolean;
}) {
  const t = useTranslations("campaigns.products");
  const locale = useLocale();
  const [q, setQ] = useState("");
  const [results, setResults] = useState<CampaignProduct[]>([]);
  const byId = new Map(known.map((p) => [p.id, p]));
  const nameOf = (p: CampaignProduct) => localized(p.name, locale, p.sku ?? p.id);

  useEffect(() => {
    if (readOnly) return;
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      searchProducts(q.trim(), ctrl.signal)
        .then(setResults)
        .catch(() => undefined);
    }, 300);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [q, readOnly]);
  const matches = results.filter((p) => !value.includes(p.id)).slice(0, 8);

  return (
    <div className="space-y-3">
      {value.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t("empty")}</p>
      ) : (
        <ul className="space-y-1.5">
          {value.map((id) => {
            const p = byId.get(id);
            return (
              <li key={id} className="flex items-center justify-between gap-2 rounded-lg border border-border/60 bg-white px-3 py-2 text-sm">
                <span className="min-w-0 truncate text-oboya-blue-dark">
                  {p ? nameOf(p) : id}
                  {p?.sku ? <span className="ml-2 text-xs text-muted-foreground">{p.sku}</span> : null}
                  {!p ? <span className="ml-2 text-xs text-oboya-orange">{t("inactive")}</span> : null}
                </span>
                {!readOnly ? (
                  <Button type="button" variant="ghost" size="icon-sm" aria-label={t("remove")} onClick={() => onChange(value.filter((v) => v !== id))}>
                    <X />
                  </Button>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      {!readOnly && value.length < CAMPAIGN_PRODUCTS_MAX ? (
        <div className="space-y-2">
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("search")} aria-label={t("search")} className="h-9" />
          {matches.length === 0 ? (
            <p className="text-xs text-muted-foreground">{t("none")}</p>
          ) : (
            <ul className="space-y-1">
              {matches.map((p) => (
                <li key={p.id}>
                  <button
                    type="button"
                    onClick={() => {
                      onKnown(p);
                      onChange([...value, p.id]);
                    }}
                    className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-oboya-blue-dark hover:bg-oboya-soft-white"
                  >
                    <Plus className="size-3.5 shrink-0 text-oboya-blue" />
                    <span className="min-w-0 truncate">{nameOf(p)}</span>
                    {p.sku ? <span className="ml-auto shrink-0 text-xs text-muted-foreground">{p.sku}</span> : null}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </div>
  );
}
