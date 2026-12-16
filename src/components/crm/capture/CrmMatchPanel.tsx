"use client";

import { useEffect, useRef } from "react";
import { useTranslations } from "next-intl";
import type { CaptureAccountMatch, CaptureMatchResponse } from "@/lib/crm/capture/contract";
import { cn } from "@/lib/utils";
import { captureMatchApi } from "./capture-api";
import type { CaptureItem } from "./types";

function Choice({ selected, disabled, onClick, children }: { selected: boolean; disabled?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "flex w-full items-start gap-2 rounded-lg border p-2 text-left text-sm disabled:opacity-50",
        selected ? "border-oboya-blue bg-oboya-soft-white" : "hover:bg-oboya-soft-white",
      )}
    >
      <span className={cn("mt-1 size-3 shrink-0 rounded-full border", selected ? "border-oboya-blue bg-oboya-blue" : "border-muted-foreground")} />
      <span className="min-w-0 flex-1">{children}</span>
    </button>
  );
}

/** CRM step: duplicate check (cross-scope, name/city/owner only for hidden rows), then create new or use existing. */
export function CrmMatchPanel({
  item,
  active,
  onLoading,
  onResult,
  onError,
  onItem,
}: {
  item: CaptureItem;
  /** Atlas is decided (or not applicable), so the match can run. */
  active: boolean;
  onLoading: () => void;
  onResult: (match: CaptureMatchResponse) => void;
  onError: () => void;
  onItem: (patch: Partial<Pick<CaptureItem, "account" | "contact">>) => void;
}) {
  const t = useTranslations("capture.crm");
  const { fields, atlas, account, contact, match } = item;
  const seq = useRef(0);
  const tax = atlas.ref?.registration ?? fields.registration;
  const domain = atlas.ref?.website ?? fields.website;
  const nameForMatch = fields.company.trim() || fields.email.split("@")[1]?.trim() || fields.lastName.trim();
  const deps = [
    active,
    nameForMatch,
    fields.city,
    domain,
    tax,
    atlas.ref?.atlasRef,
    fields.firstName,
    fields.lastName,
    fields.email,
    fields.phone,
    fields.mobile,
    fields.country,
  ].join("\u0001");

  useEffect(() => {
    if (!active) return;
    if (!nameForMatch || !/^[A-Za-z]{2}$/.test(fields.country.trim())) {
      seq.current++;
      onResult({ accounts: [], contacts: [] }); // nothing to look up yet; the form reports what is missing
      return;
    }
    const mine = ++seq.current;
    onLoading();
    const timer = setTimeout(() => {
      const v = (s: string) => s.trim() || undefined;
      captureMatchApi({
        country: fields.country.trim().toUpperCase(),
        company: { name: nameForMatch, city: v(fields.city), website: v(domain ?? ""), registration: v(tax ?? ""), atlasRef: atlas.ref?.atlasRef },
        contact: { firstName: v(fields.firstName), lastName: v(fields.lastName), email: v(fields.email), phone: v(fields.phone), mobile: v(fields.mobile) },
      })
        .then((res) => mine === seq.current && onResult(res))
        .catch(() => mine === seq.current && onError());
    }, 600);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deps]);

  const owner = (m: CaptureAccountMatch) => (m.unowned ? t("unowned") : m.ownerName ? t("ownedBy", { name: m.ownerName }) : "");
  const line = (m: CaptureAccountMatch) => (
    <>
      <span className="font-medium text-oboya-blue-dark">{m.visible ? m.name : t("hiddenRecord")}</span>
      <span className="block text-xs text-muted-foreground">
        {[m.visible ? null : m.name, m.city, m.country, owner(m)].filter(Boolean).join(" · ")}
      </span>
    </>
  );

  const accounts = match?.accounts ?? [];
  const contacts = match?.contacts ?? [];
  const exactAccount = accounts.some((a) => a.match === "exact");
  const exactContact = contacts.some((c) => c.match === "exact");

  return (
    <section className="space-y-4 rounded-xl border bg-white p-4">
      <h3 className="text-sm font-semibold text-oboya-blue-dark">{t("title")}</h3>
      {!active || item.matchState === "loading" ? <p className="text-sm text-muted-foreground">{t("searching")}</p> : null}
      {item.matchState === "done" && !accounts.length && !contacts.length ? <p className="text-sm text-muted-foreground">{t("noMatches")}</p> : null}

      <div role="radiogroup" aria-label={t("accountMatches")} className="space-y-2">
        <h4 className="text-xs font-medium uppercase text-muted-foreground">{t("accountMatches")}</h4>
        {accounts.map((m, i) =>
          m.visible && m.id ? (
            <Choice key={m.id} selected={account.mode === "existing" && account.id === m.id} onClick={() => onItem({ account: { mode: "existing", id: m.id!, confirmSimilar: false } })}>
              {line(m)}
              <span className="text-xs text-oboya-blue">{t("useExisting")}</span>
            </Choice>
          ) : (
            <div key={i} className="rounded-lg border border-dashed p-2 text-sm">
              {line(m)}
            </div>
          ),
        )}
        <Choice selected={account.mode === "new"} disabled={exactAccount || !fields.company.trim()} onClick={() => onItem({ account: { mode: "new", id: "", confirmSimilar: false } })}>
          {t("createNew")}
        </Choice>
        <Choice selected={account.mode === "none"} onClick={() => onItem({ account: { mode: "none", id: "", confirmSimilar: false } })}>
          {t("noAccount")}
        </Choice>
        {exactAccount ? <p className="text-xs text-oboya-orange">{t("exactBlocks")}</p> : null}
        {account.mode === "new" && accounts.length > 0 && !exactAccount ? (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={account.confirmSimilar} onChange={(e) => onItem({ account: { ...account, confirmSimilar: e.target.checked } })} />
            {t("confirmSimilar")}
          </label>
        ) : null}
      </div>

      <div role="radiogroup" aria-label={t("contactMatches")} className="space-y-2">
        <h4 className="text-xs font-medium uppercase text-muted-foreground">{t("contactMatches")}</h4>
        {contacts.map((m, i) =>
          m.visible && m.id ? (
            <Choice key={m.id} selected={contact.mode === "existing" && contact.id === m.id} onClick={() => onItem({ contact: { mode: "existing", id: m.id! } })}>
              {line(m)}
              <span className="text-xs text-oboya-blue">{t("addNoteOnly")}</span>
            </Choice>
          ) : (
            <div key={i} className="rounded-lg border border-dashed p-2 text-sm">
              {line(m)}
            </div>
          ),
        )}
        <Choice selected={contact.mode === "new"} disabled={exactContact || !fields.lastName.trim()} onClick={() => onItem({ contact: { mode: "new", id: "" } })}>
          {t("createNew")}
        </Choice>
        <Choice selected={contact.mode === "none"} onClick={() => onItem({ contact: { mode: "none", id: "" } })}>
          {t("noContact")}
        </Choice>
        {exactContact ? <p className="text-xs text-oboya-orange">{t("exactBlocks")}</p> : null}
      </div>
    </section>
  );
}
