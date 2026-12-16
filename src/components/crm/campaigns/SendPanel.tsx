"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Play, Send, X } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { CAMPAIGN_LOCALES, CAMPAIGN_TEST_RECIPIENTS_MAX, type CampaignLocale, type CampaignRow } from "@/lib/crm/campaigns/contract";
import { cn } from "@/lib/utils";
import { cancelCampaign, fetchCampaign, processNow, scheduleCampaign, sendTest } from "./campaigns-api";
import { CampaignStatusPill, SELECT, progressOf, useCampaignError } from "./shared";

const POLL_MS = 30_000;

type Props = {
  campaign: CampaignRow | null;
  canEdit: boolean;
  /** Saves pending edits and resolves to the campaign id (null when saving failed). */
  ensureSaved: () => Promise<string | null>;
  audienceTotal: number | null;
  hasSender: boolean;
  hasEnglish: boolean;
  onRefresh: (campaign: CampaignRow) => void;
};

export function SendPanel({ campaign, canEdit, ensureSaved, audienceTotal, hasSender, hasEnglish, onRefresh }: Props) {
  const t = useTranslations("campaigns");
  const format = useFormatter();
  const errorMessage = useCampaignError();
  const [mode, setMode] = useState<"now" | "at">("now");
  const [at, setAt] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [testing, setTesting] = useState(false);
  const [busy, setBusy] = useState(false);

  const status = campaign?.status ?? "draft";
  const active = status === "sending" || status === "scheduled";
  const progress = progressOf(campaign?.counts as Record<string, number | undefined> | undefined);

  const campaignId = campaign?.id;
  const busyRef = useRef(false);
  const tick = useCallback(async () => {
    if (!campaignId || busyRef.current) return;
    busyRef.current = true;
    try {
      await processNow(campaignId).catch(() => undefined);
      onRefresh((await fetchCampaign(campaignId, true)).campaign);
    } catch {
      /* next tick retries */
    } finally {
      busyRef.current = false;
    }
  }, [campaignId, onRefresh]);

  useEffect(() => {
    if (!active || !canEdit) return;
    const timer = setInterval(() => void tick(), POLL_MS);
    return () => clearInterval(timer);
  }, [active, canEdit, tick]);

  const needs = !hasSender ? t("schedule.needSender") : !hasEnglish ? t("schedule.needEnglish") : null;

  const confirm = async () => {
    setBusy(true);
    try {
      const id = await ensureSaved();
      if (!id) return;
      await scheduleCampaign(id, mode === "at" && at ? new Date(at).toISOString() : undefined);
      toast.success(t("schedule.scheduled"));
      setConfirming(false);
      onRefresh((await fetchCampaign(id)).campaign);
    } catch (e) {
      toast.error(errorMessage(e, "sendFailed"));
    } finally {
      setBusy(false);
    }
  };

  const cancel = async () => {
    if (!campaign) return;
    setBusy(true);
    try {
      await cancelCampaign(campaign.id);
      toast.success(t("schedule.cancelled"));
      onRefresh((await fetchCampaign(campaign.id)).campaign);
    } catch (e) {
      toast.error(errorMessage(e, "sendFailed"));
    } finally {
      setBusy(false);
    }
  };

  const process = async () => {
    setBusy(true);
    try {
      await tick();
      toast.success(t("schedule.processed"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      {campaign ? (
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <CampaignStatusPill status={status} />
          <span className="text-muted-foreground">
            {campaign.scheduled_at
              ? `${t("fields.scheduledAt")}: ${format.dateTime(new Date(campaign.scheduled_at), { dateStyle: "medium", timeStyle: "short" })}`
              : t("fields.notScheduled")}
          </span>
        </div>
      ) : null}

      {progress.total > 0 ? (
        <div className="space-y-1.5" data-testid="campaign-progress">
          <div className="h-2 overflow-hidden rounded-full bg-oboya-soft-white" role="progressbar" aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.done}>
            <div className="h-full bg-oboya-green transition-all" style={{ width: `${Math.min(100, (progress.done / progress.total) * 100)}%` }} />
          </div>
          <p className="text-xs text-muted-foreground">{t("schedule.progress", { sent: progress.done, total: progress.total })}</p>
        </div>
      ) : null}

      <p className="text-xs text-muted-foreground">{t("howSending.body")}</p>

      {canEdit && status === "draft" ? (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-4 text-sm text-oboya-blue-dark">
            {(["now", "at"] as const).map((m) => (
              <label key={m} className="flex items-center gap-2">
                <input type="radio" name="send-mode" checked={mode === m} onChange={() => setMode(m)} className="accent-[var(--oboya-blue)]" />
                {t(`schedule.${m}`)}
              </label>
            ))}
          </div>
          {mode === "at" ? (
            <label className="block text-xs font-medium text-oboya-blue-dark">
              {t("schedule.date")}
              <Input type="datetime-local" className="mt-1.5 h-9 max-w-xs font-normal" value={at} onChange={(e) => setAt(e.target.value)} />
            </label>
          ) : null}
          {needs ? <p className="text-xs text-oboya-orange">{needs}</p> : null}
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" className="rounded-full" onClick={() => setTesting(true)}>
              <Send />
              {t("test.title")}
            </Button>
            <Button
              type="button"
              className="rounded-full bg-oboya-blue text-white hover:bg-oboya-blue/90"
              disabled={!!needs || (mode === "at" && !at) || audienceTotal === 0}
              onClick={() => setConfirming(true)}
            >
              <Play />
              {t("schedule.confirm")}
            </Button>
          </div>
        </div>
      ) : null}

      {canEdit && (status === "scheduled" || status === "sending") ? (
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" className="rounded-full" disabled={busy} onClick={process}>
            <Play />
            {t("schedule.processNow")}
          </Button>
          <Button type="button" variant="outline" className="rounded-full" disabled={busy} onClick={cancel}>
            <X />
            {t("schedule.cancel")}
          </Button>
        </div>
      ) : null}

      {campaign && status !== "draft" ? (
        <Link href={`/campaigns/${campaign.id}/log`} className={cn(buttonVariants({ variant: "outline", size: "sm" }), "rounded-full")}>
          {t("log.open")}
        </Link>
      ) : null}

      <Dialog open={confirming} onOpenChange={(o) => !o && !busy && setConfirming(false)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("schedule.confirm")}</DialogTitle>
            <DialogDescription>{t("schedule.confirmBody", { count: audienceTotal ?? 0 })}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" disabled={busy} className="rounded-full bg-oboya-blue text-white hover:bg-oboya-blue/90" onClick={confirm}>
              {t("schedule.confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <TestDialog open={testing} onClose={() => setTesting(false)} ensureSaved={ensureSaved} />
    </div>
  );
}

function TestDialog({ open, onClose, ensureSaved }: { open: boolean; onClose: () => void; ensureSaved: () => Promise<string | null> }) {
  const t = useTranslations("campaigns");
  const errorMessage = useCampaignError();
  const [text, setText] = useState("");
  const [locale, setLocale] = useState<CampaignLocale>("en");
  const [busy, setBusy] = useState(false);
  const emails = text.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean);
  const valid = emails.length > 0 && emails.length <= CAMPAIGN_TEST_RECIPIENTS_MAX && emails.every((e) => /^\S+@\S+\.\S+$/.test(e));

  const send = async () => {
    setBusy(true);
    try {
      const id = await ensureSaved();
      if (!id) return;
      await sendTest(id, emails, locale);
      toast.success(t("test.sent"));
      onClose();
    } catch (e) {
      toast.error(errorMessage(e, "sendFailed"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("test.title")}</DialogTitle>
          <DialogDescription>{t("test.description")}</DialogDescription>
        </DialogHeader>
        <label className="block text-xs font-medium text-oboya-blue-dark">
          {t("test.recipients")}
          <Textarea className="mt-1.5 min-h-20 font-normal" value={text} onChange={(e) => setText(e.target.value)} />
        </label>
        <select className={SELECT} aria-label={t("preview.asLanguage")} value={locale} onChange={(e) => setLocale(e.target.value as CampaignLocale)}>
          {CAMPAIGN_LOCALES.map((l) => (
            <option key={l} value={l}>
              {t(`templates.locales.${l}`)}
            </option>
          ))}
        </select>
        <DialogFooter>
          <Button type="button" disabled={!valid || busy} className="rounded-full bg-oboya-blue text-white hover:bg-oboya-blue/90" onClick={send}>
            {t("test.send")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
