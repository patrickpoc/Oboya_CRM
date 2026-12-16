"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CAMPAIGN_AUDIENCE_MAX, CAMPAIGN_LOCALES, type AudiencePreview, type CampaignSegment } from "@/lib/crm/campaigns/contract";
import type { Option } from "@/lib/crm/objects/types";
import { cn } from "@/lib/utils";
import { previewAudience } from "./campaigns-api";

type ListKey = "segments" | "industries" | "accountTypes" | "productInterests" | "locales";

function ChipFilter({
  label,
  options,
  value,
  onChange,
  disabled,
}: {
  label: string;
  options: Option[];
  value: string[];
  onChange: (next: string[]) => void;
  disabled: boolean;
}) {
  const t = useTranslations("campaigns.segment");
  return (
    <fieldset className="min-w-0">
      <legend className="mb-1.5 text-xs font-medium text-oboya-blue-dark">
        {label}
        {value.length === 0 ? <span className="ml-1.5 font-normal text-muted-foreground">({t("any")})</span> : null}
      </legend>
      <div className="flex flex-wrap gap-1.5">
        {options.map((o) => {
          const on = value.includes(o.value);
          return (
            <button
              key={o.value}
              type="button"
              aria-pressed={on}
              disabled={disabled}
              onClick={() => onChange(on ? value.filter((v) => v !== o.value) : [...value, o.value])}
              className={cn(
                "rounded-full border px-2.5 py-1 text-xs transition-colors disabled:opacity-60",
                on
                  ? "border-oboya-blue bg-oboya-blue text-white"
                  : "border-border/70 bg-white text-oboya-blue-dark hover:border-oboya-blue/50",
              )}
            >
              {o.label}
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}

/** Filters (OR within, AND across) plus the live audience preview. */
export function SegmentBuilder({
  segment,
  onChange,
  options,
  audience,
  readOnly,
}: {
  segment: CampaignSegment;
  onChange: (next: CampaignSegment) => void;
  options: { segment: Option[]; industry: Option[]; productInterest: Option[]; accountType: Option[]; locale: Option[] };
  readOnly: boolean;
  audience: AudienceState;
}) {
  const t = useTranslations("campaigns");
  const [countries, setCountries] = useState((segment.countries ?? []).join(", "));
  const set = (key: ListKey) => (next: string[]) => onChange({ ...segment, [key]: next });
  const pick = (key: ListKey) => (segment[key] as string[] | undefined) ?? [];
  const isEmpty = Object.values(segment).every((v) => !v || v.length === 0);

  const onCountries = (text: string) => {
    setCountries(text);
    const codes = text
      .split(/[\s,;]+/)
      .map((c) => c.trim().toUpperCase())
      .filter((c) => /^[A-Z]{2}$/.test(c));
    onChange({ ...segment, countries: [...new Set(codes)] });
  };

  return (
    <div className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block text-xs font-medium text-oboya-blue-dark sm:col-span-2">
          {t("segment.countries")}
          <Input
            className="mt-1.5 h-9 font-normal"
            value={countries}
            disabled={readOnly}
            placeholder="BR, MX, DE"
            onChange={(e) => onCountries(e.target.value)}
          />
        </label>
        <ChipFilter label={t("segment.clientCategories")} options={options.segment} value={pick("segments")} onChange={set("segments")} disabled={readOnly} />
        <ChipFilter label={t("segment.industries")} options={options.industry} value={pick("industries")} onChange={set("industries")} disabled={readOnly} />
        <ChipFilter label={t("segment.accountTypes")} options={options.accountType} value={pick("accountTypes")} onChange={set("accountTypes")} disabled={readOnly} />
        <ChipFilter label={t("segment.productInterests")} options={options.productInterest} value={pick("productInterests")} onChange={set("productInterests")} disabled={readOnly} />
        <ChipFilter label={t("segment.languages")} options={options.locale} value={pick("locales")} onChange={set("locales")} disabled={readOnly} />
      </div>
      {!readOnly && !isEmpty ? (
        <Button
          variant="ghost"
          size="sm"
          type="button"
          onClick={() => {
            setCountries("");
            onChange({});
          }}
        >
          {t("segment.clear")}
        </Button>
      ) : null}
      <p className="text-xs text-muted-foreground">{t("segment.visibilityHint")}</p>
      <AudienceCard {...audience} />
    </div>
  );
}

export type AudienceState = { data: AudiencePreview | null; loading: boolean; failed: boolean };

export function useAudiencePreview(segment: CampaignSegment) {
  const [state, setState] = useState<AudienceState>({ data: null, loading: true, failed: false });
  const key = JSON.stringify(segment);
  useEffect(() => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      setState((s) => ({ ...s, loading: true, failed: false }));
      previewAudience(JSON.parse(key) as CampaignSegment, ctrl.signal)
        .then((data) => setState({ data, loading: false, failed: false }))
        .catch((e: unknown) => {
          if ((e as { name?: string })?.name === "AbortError") return;
          setState({ data: null, loading: false, failed: true });
        });
    }, 400);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [key]);
  return state;
}

function AudienceCard({ data, loading, failed }: AudienceState) {
  const t = useTranslations("campaigns");
  return (
    <div className="rounded-lg border border-border/60 bg-oboya-soft-white/60 p-3 text-sm" aria-live="polite" data-testid="audience-preview">
      <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{t("audience.title")}</p>
      {failed ? (
        <p className="mt-1 text-oboya-orange">{t("audience.failed")}</p>
      ) : !data ? (
        <p className="mt-1 text-muted-foreground">{t("audience.loading")}</p>
      ) : (
        <div className={cn("mt-1 space-y-2", loading && "opacity-60")}>
          <p className="text-lg font-semibold text-oboya-blue-dark" data-testid="audience-count">
            {t("audience.count", { count: data.total })}
          </p>
          {data.total === 0 ? <p className="text-xs text-muted-foreground">{t("audience.empty")}</p> : null}
          {data.total > CAMPAIGN_AUDIENCE_MAX ? <p className="text-xs text-oboya-orange">{t("audience.tooLarge")}</p> : null}
          {Object.keys(data.by_locale).length ? (
            <div>
              <p className="text-xs text-muted-foreground">{t("audience.byLanguage")}</p>
              <ul className="mt-1 flex flex-wrap gap-1.5">
                {CAMPAIGN_LOCALES.filter((l) => data.by_locale[l]).map((l) => (
                  <li key={l} className="rounded-full bg-white px-2.5 py-0.5 text-xs text-oboya-blue-dark ring-1 ring-inset ring-border/70">
                    {t(`templates.locales.${l}`)}: {data.by_locale[l]}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <div>
            <p className="text-xs text-muted-foreground">{t("audience.excluded")}</p>
            <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-oboya-blue-dark">
              <li>{t("audience.noEmail", { count: data.excluded.no_email })}</li>
              <li>{t("audience.optOut", { count: data.excluded.opt_out })}</li>
              <li>{t("audience.suppressed", { count: data.excluded.suppressed })}</li>
            </ul>
          </div>
          {data.sample.length ? (
            <div>
              <p className="text-xs text-muted-foreground">{t("audience.sample")}</p>
              <ul className="mt-1 space-y-0.5 text-xs text-oboya-blue-dark">
                {data.sample.slice(0, 5).map((s) => (
                  <li key={s.contact_id} className="truncate">
                    {s.name ? `${s.name} · ` : ""}
                    {s.email}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
