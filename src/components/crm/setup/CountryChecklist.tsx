"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import type { CrmCountry } from "@/lib/crm/countries";
import { selectClass } from "./shared";

/**
 * Which countries a person works in (and the one they open first). Used where a person is registered:
 * the countries ticked here decide which accounts, leads and pipelines they can open.
 */
export function CountryChecklist({
  countries,
  value,
  defaultCode,
  onChange,
  idPrefix,
}: {
  countries: CrmCountry[];
  value: string[];
  defaultCode: string;
  onChange: (value: string[], defaultCode: string) => void;
  idPrefix: string;
}) {
  const t = useTranslations("countries.picker");
  const [filter, setFilter] = useState("");
  const needle = filter.trim().toLowerCase();
  const shown = needle ? countries.filter((c) => c.name.toLowerCase().includes(needle) || c.code.toLowerCase().includes(needle)) : countries;

  const set = (next: string[]) => {
    const def = next.includes(defaultCode) ? defaultCode : (next[0] ?? "");
    onChange(next, def);
  };
  const toggle = (code: string) => set(value.includes(code) ? value.filter((c) => c !== code) : [...value, code]);

  return (
    <fieldset className="space-y-2 rounded-lg border border-border/60 p-3">
      <legend className="px-1 text-sm font-semibold text-oboya-blue-dark">{t("title")}</legend>
      <p className="text-xs text-muted-foreground">{t("hint")}</p>
      <div className="flex flex-wrap items-center gap-2">
        {countries.length > 8 ? (
          <input
            type="search"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder={t("search")}
            aria-label={t("search")}
            className="h-8 min-w-40 flex-1 rounded-md border border-border/70 px-2 text-xs outline-none focus:border-oboya-green"
          />
        ) : null}
        <button type="button" className="text-xs text-oboya-blue-light hover:underline" onClick={() => set(countries.map((c) => c.code))}>
          {t("all")}
        </button>
        <button type="button" className="text-xs text-oboya-blue-light hover:underline" onClick={() => set([])}>
          {t("none")}
        </button>
      </div>
      <div className="grid max-h-48 grid-cols-1 gap-x-4 gap-y-1 overflow-y-auto sm:grid-cols-2">
        {shown.map((c) => (
          <label key={c.code} className="flex min-h-8 items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="size-4 accent-oboya-green"
              checked={value.includes(c.code)}
              onChange={() => toggle(c.code)}
              id={`${idPrefix}-${c.code}`}
            />
            <span className="flex-1 truncate">{c.name}</span>
            <span className="text-[10px] uppercase tracking-wide text-muted-foreground">{c.code}</span>
          </label>
        ))}
      </div>
      {value.length > 1 ? (
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          {t("default")}
          <select className={selectClass} value={defaultCode} onChange={(e) => onChange(value, e.target.value)} aria-label={t("default")}>
            {value.map((code) => (
              <option key={code} value={code}>
                {countries.find((c) => c.code === code)?.name ?? code}
              </option>
            ))}
          </select>
        </label>
      ) : null}
    </fieldset>
  );
}