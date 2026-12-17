"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Check, ChevronDown, Globe2 } from "lucide-react";
import { hardNavigate } from "@/app/(auth)/_components/AuthCard";
import { ALL_COUNTRIES, type CrmCountry } from "@/lib/crm/countries";
import { cn } from "@/lib/utils";

/**
 * The country on screen, in the top bar. With one country it is only a label; with more it switches the
 * workspace (lists, pipeline, home numbers) and reloads the page on the new country.
 */
export function CountrySwitcher({ countries, active, viewAll = false }: { countries: CrmCountry[]; active: string; viewAll?: boolean }) {
  const t = useTranslations("countries");
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [filter, setFilter] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  const current = countries.find((c) => c.code === active);
  const needle = filter.trim().toLowerCase();
  const shown = needle ? countries.filter((c) => c.name.toLowerCase().includes(needle) || c.code.toLowerCase().includes(needle)) : countries;

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  async function choose(code: string) {
    if ((code === ALL_COUNTRIES && viewAll) || (code !== ALL_COUNTRIES && !viewAll && code === active)) {
      setOpen(false);
      return;
    }
    setBusy(true);
    setError(false);
    try {
      const res = await fetch("/api/crm/country", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code }),
      });
      if (!res.ok) throw new Error(String(res.status));
      // Back to the home of the new country: the record that was open may not exist there.
      hardNavigate("/dashboard");
    } catch {
      setBusy(false);
      setError(true);
    }
  }

  const label = (
    <>
      <Globe2 className="size-4 text-oboya-green" aria-hidden />
      <span className="max-w-28 truncate text-xs font-medium text-oboya-blue-dark">{viewAll ? t("allMine") : (current?.name ?? active)}</span>
    </>
  );

  if (countries.length <= 1) {
    return (
      <div className="hidden min-h-11 shrink-0 items-center gap-1.5 px-2 sm:flex" title={t("switcherLabel")}>
        {label}
      </div>
    );
  }

  return (
    <div ref={rootRef} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t("switch")}
        className={cn("flex min-h-11 items-center gap-1.5 rounded-lg px-2 hover:bg-muted", open && "bg-muted")}
      >
        {label}
        <ChevronDown className="size-3.5 text-muted-foreground" aria-hidden />
      </button>
      {open ? (
        <div
          role="menu"
          aria-label={t("switcherLabel")}
          className="absolute top-full right-0 z-50 mt-2 w-56 overflow-hidden rounded-xl border border-border/60 bg-white py-1 shadow-[var(--shadow-card)]"
        >
          <p className="px-3.5 pt-1.5 pb-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">{t("switcherLabel")}</p>
          {countries.length > 8 ? (
            <div className="px-3 pb-1.5">
              <input
                type="search"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder={t("search")}
                aria-label={t("search")}
                className="h-8 w-full rounded-md border border-border/70 px-2 text-xs outline-none focus:border-oboya-green"
              />
            </div>
          ) : null}
          <div className="max-h-80 overflow-y-auto">
          {!needle ? (
            <button
              type="button"
              role="menuitemradio"
              aria-checked={viewAll}
              disabled={busy}
              onClick={() => choose(ALL_COUNTRIES)}
              className={cn(
                "flex min-h-11 w-full items-center gap-2.5 px-3.5 py-2 text-left text-sm text-oboya-blue-dark transition-colors hover:bg-oboya-soft-white md:min-h-9",
                viewAll && "font-semibold text-oboya-green"
              )}
            >
              <span className="flex size-4 items-center justify-center" aria-hidden>
                {viewAll ? <Check className="size-4" /> : null}
              </span>
              <span className="flex-1">{t("allMine")}</span>
              <span className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">{countries.length}</span>
            </button>
          ) : null}
          {shown.map((c) => (
            <button
              key={c.code}
              type="button"
              role="menuitemradio"
              aria-checked={!viewAll && c.code === active}
              disabled={busy}
              onClick={() => choose(c.code)}
              className={cn(
                "flex min-h-11 w-full items-center gap-2.5 px-3.5 py-2 text-left text-sm text-oboya-blue-dark transition-colors hover:bg-oboya-soft-white md:min-h-9",
                !viewAll && c.code === active && "font-semibold text-oboya-green"
              )}
            >
              <span className="flex size-4 items-center justify-center" aria-hidden>
                {!viewAll && c.code === active ? <Check className="size-4" /> : null}
              </span>
              <span className="flex-1">{c.name}</span>
              <span className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">{c.code}</span>
            </button>
          ))}
          {needle && shown.length === 0 ? <p className="px-3.5 py-2 text-xs text-muted-foreground">{t("noMatch")}</p> : null}
          </div>
          {error ? (
            <p className="px-3.5 py-2 text-xs text-destructive" role="alert">
              {t("failed")}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}