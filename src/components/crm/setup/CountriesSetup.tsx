"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Plus } from "lucide-react";
import { toast } from "sonner";
import { useCrm } from "@/contexts/CrmContext";
import { CrmPageHeader } from "@/components/crm/layout/CrmPageHeader";
import { StatusPill } from "@/components/crm/common/StatusPill";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import type { SetupCountry, SetupCountryUser } from "@/lib/crm/setup/countries";
import { countryName } from "@/components/crm/automation/shared";
import { apiFetch, selectClass, useErrorMessage, useSetupData } from "./shared";

/**
 * Setup -> Countries: the countries the CRM runs in and who works in which. Each country is its own workspace
 * (accounts, leads, pipeline, companies); a person sees only the countries ticked here, super admins see all.
 */
export function CountriesSetup() {
  const t = useTranslations("countries.setup");
  const locale = useLocale();
  // the name in the language of the screen; the stored name is only the fallback (some rows hold the bare code as their name)
  const label = (c: { code: string; name: string }) => countryName(c.code, locale, c.name);
  const errorMessage = useErrorMessage();
  const { user: me } = useCrm();
  const canWrite = me.role === "super_admin";
  const { data, error, loading, reload } = useSetupData<{ countries: SetupCountry[]; users: SetupCountryUser[] }>("/api/crm/countries");
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState<string | null>(null);

  const run = async (key: string, action: () => Promise<unknown>, ok: string) => {
    setBusy(key);
    try {
      await action();
      toast.success(ok);
      await reload();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const addCountry = () =>
    run("add", () => apiFetch("/api/crm/countries", { method: "POST", body: JSON.stringify({ code: code.trim(), name: name.trim() }) }), t("created")).then(() => {
      setCode("");
      setName("");
    });

  const toggleActive = (c: SetupCountry) =>
    run(`active-${c.code}`, () => apiFetch(`/api/crm/countries/${c.code}`, { method: "PATCH", body: JSON.stringify({ active: !c.active }) }), c.active ? t("closed") : t("opened"));

  const saveAccess = (u: SetupCountryUser, countries: string[], defaultCode: string | null) =>
    run(
      `user-${u.id}`,
      () =>
        apiFetch(`/api/crm/country-access/${u.id}`, {
          method: "PUT",
          body: JSON.stringify({ countries, defaultCode: defaultCode && countries.includes(defaultCode) ? defaultCode : (countries.length === 1 ? countries[0] : null) }),
        }),
      t("saved")
    );

  const countries = data?.countries ?? [];
  const open = countries.filter((c) => c.active);

  return (
    <>
      <CrmPageHeader title={t("title")} description={t("description")} />
      {error && !data ? <p className="text-sm text-destructive">{errorMessage(error)}</p> : null}
      {loading && !data ? <p className="text-sm text-muted-foreground">…</p> : null}

      {data ? (
        <div className="space-y-8">
          <section aria-labelledby="countries-h" className="space-y-3">
            <h2 id="countries-h" className="font-display text-base font-semibold text-oboya-blue-dark">{t("countries")}</h2>
            <div className="overflow-x-auto rounded-xl border border-border/60 bg-white">
              <table className="w-full text-sm">
                <thead className="bg-oboya-soft-white text-left text-xs text-muted-foreground">
                  <tr>
                    <th className="px-4 py-2 font-medium">{t("code")}</th>
                    <th className="px-4 py-2 font-medium">{t("name")}</th>
                    <th className="px-4 py-2 font-medium">{t("status")}</th>
                    <th className="px-4 py-2 font-medium">{t("people")}</th>
                  </tr>
                </thead>
                <tbody>
                  {countries.map((c) => (
                    <tr key={c.code} className="border-t border-border/60">
                      <td className="px-4 py-2 font-mono text-xs">{c.code}</td>
                      <td className="px-4 py-2 font-medium">{label(c)}</td>
                      <td className="px-4 py-2">
                        <span className="inline-flex items-center gap-2">
                          <Switch
                            checked={c.active}
                            disabled={!canWrite || busy === `active-${c.code}`}
                            onCheckedChange={() => void toggleActive(c)}
                            aria-label={t("openCountry", { name: label(c) })}
                          />
                          <StatusPill tone={c.active ? "success" : "muted"}>{c.active ? t("open") : t("closedLabel")}</StatusPill>
                        </span>
                      </td>
                      <td className="px-4 py-2 text-muted-foreground">
                        {data.users.filter((u) => u.allCountries || u.countries.includes(c.code)).length}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {canWrite ? (
              <div className="flex flex-wrap items-end gap-2">
                <label className="text-xs text-muted-foreground">
                  {t("code")}
                  <Input className="mt-1 w-20 uppercase" maxLength={2} value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} />
                </label>
                <label className="text-xs text-muted-foreground">
                  {t("name")}
                  <Input className="mt-1 w-56" value={name} onChange={(e) => setName(e.target.value)} />
                </label>
                <Button
                  className="gap-1.5 rounded-full bg-oboya-green text-white hover:bg-oboya-green/90"
                  disabled={busy === "add" || !/^[A-Z]{2}$/.test(code) || !name.trim()}
                  onClick={() => void addCountry()}
                >
                  <Plus className="size-4" />
                  {t("add")}
                </Button>
              </div>
            ) : null}
            <p className="text-xs text-muted-foreground">{t("closedHint")}</p>
          </section>

          <section aria-labelledby="access-h" className="space-y-3">
            <h2 id="access-h" className="font-display text-base font-semibold text-oboya-blue-dark">{t("access")}</h2>
            <p className="text-xs text-muted-foreground">{t("accessHint")}</p>
            <div className="overflow-x-auto rounded-xl border border-border/60 bg-white">
              <table className="w-full text-sm">
                <thead className="bg-oboya-soft-white text-left text-xs text-muted-foreground">
                  <tr>
                    <th className="sticky left-0 z-10 bg-oboya-soft-white px-4 py-2 font-medium">{t("person")}</th>
                    <th className="px-4 py-2 font-medium">{t("role")}</th>
                    {open.map((c) => (
                      <th key={c.code} className="px-3 py-2 text-center font-medium">{c.code}</th>
                    ))}
                    <th className="px-4 py-2 font-medium">{t("default")}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.users.map((u) => (
                    <tr key={u.id} className={`border-t border-border/60 ${u.status === "active" ? "" : "opacity-60"}`}>
                      <td className="sticky left-0 z-10 bg-white px-4 py-2">
                        <span className="block font-medium">{u.fullName || u.email}</span>
                        <span className="block text-xs text-muted-foreground">{u.email}</span>
                        {canWrite && !u.allCountries ? (
                          <span className="mt-1 flex gap-2 text-[11px]">
                            <button
                              type="button"
                              className="text-oboya-blue-light hover:underline disabled:opacity-50"
                              disabled={busy === `user-${u.id}`}
                              onClick={() => void saveAccess(u, open.map((c) => c.code), u.defaultCode)}
                            >
                              {t("selectAll")}
                            </button>
                            <button
                              type="button"
                              className="text-oboya-blue-light hover:underline disabled:opacity-50"
                              disabled={busy === `user-${u.id}` || u.countries.length === 0}
                              onClick={() => void saveAccess(u, [], null)}
                            >
                              {t("selectNone")}
                            </button>
                          </span>
                        ) : null}
                      </td>
                      <td className="px-4 py-2 text-muted-foreground">{u.roleLabel}</td>
                      {u.allCountries ? (
                        <td colSpan={open.length + 1} className="px-3 py-2 text-xs text-oboya-green">{t("allCountries")}</td>
                      ) : (
                        <>
                          {open.map((c) => {
                            const has = u.countries.includes(c.code);
                            return (
                              <td key={c.code} className="px-3 py-2 text-center">
                                <input
                                  type="checkbox"
                                  className="size-4 accent-oboya-green"
                                  checked={has}
                                  disabled={!canWrite || busy === `user-${u.id}`}
                                  aria-label={t("accessFor", { person: u.fullName || u.email, country: label(c) })}
                                  onChange={() =>
                                    void saveAccess(u, has ? u.countries.filter((x) => x !== c.code) : [...u.countries, c.code], u.defaultCode)
                                  }
                                />
                              </td>
                            );
                          })}
                          <td className="px-4 py-2">
                            <select
                              className={selectClass}
                              value={u.defaultCode ?? ""}
                              disabled={!canWrite || u.countries.length === 0 || busy === `user-${u.id}`}
                              aria-label={t("defaultFor", { person: u.fullName || u.email })}
                              onChange={(e) => void saveAccess(u, u.countries, e.target.value || null)}
                            >
                              <option value="">—</option>
                              {u.countries.map((cc) => (
                                <option key={cc} value={cc}>{cc}</option>
                              ))}
                            </select>
                          </td>
                        </>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      ) : null}
    </>
  );
}