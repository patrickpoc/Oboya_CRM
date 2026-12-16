"use client";

import { useCallback, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Save, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { CrmPageHeader } from "@/components/crm/layout/CrmPageHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  CAMPAIGN_BATCH_DEFAULT,
  CAMPAIGN_BATCH_MAX,
  CAMPAIGN_BATCH_MIN,
  CAMPAIGN_INTERVAL_DEFAULT_MS,
  CAMPAIGN_INTERVAL_MAX_MS,
  CAMPAIGN_KINDS,
  CAMPAIGN_LOCALES,
  type CampaignKind,
  type CampaignLocale,
  type CampaignRow,
  type CampaignSegment,
} from "@/lib/crm/campaigns/contract";
import type { EditorData } from "./editor-data.server";
import { createCampaign, deleteCampaign, saveTemplate, updateCampaign } from "./campaigns-api";
import { ProductPicker } from "./ProductPicker";
import { SegmentBuilder, useAudiencePreview } from "./SegmentBuilder";
import { SendPanel } from "./SendPanel";
import { SELECT, useCampaignError } from "./shared";
import { EMPTY_TEMPLATE, TemplatesPanel, hasTemplate, type TemplateDraft, type TemplateMap } from "./TemplatesPanel";

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-4 rounded-xl border border-border/60 bg-white p-4 sm:p-5">
      <h2 className="font-display text-base font-semibold text-oboya-blue-dark">{title}</h2>
      {children}
    </section>
  );
}

const ACCOUNT_TYPES = ["customer", "prospect", "distributor", "partner", "other"] as const;

/** Create (`data.campaign === null`) or edit a campaign; everything except status/send is locked once it is not a draft. */
export function CampaignEditor({
  data,
  canEdit = true,
  canDelete = false,
}: {
  data: EditorData;
  canEdit?: boolean;
  canDelete?: boolean;
}) {
  const t = useTranslations("campaigns");
  const tAccounts = useTranslations("accounts");
  const router = useRouter();
  const errorMessage = useCampaignError();
  const [campaign, setCampaign] = useState<CampaignRow | null>(data.campaign);
  const [name, setName] = useState(data.campaign?.name ?? "");
  const [kind, setKind] = useState<CampaignKind>(data.campaign?.kind ?? "newsletter");
  const [senderId, setSenderId] = useState(data.campaign?.sender_account_id ?? "");
  const [segment, setSegment] = useState<CampaignSegment>(data.campaign?.segment ?? {});
  const [productIds, setProductIds] = useState<string[]>(data.campaign?.product_ids ?? []);
  const [batchSize, setBatchSize] = useState(data.campaign?.batch_size ?? CAMPAIGN_BATCH_DEFAULT);
  const [intervalMs, setIntervalMs] = useState(data.campaign?.send_interval_ms ?? CAMPAIGN_INTERVAL_DEFAULT_MS);
  const [templates, setTemplates] = useState<TemplateMap>(() => {
    const map = Object.fromEntries(CAMPAIGN_LOCALES.map((l) => [l, EMPTY_TEMPLATE])) as TemplateMap;
    for (const row of data.templates) map[row.locale] = { subject: row.subject, preheader: row.preheader ?? "", body: row.body };
    return map;
  });
  const [known, setKnown] = useState(data.products);
  const [saving, setSaving] = useState(false);
  const audience = useAudiencePreview(segment);

  const isDraft = (campaign?.status ?? "draft") === "draft";
  const readOnly = !canEdit || !isDraft;
  const options = useMemo(
    () => ({
      ...data.picklists,
      accountType: ACCOUNT_TYPES.map((v) => ({ value: v, label: tAccounts(`types.${v}`) })),
      locale: CAMPAIGN_LOCALES.map((l) => ({ value: l, label: t(`templates.locales.${l}`) })),
    }),
    [data.picklists, tAccounts, t],
  );
  const setTemplate = (locale: CampaignLocale, next: TemplateDraft) => setTemplates((prev) => ({ ...prev, [locale]: next }));

  /** Persists details + templates; resolves to the campaign id, or null (error already toasted). */
  const save = useCallback(async (): Promise<string | null> => {
    if (readOnly) return campaign?.id ?? null;
    if (!name.trim()) {
      toast.error(t("errors.name"));
      return null;
    }
    setSaving(true);
    try {
      const body = {
        name: name.trim(),
        kind,
        senderAccountId: senderId || null,
        segment,
        productIds,
        batchSize,
        sendIntervalMs: intervalMs,
      };
      const row = campaign ? await updateCampaign(campaign.id, body) : await createCampaign(body);
      for (const l of CAMPAIGN_LOCALES) {
        const tpl = templates[l];
        if (hasTemplate(tpl)) await saveTemplate(row.id, { locale: l, subject: tpl.subject.trim(), preheader: tpl.preheader || null, body: tpl.body });
      }
      setCampaign(row);
      toast.success(t("saved"));
      if (!campaign) router.replace(`/campaigns/${row.id}`);
      return row.id;
    } catch (e) {
      toast.error(errorMessage(e));
      return null;
    } finally {
      setSaving(false);
    }
  }, [readOnly, campaign, name, kind, senderId, segment, productIds, batchSize, intervalMs, templates, router, t, errorMessage]);

  const remove = async () => {
    if (!campaign || !window.confirm(t("deleteConfirm"))) return;
    try {
      await deleteCampaign(campaign.id);
      router.replace("/campaigns");
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const title = campaign ? campaign.name : t("new");
  return (
    <div className="space-y-4">
      <Link href="/campaigns" className="inline-flex items-center gap-1 text-sm text-oboya-blue hover:underline">
        <ArrowLeft className="size-4" />
        {t("back")}
      </Link>
      <CrmPageHeader
        title={title}
        className="mb-2"
        actions={
          <>
            {canDelete && campaign && isDraft ? (
              <Button type="button" variant="outline" className="rounded-full" onClick={remove}>
                <Trash2 />
                {t("delete")}
              </Button>
            ) : null}
            {!readOnly ? (
              <Button type="button" disabled={saving} className="rounded-full bg-oboya-blue text-white hover:bg-oboya-blue/90" onClick={() => void save()}>
                <Save />
                {t("save")}
              </Button>
            ) : null}
          </>
        }
      />
      {!isDraft ? <p className="rounded-lg bg-oboya-soft-white p-3 text-sm text-oboya-blue-dark">{t("readOnly")}</p> : null}

      <Section title={t("schedule.title")}>
        <SendPanel
          campaign={campaign}
          canEdit={canEdit}
          ensureSaved={save}
          audienceTotal={audience.data?.total ?? null}
          hasSender={!!senderId}
          hasEnglish={hasTemplate(templates.en)}
          onRefresh={setCampaign}
        />
      </Section>

      <Section title={t("fields.details")}>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block text-xs font-medium text-oboya-blue-dark sm:col-span-2">
            {t("fields.name")}
            <Input className="mt-1.5 h-9 font-normal" maxLength={200} value={name} disabled={readOnly} onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="block text-xs font-medium text-oboya-blue-dark">
            {t("fields.kind")}
            <select className={`${SELECT} mt-1.5 font-normal`} value={kind} disabled={readOnly} onChange={(e) => setKind(e.target.value as CampaignKind)}>
              {CAMPAIGN_KINDS.map((k) => (
                <option key={k} value={k}>
                  {t(`kinds.${k}`)}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-xs font-medium text-oboya-blue-dark">
            {t("fields.sender")}
            <select className={`${SELECT} mt-1.5 font-normal`} value={senderId} disabled={readOnly} onChange={(e) => setSenderId(e.target.value)}>
              <option value="">{t("fields.choose")}</option>
              {data.senders
                .filter((s) => s.enabled || s.id === senderId)
                .map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label} ({s.email})
                  </option>
                ))}
            </select>
          </label>
          <label className="block text-xs font-medium text-oboya-blue-dark">
            {t("fields.batchSize")}
            <Input
              type="number"
              min={CAMPAIGN_BATCH_MIN}
              max={CAMPAIGN_BATCH_MAX}
              className="mt-1.5 h-9 font-normal"
              value={batchSize}
              disabled={readOnly}
              onChange={(e) => setBatchSize(Math.min(CAMPAIGN_BATCH_MAX, Math.max(CAMPAIGN_BATCH_MIN, Number(e.target.value) || CAMPAIGN_BATCH_MIN)))}
            />
          </label>
          <label className="block text-xs font-medium text-oboya-blue-dark">
            {t("fields.sendInterval")}
            <Input
              type="number"
              min={0}
              max={CAMPAIGN_INTERVAL_MAX_MS}
              step={100}
              className="mt-1.5 h-9 font-normal"
              value={intervalMs}
              disabled={readOnly}
              onChange={(e) => setIntervalMs(Math.min(CAMPAIGN_INTERVAL_MAX_MS, Math.max(0, Number(e.target.value) || 0)))}
            />
          </label>
        </div>
      </Section>

      <Section title={t("segment.title")}>
        <SegmentBuilder segment={segment} onChange={setSegment} options={options} readOnly={readOnly} audience={audience} />
      </Section>

      <Section title={t("templates.title")}>
        <TemplatesPanel
          templates={templates}
          onChange={setTemplate}
          products={productIds.flatMap((id) => known.find((p) => p.id === id) ?? [])}
          readOnly={readOnly}
        />
        {!hasTemplate(templates.en) ? <p className="text-xs text-oboya-orange">{t("templates.englishRequired")}</p> : null}
      </Section>

      <Section title={t("products.title")}>
        <ProductPicker known={known} onKnown={(p) => setKnown((k) => (k.some((x) => x.id === p.id) ? k : [...k, p]))} value={productIds} onChange={setProductIds} readOnly={readOnly} />
      </Section>
    </div>
  );
}
