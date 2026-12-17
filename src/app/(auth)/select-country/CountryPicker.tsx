"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Globe2, LogOut } from "lucide-react";
import { hardNavigate } from "@/app/(auth)/_components/AuthCard";
import { ALL_COUNTRIES, type CrmCountry } from "@/lib/crm/countries";
import { cn } from "@/lib/utils";

export function CountryPicker({
  countries,
  current,
  defaultCode,
  name,
}: {
  countries: CrmCountry[];
  current: string | null;
  defaultCode: string | null;
  name: string;
}) {
  const t = useTranslations("countries");
  const shell = useTranslations("shell");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const [filter, setFilter] = useState("");
  const needle = filter.trim().toLowerCase();
  const shown = needle ? countries.filter((c) => c.name.toLowerCase().includes(needle) || c.code.toLowerCase().includes(needle)) : countries;

  async function choose(code: string) {
    setBusy(code);
    setError(false);
    try {
      const res = await fetch("/api/crm/country", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code }),
      });
      if (!res.ok) throw new Error(String(res.status));
      hardNavigate("/dashboard");
    } catch {
      setBusy(null);
      setError(true);
    }
  }

  return (
    <div className="mt-5 space-y-3">
      <p className="text-xs text-muted-foreground">{name}</p>
      {countries.length > 8 ? (
        <input
          type="search"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder={t("search")}
          aria-label={t("search")}
          className="h-10 w-full rounded-lg border border-border/70 px-3 text-sm outline-none focus:border-oboya-green"
        />
      ) : null}
      <div className="max-h-[50vh] space-y-3 overflow-y-auto pr-1">
      {countries.length > 1 && !needle ? (
        <button
          type="button"
          onClick={() => choose(ALL_COUNTRIES)}
          disabled={busy !== null}
          className="flex min-h-14 w-full items-center gap-3 rounded-xl border border-oboya-green/50 bg-oboya-soft-white px-4 py-3 text-left transition-colors hover:border-oboya-green disabled:opacity-60"
        >
          <Globe2 className="size-5 shrink-0 text-oboya-green" aria-hidden />
          <span className="flex-1">
            <span className="block text-sm font-semibold text-oboya-blue-dark">{t("allMine")}</span>
            <span className="block text-[11px] text-muted-foreground">{t("allMineHelp", { count: countries.length })}</span>
          </span>
          {busy === ALL_COUNTRIES ? <span className="text-xs text-muted-foreground">{shell("loading")}</span> : null}
        </button>
      ) : null}
      {shown.map((c) => (
        <button
          key={c.code}
          type="button"
          onClick={() => choose(c.code)}
          disabled={busy !== null}
          className={cn(
            "flex min-h-14 w-full items-center gap-3 rounded-xl border border-border/60 px-4 py-3 text-left transition-colors",
            "hover:border-oboya-green hover:bg-oboya-soft-white disabled:opacity-60",
            (c.code === current || (!current && c.code === defaultCode)) && "border-oboya-green bg-oboya-soft-white"
          )}
        >
          <Globe2 className="size-5 shrink-0 text-oboya-green" aria-hidden />
          <span className="flex-1">
            <span className="block text-sm font-semibold text-oboya-blue-dark">{c.name}</span>
            <span className="block text-[11px] uppercase tracking-wide text-muted-foreground">{c.code}</span>
          </span>
          {c.code === defaultCode ? (
            <span className="rounded-full bg-oboya-green/10 px-2 py-0.5 text-[10px] font-semibold text-oboya-green">{t("yourDefault")}</span>
          ) : null}
          {busy === c.code ? <span className="text-xs text-muted-foreground">{shell("loading")}</span> : null}
        </button>
      ))}
      {needle && shown.length === 0 ? <p className="text-sm text-muted-foreground">{t("noMatch")}</p> : null}
      </div>
      {error ? (
        <p className="text-sm text-destructive" role="alert">
          {t("failed")}
        </p>
      ) : null}
      <button
        type="button"
        onClick={() => hardNavigate("/api/auth/casdoor/logout")}
        className="mt-2 flex min-h-11 items-center gap-2 text-sm text-muted-foreground hover:text-foreground"
      >
        <LogOut className="size-4" aria-hidden />
        {shell("signOut")}
      </button>
    </div>
  );
}