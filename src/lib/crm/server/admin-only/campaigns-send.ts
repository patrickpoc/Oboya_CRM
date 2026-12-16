import "server-only";

import { fetchCampaignProducts } from "@/lib/crm/campaigns/products";
import { listUnsubscribeHeaders, footerCopy, senderEntityName, siteUrl, unsubscribeUrl, type FooterCopy } from "@/lib/crm/campaigns/mail";
import { renderCampaign, type RenderTemplate } from "@/lib/crm/campaigns/render";
import type { ClaimedBatch, RecordResult } from "@/lib/crm/campaigns/contract";
import { decryptSecret } from "@/lib/crm/email/credentials";
import { ACCOUNT_COLUMNS, rowToAccount, type AccountSecretRow } from "@/lib/crm/email/rows";
import { accountForBridge } from "@/lib/crm/email/account-repository";
import { sendMail } from "@/lib/crm/email/smtp";
import type { CrmSupabaseClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/admin";

/** Time budget of one run (route maxDuration is 60 s). */
export const CAMPAIGN_RUN_BUDGET_MS = 45_000;
const MIN_REMAINING_MS = 5_000;
const DEADLINE_RETRY_SECONDS = 30;

export type SendClassification = { transient: boolean; code: string };

const TRANSIENT_NET = new Set(["ETIMEDOUT", "ETIMEOUT", "ESOCKET", "ECONNECTION", "ECONNRESET", "ECONNREFUSED", "EDNS", "EPIPE"]);

/** SMTP 4xx and network/timeout errors are transient; 5xx, auth, envelope and unknown errors are permanent. */
export function classifySmtpError(error: unknown): SendClassification {
  const e = (error ?? {}) as { responseCode?: unknown; code?: unknown };
  const rc = typeof e.responseCode === "number" ? e.responseCode : null;
  if (rc !== null && rc >= 400 && rc < 500) return { transient: true, code: `smtp_${rc}` };
  if (rc !== null && rc >= 500 && rc < 600) return { transient: false, code: `smtp_${rc}` };
  const c = typeof e.code === "string" ? e.code : "";
  if (TRANSIENT_NET.has(c)) return { transient: true, code: `net_${c.toLowerCase()}` };
  if (c === "EAUTH") return { transient: false, code: "auth" };
  if (c === "EENVELOPE") return { transient: false, code: "envelope" };
  return { transient: false, code: "send_failed" };
}

export type CampaignRunSummary = {
  campaignId: string | null;
  claimed: number;
  sent: number;
  failed: number;
  retried: number;
  /** Why the run ended before the queue was empty, if it did. */
  stopped: "deadline" | "no_sender" | "no_template" | "no_site_url" | null;
};

export type CampaignRunOptions = {
  /** Only this campaign (process-now); absent = oldest due campaign (cron). */
  campaignId?: string;
  /** Claim rounds per run; 1 = a single batch (process-now), cron passes more. */
  maxBatches?: number;
  budgetMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
};

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

type TemplateRow = { locale: string; subject: string; preheader: string | null; body: string };

/**
 * Sends one or more claimed batches through the campaign creator's mailbox (service role,
 * decrypted here only). Callers authorise first: the cron route via CRON_SECRET, the
 * dispatch route via campaigns.edit + rate limit. Never logs addresses, bodies or secrets.
 */
export async function runCampaignSend(opts: CampaignRunOptions = {}): Promise<CampaignRunSummary> {
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? defaultSleep;
  const deadline = now() + (opts.budgetMs ?? CAMPAIGN_RUN_BUDGET_MS);
  const summary: CampaignRunSummary = { campaignId: opts.campaignId ?? null, claimed: 0, sent: 0, failed: 0, retried: 0, stopped: null };

  const site = siteUrl();
  if (!site) {
    summary.stopped = "no_site_url";
    return summary;
  }
  const svc = createServiceClient();

  for (let round = 0; round < (opts.maxBatches ?? 1); round++) {
    if (deadline - now() < MIN_REMAINING_MS) {
      summary.stopped = "deadline";
      break;
    }
    const { data, error } = await svc.rpc("crm_campaign_claim_batch", { p_campaign_id: opts.campaignId ?? null, p_limit: 200 });
    if (error) throw error;
    const batch = data as ClaimedBatch;
    if (!batch?.campaign_id) break;
    summary.campaignId = batch.campaign_id;
    if (batch.recipients.length === 0) continue; // only skipped rows were closed; more may be queued

    const stop = await processBatch(svc, batch, site, deadline, now, sleep, summary);
    if (stop) {
      summary.stopped = stop;
      break;
    }
    if (summary.stopped === "deadline") break;
  }
  return summary;
}

async function failCampaign(svc: ReturnType<typeof createServiceClient>, campaignId: string, code: string) {
  const { error } = await svc.rpc("crm_campaign_fail", { p_campaign_id: campaignId, p_error: code });
  if (error) throw error;
}

async function processBatch(
  svc: ReturnType<typeof createServiceClient>,
  batch: ClaimedBatch,
  site: string,
  deadline: number,
  now: () => number,
  sleep: (ms: number) => Promise<void>,
  summary: CampaignRunSummary
): Promise<"no_sender" | "no_template" | null> {
  const campaignId = batch.campaign_id as string;
  summary.claimed += batch.recipients.length;

  // Sender mailbox: must still exist, be enabled and belong to the scheduling user.
  let smtp: ReturnType<typeof accountForBridge>["smtp"] | null = null;
  let senderEmail = "";
  if (batch.sender_account_id && batch.scheduled_by) {
    const { data, error } = await svc
      .from("crm_email_accounts")
      .select(`${ACCOUNT_COLUMNS}, password_encrypted`)
      .eq("id", batch.sender_account_id)
      .eq("owner_id", batch.scheduled_by)
      .eq("enabled", true)
      .is("deleted_at", null)
      .maybeSingle();
    if (error) throw error;
    if (data) {
      try {
        const row = data as unknown as AccountSecretRow;
        const account = rowToAccount(row);
        smtp = accountForBridge(account, decryptSecret(row.password_encrypted)).smtp;
        senderEmail = account.email;
      } catch {
        smtp = null;
      }
    }
  }
  if (!smtp) {
    await failCampaign(svc, campaignId, "no_sender");
    return "no_sender";
  }

  const { data: tpl, error: tplError } = await svc
    .from("crm_campaign_templates")
    .select("locale, subject, preheader, body")
    .eq("campaign_id", campaignId);
  if (tplError) throw tplError;
  const templates = new Map(((tpl ?? []) as TemplateRow[]).map((t) => [t.locale, t as RenderTemplate]));
  const fallback = templates.get("en");
  if (!fallback) {
    await failCampaign(svc, campaignId, "no_template");
    return "no_template";
  }

  const products = await fetchCampaignProducts(svc as unknown as CrmSupabaseClient, batch.product_ids ?? []);
  const entity = await senderEntityName(svc);
  const footers = new Map<string, FooterCopy>();
  const interval = Math.max(0, batch.send_interval_ms ?? 0);
  const results: RecordResult[] = [];

  for (let i = 0; i < batch.recipients.length; i++) {
    const r = batch.recipients[i];
    if (deadline - now() <= 0) {
      // Unsent rows go back to the queue shortly instead of waiting for the 10 min lease.
      summary.stopped = "deadline";
      for (const rest of batch.recipients.slice(i)) {
        results.push({ id: rest.id, outcome: "retry", error: "deadline", retry_after_seconds: DEADLINE_RETRY_SECONDS });
        summary.retried++;
      }
      break;
    }
    try {
      if (!footers.has(r.locale)) footers.set(r.locale, await footerCopy(r.locale));
      const url = unsubscribeUrl(site, r.unsubscribe_token);
      const mail = renderCampaign(
        templates.get(r.locale) ?? fallback,
        { locale: r.locale, firstName: r.first_name, lastName: r.last_name, accountName: r.account_name },
        products,
        url,
        { senderEntity: entity, footer: footers.get(r.locale)! }
      );
      const info = await sendMail(smtp, { to: [r.email], cc: [], subject: mail.subject, text: mail.text, html: mail.html }, [], listUnsubscribeHeaders(url, senderEmail));
      results.push({ id: r.id, outcome: "sent", message_id: info.messageId?.slice(0, 255) });
      summary.sent++;
    } catch (error) {
      const c = classifySmtpError(error);
      if (c.transient) {
        results.push({ id: r.id, outcome: "retry", error: c.code });
        summary.retried++;
      } else {
        results.push({ id: r.id, outcome: "failed", error: c.code });
        summary.failed++;
      }
      console.error("[campaigns send] recipient failed", c.code);
    }
    if (interval > 0 && i < batch.recipients.length - 1 && deadline - now() > interval) await sleep(interval);
  }

  const { error } = await svc.rpc("crm_campaign_record_results", { p_results: results });
  if (error) throw error;
  return null;
}
