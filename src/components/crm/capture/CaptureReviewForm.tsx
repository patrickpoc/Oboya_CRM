"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { CAPTURE_FIELDS, type CaptureField } from "@/lib/crm/capture/contract";
import type { Option } from "@/lib/crm/objects/types";
import { cn } from "@/lib/utils";
import { AtlasMatchPanel } from "./AtlasMatchPanel";
import { applyMatchDefaults, blockedReason } from "./capture-logic";
import { CaptureResult } from "./CaptureResult";
import { CrmMatchPanel } from "./CrmMatchPanel";
import { OwnerNomination } from "./OwnerNomination";
import type { CaptureItem } from "./types";

const WIDE: CaptureField[] = ["street", "website"];

/** Always-editable review of one card, then Atlas, CRM match, owner and comment. Nothing is written until Save. */
export function CaptureReviewForm({
  item,
  atlasConfigured,
  users,
  update,
  onSave,
  onNext,
}: {
  item: CaptureItem;
  atlasConfigured: boolean;
  users: Option[];
  update: (fn: (item: CaptureItem) => CaptureItem) => void;
  onSave: () => void;
  onNext: (() => void) | null;
}) {
  const t = useTranslations("capture");
  const edit = (fn: (i: CaptureItem) => CaptureItem) => update((i) => (i.status === "ready" ? { ...fn(i), status: "review" } : fn(i)));
  const setField = (field: CaptureField, value: string) =>
    edit((i) => ({ ...i, fields: { ...i.fields, [field]: value }, low: i.low.filter((f) => f !== field) }));

  if (item.status === "saved") return <CaptureResult item={item} onNext={onNext} />;
  if (item.status === "pending" || item.status === "reading") {
    return <p className="rounded-xl border bg-white p-4 text-sm text-muted-foreground">{t("ocr.recognizing")}</p>;
  }

  const atlasResolved = !atlasConfigured || item.atlas.unavailable || item.atlas.choice !== "pending";
  const blocked = blockedReason(item, atlasConfigured);
  const saving = item.status === "saving";
  const noteTarget = item.contact.mode !== "none" ? "contact" : item.account.mode !== "none" ? "account" : "lead";

  return (
    <div className="space-y-4">
      {item.status === "error" && item.errorKey ? (
        <p role="alert" className="rounded-lg border border-oboya-orange/40 bg-oboya-orange/10 p-3 text-sm text-oboya-orange">
          {t.has(`commit.error.${item.errorKey}`) ? t(`commit.error.${item.errorKey}`) : t(`ocr.${item.errorKey}`)}
          {item.errorKey === "owner_taken" ? (
            <>
              {" "}
              <Link href="/accounts/pool" className="underline">
                {t("commit.accountPool")}
              </Link>
            </>
          ) : null}
        </p>
      ) : null}

      <section className="space-y-3 rounded-xl border bg-white p-4">
        <div className="grid gap-3 sm:grid-cols-2">
          {CAPTURE_FIELDS.map((field) => {
            const low = item.low.includes(field);
            return (
              <div key={field} className={cn("space-y-1", WIDE.includes(field) && "sm:col-span-2")}>
                <Label htmlFor={`f-${field}`}>
                  {t(`fields.${field}`)}
                  {low ? <span className="ml-1 text-xs text-oboya-orange">{t("fields.confidenceLow")}</span> : null}
                </Label>
                <Input
                  id={`f-${field}`}
                  value={item.fields[field]}
                  maxLength={field === "country" ? 2 : 200}
                  className={cn(low && "border-oboya-orange")}
                  onChange={(e) => setField(field, field === "country" ? e.target.value.toUpperCase() : e.target.value)}
                />
              </div>
            );
          })}
        </div>
        {item.rawText ? (
          <details className="text-sm">
            <summary className="cursor-pointer text-muted-foreground">{t("fields.rawText")}</summary>
            <Textarea readOnly rows={5} value={item.rawText} className="mt-2" />
          </details>
        ) : null}
      </section>

      <AtlasMatchPanel
        key={`atlas-${item.id}`}
        item={item}
        configured={atlasConfigured && /^[A-Za-z]{2}$/.test(item.fields.country.trim())}
        onChange={(atlas, extra) =>
          edit((i) => ({
            ...i,
            atlas,
            fields: extra?.registration && !i.fields.registration.trim() ? { ...i.fields, registration: extra.registration } : i.fields,
          }))
        }
      />

      <CrmMatchPanel
        key={`crm-${item.id}`}
        item={item}
        active={atlasResolved}
        onLoading={() => update((i) => ({ ...i, matchState: "loading" }))}
        onResult={(match) => update((i) => applyMatchDefaults(i, match))}
        onError={() => update((i) => ({ ...i, matchState: "error", match: null }))}
        onItem={(patch) => edit((i) => ({ ...i, ...patch }))}
      />

      <OwnerNomination item={item} users={users} onChange={(nominate) => edit((i) => ({ ...i, nominate }))} />

      <section className="space-y-1 rounded-xl border bg-white p-4">
        <Label htmlFor="capture-comment">{t("comment.label")}</Label>
        <Textarea
          id="capture-comment"
          rows={3}
          maxLength={5000}
          value={item.comment}
          placeholder={t("comment.placeholder")}
          onChange={(e) => edit((i) => ({ ...i, comment: e.target.value }))}
        />
        {item.comment.trim() ? <p className="text-xs text-muted-foreground">{t(`comment.target.${noteTarget}`)}</p> : null}
      </section>

      {blocked ? <p className="text-sm text-muted-foreground">{t(`review.blocked.${blocked}`)}</p> : null}
      <div className="flex flex-wrap gap-2">
        <Button type="button" disabled={!!blocked || saving} onClick={onSave}>
          {saving ? t("commit.saving") : t("commit.save")}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={!!blocked || saving || item.status === "ready"}
          onClick={() => update((i) => ({ ...i, status: "ready" }))}
        >
          {t("queue.status.ready")}
        </Button>
      </div>
    </div>
  );
}
