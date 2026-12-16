"use client";

import { useCallback } from "react";
import { useTranslations } from "next-intl";
import { ApiError } from "@/components/crm/common/api";
import { StatusPill, type PillTone } from "@/components/crm/common/StatusPill";
import { campaignErrorCode, type CampaignStatus, type RecipientStatus } from "@/lib/crm/campaigns/contract";

export const SELECT =
  "h-9 w-full rounded-md border border-border/70 bg-white px-2 text-sm text-oboya-blue-dark outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-60";

const STATUS_TONE: Record<CampaignStatus, PillTone> = {
  draft: "neutral",
  scheduled: "info",
  sending: "highlight",
  sent: "success",
  cancelled: "muted",
  failed: "danger",
};
const RECIPIENT_TONE: Record<RecipientStatus, PillTone> = {
  queued: "neutral",
  sending: "highlight",
  sent: "success",
  failed: "danger",
  skipped_suppressed: "muted",
  skipped_opt_out: "muted",
};

export function CampaignStatusPill({ status }: { status: CampaignStatus }) {
  const t = useTranslations("campaigns.status");
  return <StatusPill tone={STATUS_TONE[status]}>{t(status)}</StatusPill>;
}

export function RecipientStatusPill({ status }: { status: RecipientStatus }) {
  const t = useTranslations("campaigns.recipientStatus");
  return <StatusPill tone={RECIPIENT_TONE[status]}>{t(status)}</StatusPill>;
}

/** ApiError -> `campaigns.errors.<code>` (RPC code in code/message), 429 -> rate limit, else the generic setup mapper. */
export function useCampaignError() {
  const t = useTranslations("campaigns");
  const tSetup = useTranslations("setup.errors");
  return useCallback(
    (error: unknown, fallback: "saveFailed" | "sendFailed" = "saveFailed") => {
      if (error instanceof ApiError) {
        if (error.status === 429) return t("test.rateLimited");
        const code = campaignErrorCode(error.code) ?? campaignErrorCode(error.message);
        if (code && t.has(`errors.${code}`)) return t(`errors.${code}`);
        if (error.status === 403) return tSetup.has("forbidden") ? tSetup("forbidden") : t(`errors.${fallback}`);
      }
      return t(`errors.${fallback}`);
    },
    [t, tSetup],
  );
}

/** Done = every row that left the queue; used for the progress bar. */
export function progressOf(counts: Record<string, number | undefined> | null | undefined) {
  const c = counts ?? {};
  const total = c.total ?? 0;
  const done = (c.sent ?? 0) + (c.failed ?? 0) + (c.skipped_suppressed ?? 0) + (c.skipped_opt_out ?? 0);
  return { total, done, sent: c.sent ?? 0 };
}
