import "server-only";

import { NextResponse } from "next/server";
import { z } from "zod";
import type { CrmSupabaseClient } from "@/lib/supabase/server";
import { dbErrorResponse, isUuid, jsonError } from "@/lib/crm/setup/api.server";
import {
  campaignErrorCode,
  type CampaignErrorCode,
  type CampaignLocale,
  type CampaignRow,
  type CampaignTemplateRow,
} from "./contract";
import { footerCopy, senderEntityName, siteUrl, unsubscribeUrl } from "./mail";
import { fetchCampaignProducts } from "./products";
import { renderCampaign, type RenderedCampaign } from "./render";

/** Shared helpers for the /api/crm/campaigns handlers (user-scoped client; RLS decides). */

export const CAMPAIGN_COLUMNS =
  "id, name, kind, status, sender_account_id, segment, product_ids, batch_size, send_interval_ms, scheduled_at, scheduled_by, started_at, finished_at, counts, owner_id, created_by, created_at, updated_at";
export const TEMPLATE_COLUMNS = "id, campaign_id, locale, subject, preheader, body";
export const RECIPIENT_COLUMNS = "id, campaign_id, contact_id, email_norm, locale, status, attempts, last_error, sent_at";

const ERROR_STATUS: Record<CampaignErrorCode, number> = {
  campaign_not_draft: 409,
  campaign_not_cancellable: 409,
  en_template_required: 422,
  sender_required: 422,
  audience_empty: 422,
  audience_too_large: 422,
  invalid_segment: 422,
  invalid_schedule: 422,
  sender_not_allowed: 403,
  record_not_found: 404,
  campaign_not_active: 409,
  suppression_protected: 403,
};

type PgError = { code?: string; message?: string } | null | undefined;

/** Our own campaign error codes first (stable, no server text), else the shared mapping. */
export function campaignDbError(error: PgError, context: string) {
  const code = campaignErrorCode(error?.message);
  if (code) return jsonError(ERROR_STATUS[code], code, code);
  return dbErrorResponse(error, context);
}

/** Placeholder link for previews and test mails (an unknown token behaves like any other). */
export const sampleUnsubscribeUrl = () => unsubscribeUrl(siteUrl() ?? "https://crm.invalid", "0".repeat(64));

export const notFound =() => jsonError(404, "not_found", "Not found");

/** 404 for a malformed id (never reaches Postgres). */
export const invalidId = (id: string) => (isUuid(id) ? null : notFound());

/** 429 response when `crm_rate_limit_hit` says the bucket is full, else null. */
export async function rateLimited(
  supabase: CrmSupabaseClient,
  bucket: string,
  max: number,
  windowSeconds: number
): Promise<NextResponse | null> {
  const { data, error } = await supabase.rpc("crm_rate_limit_hit", { p_bucket: bucket, p_max: max, p_window_seconds: windowSeconds });
  if (error) return dbErrorResponse(error, "Campaign rate limit");
  return data === true ? null : jsonError(429, "rate_limited", "Too many requests");
}

export function parseQuery<S extends z.ZodType>(request: Request, schema: S): { data: z.output<S> } | NextResponse {
  const parsed = schema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  return parsed.success ? { data: parsed.data } : jsonError(400, "invalid_input", "Invalid input");
}

export async function loadCampaign(supabase: CrmSupabaseClient, id: string): Promise<CampaignRow | null> {
  const { data, error } = await supabase.from("crm_campaigns").select(CAMPAIGN_COLUMNS).eq("id", id).is("deleted_at", null).maybeSingle();
  if (error) throw error;
  return (data as unknown as CampaignRow | null) ?? null;
}

export async function loadTemplates(supabase: CrmSupabaseClient, campaignId: string): Promise<CampaignTemplateRow[]> {
  const { data, error } = await supabase.from("crm_campaign_templates").select(TEMPLATE_COLUMNS).eq("campaign_id", campaignId);
  if (error) throw error;
  return (data ?? []) as unknown as CampaignTemplateRow[];
}

/**
 * Renders a campaign for `locale` (English when that template is missing) with sample
 * merge data. `null` when the campaign has no usable template.
 */
export async function renderCampaignSample(
  supabase: CrmSupabaseClient,
  campaign: CampaignRow,
  locale: CampaignLocale,
  unsubscribeUrl: string
): Promise<(RenderedCampaign & { locale: CampaignLocale }) | null> {
  const templates = await loadTemplates(supabase, campaign.id);
  const template = templates.find((t) => t.locale === locale) ?? templates.find((t) => t.locale === "en");
  if (!template) return null;
  const [products, entity, footer] = await Promise.all([
    fetchCampaignProducts(supabase, campaign.product_ids),
    senderEntityName(supabase),
    footerCopy(template.locale),
  ]);
  const rendered = renderCampaign(
    template,
    { locale: template.locale, firstName: "Alex", lastName: "Sample", accountName: "Sample Co" },
    products,
    unsubscribeUrl,
    { senderEntity: entity, footer }
  );
  return { ...rendered, locale: template.locale };
}
