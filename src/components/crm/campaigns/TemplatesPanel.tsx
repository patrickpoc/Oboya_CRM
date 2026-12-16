"use client";

import { useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { CAMPAIGN_LOCALES, type CampaignLocale } from "@/lib/crm/campaigns/contract";
import type { CampaignProduct } from "@/lib/crm/campaigns/products";
import { MERGE_FIELDS, renderCampaign, unknownMergeFields } from "@/lib/crm/campaigns/render";
import { cn } from "@/lib/utils";
import { SELECT } from "./shared";

export type TemplateDraft = { subject: string; preheader: string; body: string };
export type TemplateMap = Record<CampaignLocale, TemplateDraft>;
export const EMPTY_TEMPLATE: TemplateDraft = { subject: "", preheader: "", body: "" };
export const hasTemplate = (t: TemplateDraft | undefined) => !!t && t.subject.trim().length > 0;

export function TemplatesPanel({
  templates,
  onChange,
  products,
  readOnly,
}: {
  templates: TemplateMap;
  onChange: (locale: CampaignLocale, next: TemplateDraft) => void;
  products: CampaignProduct[];
  readOnly: boolean;
}) {
  const t = useTranslations("campaigns");
  const [locale, setLocale] = useState<CampaignLocale>("en");
  const [previewLocale, setPreviewLocale] = useState<CampaignLocale>("en");
  const current = templates[locale];
  const unknown = unknownMergeFields(`${current.subject}\n${current.preheader}\n${current.body}`);

  const html = useMemo(() => {
    const tpl = hasTemplate(templates[previewLocale]) ? templates[previewLocale] : templates.en;
    try {
      return renderCampaign(
        tpl,
        { locale: previewLocale, firstName: t("preview.sampleName"), lastName: "", accountName: t("preview.sampleAccount") },
        products,
        "https://example.com/unsubscribe",
        { senderEntity: t("preview.entity"), footer: { reason: t("footer.reason"), unsubscribe: t("footer.unsubscribe") } },
      ).html;
    } catch {
      return "";
    }
  }, [templates, previewLocale, products, t]);

  return (
    <div className="space-y-4">
      <Tabs value={locale} onValueChange={(v) => setLocale(v as CampaignLocale)}>
        <TabsList className="h-auto max-w-full flex-wrap" ariaLabel={t("templates.title")}>
          {CAMPAIGN_LOCALES.map((l) => (
            <TabsTrigger key={l} value={l}>
              {t(`templates.locales.${l}`)}
              {hasTemplate(templates[l]) ? <span className="ml-1 text-oboya-green" aria-hidden>●</span> : null}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      {locale !== "en" && !hasTemplate(current) ? (
        <p className="text-xs text-oboya-yellow-dark">{t("templates.missingUsesEnglish")}</p>
      ) : null}
      <label className="block text-xs font-medium text-oboya-blue-dark">
        {t("templates.subject")}
        <Input
          className="mt-1.5 h-9 font-normal"
          maxLength={200}
          value={current.subject}
          disabled={readOnly}
          onChange={(e) => onChange(locale, { ...current, subject: e.target.value })}
        />
      </label>
      <label className="block text-xs font-medium text-oboya-blue-dark">
        {t("templates.preheader")}
        <Input
          className="mt-1.5 h-9 font-normal"
          maxLength={300}
          value={current.preheader}
          disabled={readOnly}
          onChange={(e) => onChange(locale, { ...current, preheader: e.target.value })}
        />
      </label>
      <label className="block text-xs font-medium text-oboya-blue-dark">
        {t("templates.body")}
        <Textarea
          className="mt-1.5 min-h-48 font-normal"
          maxLength={50000}
          value={current.body}
          disabled={readOnly}
          onChange={(e) => onChange(locale, { ...current, body: e.target.value })}
        />
      </label>
      <p className="text-xs text-muted-foreground">
        {t("templates.bodyHint")} {t("templates.mergeFields", { fields: MERGE_FIELDS.map((f) => `{{${f}}}`).join(" ") })}
      </p>
      {unknown.length ? (
        <p className="text-xs text-oboya-orange">{t("templates.unknownFields", { fields: unknown.join(", ") })}</p>
      ) : null}

      <div className="space-y-2 border-t border-border/60 pt-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-oboya-blue-dark">{t("preview.title")}</h3>
          <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
            {t("preview.asLanguage")}
            <select className={cn(SELECT, "h-8 w-auto text-xs")} value={previewLocale} onChange={(e) => setPreviewLocale(e.target.value as CampaignLocale)}>
              {CAMPAIGN_LOCALES.map((l) => (
                <option key={l} value={l}>
                  {t(`templates.locales.${l}`)}
                </option>
              ))}
            </select>
          </label>
        </div>
        {/* sandbox="" : no scripts, no same-origin; the markup is escaped server-side format anyway */}
        <iframe title={t("preview.title")} sandbox="" srcDoc={html} className="h-96 w-full rounded-lg border border-border/60 bg-white" />
      </div>
    </div>
  );
}
