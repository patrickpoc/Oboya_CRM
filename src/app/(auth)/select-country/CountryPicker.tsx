"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Globe2, LogOut } from "lucide-react";
import { hardNavigate } from "@/app/(auth)/_components/AuthCard";
import type { CrmCountry } from "@/lib/crm/countries";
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
      {countries.map((c) => (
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