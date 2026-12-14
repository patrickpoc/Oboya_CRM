"use client";

import { useEffect, useState } from "react";
import { ExternalLink } from "lucide-react";
import { useTranslations } from "next-intl";
import { ApiError } from "@/components/crm/common/api";
import { Button } from "@/components/ui/button";
import type { AtlasSearchResult } from "@/lib/crm/capture/contract";
import { AtlasCreateForm } from "./AtlasCreateForm";
import { atlasErrorKey, searchAtlasApi } from "./capture-api";
import type { CaptureItem } from "./types";

type Atlas = CaptureItem["atlas"];

/** Atlas step: search, select, "none of these" -> add to Atlas or skip. Not configured / unavailable never blocks. */
export function AtlasMatchPanel({
  item,
  configured,
  onChange,
}: {
  item: CaptureItem;
  configured: boolean;
  onChange: (atlas: Atlas, fields?: { registration?: string }) => void;
}) {
  const t = useTranslations("capture.atlas");
  const [results, setResults] = useState<AtlasSearchResult[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [none, setNone] = useState(false);
  const [errorKey, setErrorKey] = useState("unavailable");
  const { atlas, fields } = item;
  const country = fields.country.trim().toUpperCase();

  const search = async () => {
    const name = fields.company.trim();
    if (!name && !fields.registration.trim() && !fields.website.trim()) return;
    setSearching(true);
    try {
      const domain = fields.website.trim().replace(/^https?:\/\//i, "").replace(/^www\./i, "").split("/")[0];
      const res = await searchAtlasApi({
        country,
        name: name.length >= 2 ? name : undefined,
        registration: fields.registration.trim() || undefined,
        domain: domain || undefined,
        city: fields.city.trim() || undefined,
      });
      setResults(res.companies);
      if (atlas.unavailable) onChange({ ...atlas, unavailable: false });
    } catch (error) {
      setResults(null);
      setErrorKey(atlasErrorKey(error));
      if (!(error instanceof ApiError) || error.status !== 400) onChange({ ...atlas, unavailable: true });
    } finally {
      setSearching(false);
    }
  };

  // Search once per card when it is first shown and Atlas has not been decided yet.
  useEffect(() => {
    if (configured && atlas.choice === "pending" && results === null) void Promise.resolve().then(search);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [configured]);

  const shell = (children: React.ReactNode) => (
    <section className="space-y-3 rounded-xl border bg-white p-4">
      <h3 className="text-sm font-semibold text-oboya-blue-dark">{t("title")}</h3>
      {children}
    </section>
  );

  if (!configured) return shell(<p className="text-sm text-muted-foreground">{t("notConfigured")}</p>);

  if (atlas.choice === "selected" && atlas.ref) {
    return shell(
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <span>
          <span className="text-oboya-green">{t("selected")}</span>: <strong>{atlas.ref.name}</strong>
          {atlas.ref.registration ? ` · ${atlas.ref.registration}` : ""}
        </span>
        <Button type="button" variant="ghost" size="sm" onClick={() => onChange({ choice: "pending", ref: null, unavailable: false })}>
          {t("change")}
        </Button>
      </div>,
    );
  }

  if (atlas.choice === "skipped") {
    return shell(
      <div className="flex items-center justify-between gap-2 text-sm text-muted-foreground">
        <span>{t("skipped")}</span>
        <Button type="button" variant="ghost" size="sm" onClick={() => onChange({ choice: "pending", ref: null, unavailable: false })}>
          {t("searchAgain")}
        </Button>
      </div>,
    );
  }

  const skip = (
    <Button type="button" variant="ghost" size="sm" onClick={() => onChange({ ...atlas, choice: "skipped", ref: null })}>
      {t("skip")}
    </Button>
  );

  if (atlas.unavailable) {
    return shell(
      <div className="space-y-2 text-sm">
        <p className="text-oboya-orange">{t(`errors.${errorKey}`)}</p>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" size="sm" onClick={() => void search()}>
            {t("searchAgain")}
          </Button>
          {skip}
        </div>
      </div>,
    );
  }

  if (none) {
    return shell(
      <div className="space-y-3">
        <AtlasCreateForm
          item={item}
          country={country}
          onCreated={(ref) => onChange({ choice: "selected", ref, unavailable: false })}
          onExists={() => {
            setNone(false);
            void search();
          }}
        />
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" size="sm" onClick={() => setNone(false)}>
            {t("backToResults")}
          </Button>
          {skip}
        </div>
      </div>,
    );
  }

  return shell(
    <div className="space-y-2">
      {searching ? <p className="text-sm text-muted-foreground">{t("searching")}</p> : null}
      {!searching && results?.length === 0 ? <p className="text-sm text-muted-foreground">{t("noResults")}</p> : null}
      <ul className="space-y-2">
        {(results ?? []).map((r) => (
          <li key={r.atlasRef} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-2 text-sm">
            <div className="min-w-0">
              <div className="truncate font-medium text-oboya-blue-dark">{r.name}</div>
              <div className="text-xs text-muted-foreground">
                {[r.registration, r.city, t(`reason.${r.reason}`)].filter(Boolean).join(" · ")} ·{" "}
                <span className={r.match === "exact" ? "text-oboya-green" : "text-oboya-yellow-dark"}>{t(r.match)}</span>
              </div>
              {r.atlasUrl ? (
                <a href={r.atlasUrl} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 text-xs text-oboya-blue underline">
                  {t("openInAtlas")} <ExternalLink className="size-3" />
                </a>
              ) : null}
            </div>
            <Button
              type="button"
              size="sm"
              onClick={() => onChange({ choice: "selected", ref: r, unavailable: false }, r.registration ? { registration: r.registration } : undefined)}
            >
              {t("select")}
            </Button>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" size="sm" onClick={() => setNone(true)}>
          {t("noneOfThese")}
        </Button>
        <Button type="button" variant="ghost" size="sm" disabled={searching} onClick={() => void search()}>
          {t("searchAgain")}
        </Button>
      </div>
    </div>,
  );
}
