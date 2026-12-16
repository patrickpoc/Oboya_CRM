"use client";

import { useTranslations } from "next-intl";
import { Label } from "@/components/ui/label";
import type { Option } from "@/lib/crm/objects/types";
import { NATIVE_SELECT } from "./AtlasCreateForm";
import { nominationApplies } from "./capture-logic";
import type { CaptureItem, Nomination } from "./types";

/** Owner: self, or another seller (a lead is created for them). Only for a new or ownerless account. */
export function OwnerNomination({ item, users, onChange }: { item: CaptureItem; users: Option[]; onChange: (n: Nomination) => void }) {
  const t = useTranslations("capture.owner");
  const { nominate } = item;
  const current = item.match?.accounts.find((a) => a.visible && a.id === item.account.id);

  if (item.account.mode === "none") return null;
  if (!nominationApplies(item)) {
    return (
      <section className="space-y-1 rounded-xl border bg-white p-4 text-sm">
        <h3 className="font-semibold text-oboya-blue-dark">{t("title")}</h3>
        <p className="text-muted-foreground">{t("notApplicable")}</p>
        {current?.ownerName ? <p>{t("currentOwner", { name: current.ownerName })}</p> : null}
      </section>
    );
  }

  return (
    <section className="space-y-2 rounded-xl border bg-white p-4 text-sm">
      <h3 className="font-semibold text-oboya-blue-dark">{t("title")}</h3>
      <Label className="flex items-center gap-2">
        <input type="radio" name={`owner-${item.id}`} checked={nominate.mode !== "user"} onChange={() => onChange({ mode: "self", userId: "" })} />
        {t("self")}
      </Label>
      <Label className="flex items-center gap-2">
        <input type="radio" name={`owner-${item.id}`} checked={nominate.mode === "user"} onChange={() => onChange({ mode: "user", userId: nominate.userId })} />
        {t("other")}
      </Label>
      {nominate.mode === "user" ? (
        <div className="space-y-1">
          <select aria-label={t("pickUser")} className={NATIVE_SELECT} value={nominate.userId} onChange={(e) => onChange({ mode: "user", userId: e.target.value })}>
            <option value="">{t("pickUser")}</option>
            {users.map((u) => (
              <option key={u.value} value={u.value}>
                {u.label}
              </option>
            ))}
          </select>
          <p className="text-xs text-muted-foreground">{t("leadExplanation")}</p>
        </div>
      ) : null}
    </section>
  );
}
