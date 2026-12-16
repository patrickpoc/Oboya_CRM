"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import type { AtlasOptions, AtlasSearchResult } from "@/lib/crm/capture/contract";
import { atlasErrorKey, atlasOptionsApi, createAtlasCompanyApi } from "./capture-api";
import type { CaptureItem } from "./types";

export const NATIVE_SELECT =
  "h-9 w-full rounded-md border bg-white px-2 text-sm text-oboya-blue-dark outline-none focus-visible:ring-3 focus-visible:ring-ring/50";

/** "Add to Atlas" sub-form: segment, activity and place come from Atlas /options; the rest from the review form. */
export function AtlasCreateForm({
  item,
  country,
  onCreated,
  onExists,
}: {
  item: CaptureItem;
  country: string;
  onCreated: (ref: AtlasSearchResult) => void;
  onExists: () => void;
}) {
  const t = useTranslations("capture.atlas");
  const { fields } = item;
  const [options, setOptions] = useState<AtlasOptions | null>(null);
  const [segmentId, setSegmentId] = useState("");
  const [activityCode, setActivityCode] = useState("");
  const [placeCode, setPlaceCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const message = (e: unknown) => {
    const key = atlasErrorKey(e);
    return t.has(`errors.${key}`) ? t(`errors.${key}`) : t("errors.unavailable");
  };

  useEffect(() => {
    let active = true;
    atlasOptionsApi({ country, city: fields.city.trim() || undefined, state: fields.state.trim() || undefined })
      .then((o) => active && setOptions(o))
      .catch((e) => active && setError(message(e)));
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [country]);

  const ready = !!segmentId && !!activityCode && !!fields.company.trim() && (!options?.places.length || !!placeCode);

  const submit = async () => {
    setBusy(true);
    setError("");
    const v = (s: string) => s.trim() || undefined;
    try {
      const res = await createAtlasCompanyApi({
        country,
        captureKey: item.atlasKey,
        company: {
          name: fields.company.trim(),
          registration: v(fields.registration),
          website: v(fields.website),
          phone: v(fields.phone),
          email: v(fields.email),
          street: v(fields.street),
          postalCode: v(fields.postalCode),
          city: v(fields.city),
          state: v(fields.state),
          placeCode: v(placeCode),
          segmentId,
          activityCode,
        },
      });
      onCreated({
        atlasRef: res.atlasRef,
        id: res.id,
        name: fields.company.trim(),
        registration: v(fields.registration),
        website: v(fields.website),
        atlasUrl: res.atlasUrl,
        match: "exact",
        reason: "registration",
        score: 1,
      });
    } catch (e) {
      const exists = atlasErrorKey(e) === "exists";
      setError(exists ? t("create.exists") : message(e));
      if (exists) {
        onExists(); // Atlas already has it: back to a fresh search so the seller can select it.
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      <h4 className="text-sm font-medium text-oboya-blue-dark">{t("create.title")}</h4>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor="atlas-segment">{t("create.segment")}</Label>
          <select id="atlas-segment" className={NATIVE_SELECT} value={segmentId} onChange={(e) => setSegmentId(e.target.value)}>
            <option value="" />
            {options?.segments.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="atlas-activity">{t("create.activity")}</Label>
          <select id="atlas-activity" className={NATIVE_SELECT} value={activityCode} onChange={(e) => setActivityCode(e.target.value)}>
            <option value="" />
            {options?.activities.map((a) => (
              <option key={a.code} value={a.code}>
                {a.code} {a.label}
              </option>
            ))}
          </select>
        </div>
        {options?.places.length ? (
          <div className="space-y-1 sm:col-span-2">
            <Label htmlFor="atlas-place">{t("create.place")}</Label>
            <select id="atlas-place" className={NATIVE_SELECT} value={placeCode} onChange={(e) => setPlaceCode(e.target.value)}>
              <option value="" />
              {options.places.map((p) => (
                <option key={p.code} value={p.code}>
                  {p.name}
                  {p.state ? ` (${p.state})` : ""}
                </option>
              ))}
            </select>
          </div>
        ) : null}
      </div>
      {error ? <p className="text-sm text-oboya-orange">{error}</p> : null}
      <Button type="button" size="sm" disabled={busy || !ready} onClick={() => void submit()}>
        {t("create.submit")}
      </Button>
    </div>
  );
}
