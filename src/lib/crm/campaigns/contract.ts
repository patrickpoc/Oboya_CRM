import { z } from "zod";

/** Permission module name (add to CRM_MODULES in Task 2). */
export const CAMPAIGNS_MODULE = "campaigns";

export const CAMPAIGN_LOCALES = ["en", "pt-BR", "es", "zh-CN"] as const;
export type CampaignLocale = (typeof CAMPAIGN_LOCALES)[number];
export const CAMPAIGN_KINDS = ["newsletter", "product_info", "campaign", "promotion"] as const;
export type CampaignKind = (typeof CAMPAIGN_KINDS)[number];
export const CAMPAIGN_STATUSES = ["draft", "scheduled", "sending", "sent", "cancelled", "failed"] as const;
export type CampaignStatus = (typeof CAMPAIGN_STATUSES)[number];
export const RECIPIENT_STATUSES = [
  "queued",
  "sending",
  "sent",
  "failed",
  "skipped_suppressed",
  "skipped_opt_out",
] as const;
export type RecipientStatus = (typeof RECIPIENT_STATUSES)[number];
export const SUPPRESSION_REASONS = ["unsubscribe", "bounce", "complaint", "manual"] as const;
export type SuppressionReason = (typeof SUPPRESSION_REASONS)[number];

export const CAMPAIGN_AUDIENCE_MAX = 20000;
export const CAMPAIGN_TEST_RECIPIENTS_MAX = 5;
export const CAMPAIGN_BATCH_MIN = 10;
export const CAMPAIGN_BATCH_MAX = 200;
export const CAMPAIGN_BATCH_DEFAULT = 150;
export const CAMPAIGN_INTERVAL_MAX_MS = 60000;
export const CAMPAIGN_INTERVAL_DEFAULT_MS = 250;
export const CAMPAIGN_PRODUCTS_MAX = 50;
export const CAMPAIGN_TOKEN_RE = /^[0-9a-f]{64}$/;

/** Error codes raised by the schedule / cancel RPCs (Postgres message). */
export const CAMPAIGN_ERROR_CODES = [
  "campaign_not_draft",
  "campaign_not_cancellable",
  "en_template_required",
  "sender_required",
  "audience_empty",
  "audience_too_large",
  "invalid_segment",
  "invalid_schedule",
  "sender_not_allowed",
  "record_not_found",
  "campaign_not_active",
  "suppression_protected",
] as const;
export type CampaignErrorCode = (typeof CAMPAIGN_ERROR_CODES)[number];

export function isCampaignLocale(v: unknown): v is CampaignLocale {
  return typeof v === "string" && (CAMPAIGN_LOCALES as readonly string[]).includes(v);
}

/** Maps a Postgres error message to a known campaign error code, or null. */
export function campaignErrorCode(message: string | null | undefined): CampaignErrorCode | null {
  if (!message) return null;
  return CAMPAIGN_ERROR_CODES.find((c) => message.includes(c)) ?? null;
}

const list = <T extends z.ZodType>(item: T) => z.array(item).max(50).optional();
const pickValue = z.string().trim().min(1).max(100);

/** Audience filter: OR within a filter, AND across filters, empty/absent = any. */
export const SegmentSchema = z
  .object({
    countries: list(z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/)),
    segments: list(pickValue),
    industries: list(pickValue),
    accountTypes: list(pickValue),
    productInterests: list(pickValue),
    locales: list(z.enum(CAMPAIGN_LOCALES)),
  })
  .strict();
export type CampaignSegment = z.infer<typeof SegmentSchema>;

const uuid = z.string().uuid();
const productIds = z.array(z.string().trim().min(1).max(100)).max(CAMPAIGN_PRODUCTS_MAX);

export const CampaignCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    kind: z.enum(CAMPAIGN_KINDS).default("newsletter"),
    senderAccountId: uuid.nullable().optional(),
    segment: SegmentSchema.default({}),
    productIds: productIds.default([]),
    batchSize: z.number().int().min(CAMPAIGN_BATCH_MIN).max(CAMPAIGN_BATCH_MAX).default(CAMPAIGN_BATCH_DEFAULT),
    sendIntervalMs: z
      .number()
      .int()
      .min(0)
      .max(CAMPAIGN_INTERVAL_MAX_MS)
      .default(CAMPAIGN_INTERVAL_DEFAULT_MS),
  })
  .strict();
export type CampaignCreateInput = z.infer<typeof CampaignCreateSchema>;

/** PATCH (draft only): every field optional, at least one required. */
export const CampaignUpdateSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    kind: z.enum(CAMPAIGN_KINDS),
    senderAccountId: uuid.nullable(),
    segment: SegmentSchema,
    productIds,
    batchSize: z.number().int().min(CAMPAIGN_BATCH_MIN).max(CAMPAIGN_BATCH_MAX),
    sendIntervalMs: z.number().int().min(0).max(CAMPAIGN_INTERVAL_MAX_MS),
  })
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: "empty_update" });
export type CampaignUpdateInput = z.infer<typeof CampaignUpdateSchema>;

/** PUT /[id]/templates: one template per locale. */
export const CampaignTemplateSchema = z
  .object({
    locale: z.enum(CAMPAIGN_LOCALES),
    subject: z.string().trim().min(1).max(200),
    preheader: z.string().max(300).nullable().optional(),
    body: z.string().max(50000),
  })
  .strict();
export type CampaignTemplateInput = z.infer<typeof CampaignTemplateSchema>;

export const AudiencePreviewRequestSchema = z.object({ segment: SegmentSchema.default({}) }).strict();
export type AudiencePreviewRequest = z.infer<typeof AudiencePreviewRequestSchema>;

export const TestSendRequestSchema = z
  .object({
    recipients: z.array(z.string().trim().toLowerCase().email().max(254)).min(1).max(CAMPAIGN_TEST_RECIPIENTS_MAX),
    locale: z.enum(CAMPAIGN_LOCALES).default("en"),
  })
  .strict();
export type TestSendRequest = z.infer<typeof TestSendRequestSchema>;

/** POST /[id]/schedule: `scheduledAt` absent = send now. */
export const ScheduleRequestSchema = z
  .object({ scheduledAt: z.string().datetime({ offset: true }).optional() })
  .strict();
export type ScheduleRequest = z.infer<typeof ScheduleRequestSchema>;

export const RecipientsQuerySchema = z.object({
  status: z.enum(RECIPIENT_STATUSES).optional(),
  page: z.coerce.number().int().min(1).max(100000).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
  format: z.enum(["json", "csv"]).default("json"),
});
export type RecipientsQuery = z.infer<typeof RecipientsQuerySchema>;

export const SuppressionCreateSchema = z
  .object({ email: z.string().trim().toLowerCase().email().max(254) })
  .strict();
export type SuppressionCreateInput = z.infer<typeof SuppressionCreateSchema>;

// ---- Response / row shapes -------------------------------------------------

export type CampaignCounts = {
  total?: number;
  queued?: number;
  sending?: number;
  sent?: number;
  failed?: number;
  skipped_suppressed?: number;
  skipped_opt_out?: number;
};

export type CampaignRow = {
  id: string;
  name: string;
  kind: CampaignKind;
  status: CampaignStatus;
  sender_account_id: string | null;
  segment: CampaignSegment;
  product_ids: string[];
  batch_size: number;
  send_interval_ms: number;
  scheduled_at: string | null;
  scheduled_by: string | null;
  started_at: string | null;
  finished_at: string | null;
  counts: CampaignCounts;
  owner_id: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

export type CampaignTemplateRow = {
  id: string;
  campaign_id: string;
  locale: CampaignLocale;
  subject: string;
  preheader: string | null;
  body: string;
};

export type CampaignRecipientRow = {
  id: string;
  campaign_id: string;
  contact_id: string | null;
  email_norm: string;
  locale: CampaignLocale;
  status: RecipientStatus;
  attempts: number;
  last_error: string | null;
  sent_at: string | null;
};

export type SuppressionRow = {
  email_norm: string;
  reason: SuppressionReason;
  campaign_id: string | null;
  created_at: string;
  created_by: string | null;
};

/** `crm_campaign_audience_preview` result. */
export type AudiencePreview = {
  total: number;
  by_locale: Partial<Record<CampaignLocale, number>>;
  excluded: { no_email: number; opt_out: number; suppressed: number };
  sample: { contact_id: string; name: string | null; email: string; locale: CampaignLocale }[];
};

/** `crm_campaign_schedule` result. */
export type ScheduleResult = { total: number; scheduled_at: string };

/** Item returned by `crm_campaign_claim_batch` (service role only). */
export type ClaimedRecipient = {
  id: string;
  contact_id: string | null;
  email: string;
  locale: CampaignLocale;
  attempts: number;
  unsubscribe_token: string;
  first_name: string | null;
  last_name: string | null;
  account_name: string | null;
};

export type ClaimedBatch = {
  campaign_id: string | null;
  sender_account_id?: string | null;
  scheduled_by?: string | null;
  send_interval_ms?: number;
  product_ids?: string[];
  recipients: ClaimedRecipient[];
};

/** Input item for `crm_campaign_record_results`. */
export const RecordResultSchema = z.object({
  id: z.string().uuid(),
  outcome: z.enum(["sent", "retry", "failed"]),
  message_id: z.string().max(255).optional(),
  error: z.string().max(500).optional(),
  retry_after_seconds: z.number().int().min(30).max(3600).optional(),
});
export type RecordResult = z.infer<typeof RecordResultSchema>;
