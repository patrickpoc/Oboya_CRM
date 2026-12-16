import { z } from "zod";

/**
 * Contact capture contracts: client-safe (no server imports). Shared by the
 * capture routes (data), the OCR parser (objects) and the wizard (objects).
 */

const uuid = z.string().uuid();
const text = (max: number) => z.string().trim().max(max);
const optText = (max: number) => text(max).optional();
const country = z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/);

/* ------------------------------------------------------------------ */
/* Parser output                                                       */
/* ------------------------------------------------------------------ */

export const CAPTURE_FIELDS = [
  "firstName",
  "lastName",
  "title",
  "company",
  "email",
  "phone",
  "mobile",
  "website",
  "street",
  "city",
  "state",
  "postalCode",
  "country",
  "registration",
] as const;
export type CaptureField = (typeof CAPTURE_FIELDS)[number];
export type CaptureConfidence = "high" | "low";

/** What parseCard() returns: every field is optional and carries a confidence. */
export type CaptureDraft = {
  fields: Partial<Record<CaptureField, string>>;
  confidence: Partial<Record<CaptureField, CaptureConfidence>>;
};

/* ------------------------------------------------------------------ */
/* Atlas (CRM -> Atlas) shapes                                         */
/* ------------------------------------------------------------------ */

export const ATLAS_ERROR_CODES = [
  "not_configured",
  "unauthorized",
  "wrong_country",
  "crm_off",
  "rate_limited",
  "invalid_response",
  "unavailable",
  "exists",
  "name_required",
  "bad_cnpj",
  "bad_cnae",
  "bad_municipality",
  "bad_phone",
  "bad_segment",
  "busy",
  "capture_key_reused",
] as const;
export type AtlasErrorCode = (typeof ATLAS_ERROR_CODES)[number];

/** Atlas links are rendered as hrefs: only https URLs pass (no javascript:/data:). */
const httpsUrl = z
  .string()
  .nullish()
  .refine((v) => {
    if (v == null || v === "") return true;
    try {
      return new URL(v).protocol === "https:";
    } catch {
      return false;
    }
  }, "atlasUrl must be an https URL");

export const atlasSearchResultSchema = z.object({
  atlasRef: z.string(),
  id: z.union([z.string(), z.number()]).transform(String),
  name: z.string(),
  tradeName: z.string().nullish(),
  registration: z.string().nullish(),
  website: z.string().nullish(),
  phone: z.string().nullish(),
  email: z.string().nullish(),
  street: z.string().nullish(),
  city: z.string().nullish(),
  state: z.string().nullish(),
  postalCode: z.string().nullish(),
  activityCode: z.string().nullish(),
  activityName: z.string().nullish(),
  match: z.enum(["exact", "similar"]),
  reason: z.enum(["registration", "domain", "name"]),
  score: z.number(),
  atlasUrl: httpsUrl,
});
export type AtlasSearchResult = z.infer<typeof atlasSearchResultSchema>;

export const atlasSearchResponseSchema = z.object({ companies: z.array(atlasSearchResultSchema) });
export type AtlasSearchResponse = z.infer<typeof atlasSearchResponseSchema>;

/** GET /api/crm/capture/atlas/search?country=&name=&registration=&domain=&city=&limit= */
export const atlasSearchQuerySchema = z
  .object({
    country,
    name: text(200).optional(),
    registration: text(40).optional(),
    domain: text(200).optional(),
    city: text(120).optional(),
    limit: z.coerce.number().int().min(1).max(25).optional(),
  })
  .refine((v) => (v.name?.length ?? 0) >= 2 || !!v.registration || !!v.domain, { message: "criteria_required" });
export type AtlasSearchQuery = z.infer<typeof atlasSearchQuerySchema>;

export const atlasOptionsSchema = z.object({
  segments: z.array(z.object({ id: z.union([z.string(), z.number()]).transform(String), name: z.string(), bu: z.string().nullish() })),
  activities: z.array(z.object({ code: z.string(), label: z.string() })).max(500),
  places: z.array(z.object({ code: z.string(), name: z.string(), state: z.string().nullish() })).max(20),
});
export type AtlasOptions = z.infer<typeof atlasOptionsSchema>;

/** GET /api/crm/capture/atlas/options?country=&city=&state= */
export const atlasOptionsQuerySchema = z.object({ country, city: optText(120), state: optText(60) });
export type AtlasOptionsQuery = z.infer<typeof atlasOptionsQuerySchema>;

export const atlasCompanyInputSchema = z.object({
  name: text(200).min(1),
  tradeName: optText(200),
  registration: optText(40),
  website: optText(200),
  phone: optText(40),
  email: optText(200),
  street: optText(200),
  district: optText(120),
  postalCode: optText(20),
  placeCode: optText(20),
  city: optText(120),
  state: optText(60),
  segmentId: z.union([z.string().trim().min(1).max(40), z.number().int()]).transform(String),
  activityCode: text(20).min(1),
});

/** POST /api/crm/capture/atlas/companies (userEmail is added server-side from the session). */
export const atlasCreateRequestSchema = z.object({
  country,
  captureKey: uuid,
  company: atlasCompanyInputSchema,
});
export type AtlasCreateRequest = z.infer<typeof atlasCreateRequestSchema>;

export const atlasCreateResponseSchema = z.object({
  atlasRef: z.string(),
  id: z.union([z.string(), z.number()]).transform(String),
  atlasUrl: httpsUrl,
  replayed: z.boolean().optional(),
});
export type AtlasCreateResponse = z.infer<typeof atlasCreateResponseSchema>;

/** 409 from Atlas create, relayed to the client. */
export const atlasExistsResponseSchema = z.object({
  error: z.literal("exists"),
  companies: z.array(atlasSearchResultSchema),
});

/* ------------------------------------------------------------------ */
/* CRM match                                                           */
/* ------------------------------------------------------------------ */

export const captureMatchCompanySchema = z.object({
  name: text(200).min(1),
  city: optText(120),
  website: optText(200),
  registration: optText(40),
  atlasRef: optText(80),
});
export const captureMatchContactSchema = z.object({
  firstName: optText(100),
  lastName: optText(100),
  email: optText(200),
  phone: optText(40),
  mobile: optText(40),
});

/** POST /api/crm/capture/match */
export const captureMatchRequestSchema = z.object({
  country,
  company: captureMatchCompanySchema,
  contact: captureMatchContactSchema.optional(),
});
export type CaptureMatchRequest = z.infer<typeof captureMatchRequestSchema>;

export type CaptureMatchKind = "exact" | "similar";
export type CaptureMatchReason = "atlas_ref" | "tax_id" | "website" | "name" | "email" | "phone";

/** `id` is present only when the caller can see the record (`visible`). */
export type CaptureAccountMatch = {
  visible: boolean;
  id?: string;
  name: string;
  city: string | null;
  country: string | null;
  ownerName: string | null;
  unowned: boolean;
  match: CaptureMatchKind;
  reason: CaptureMatchReason;
  score: number;
};
export type CaptureContactMatch = CaptureAccountMatch & { accountId?: string };
export type CaptureMatchResponse = { accounts: CaptureAccountMatch[]; contacts: CaptureContactMatch[] };

/* ------------------------------------------------------------------ */
/* CRM commit                                                          */
/* ------------------------------------------------------------------ */

export const CAPTURE_COMMIT_ERROR_CODES = [
  "forbidden",
  "exists",
  "bad_nominee",
  "owner_taken",
  "rate_limited",
  "validation",
  "unavailable",
] as const;
export type CaptureCommitErrorCode = (typeof CAPTURE_COMMIT_ERROR_CODES)[number];

const accountNew = z.object({
  mode: z.literal("new"),
  name: text(200).min(1),
  country,
  city: optText(120),
  state: optText(60),
  street: optText(200),
  postalCode: optText(20),
  website: optText(200),
  phone: optText(40),
  taxId: optText(40),
  atlasRef: optText(80),
});
const accountExisting = z.object({ mode: z.literal("existing"), id: uuid });
const accountNone = z.object({ mode: z.literal("none") });

const contactNew = z.object({
  mode: z.literal("new"),
  firstName: optText(100),
  lastName: text(100).min(1),
  title: optText(120),
  email: optText(200),
  phone: optText(40),
  mobile: optText(40),
});
const contactExisting = z.object({ mode: z.literal("existing"), id: uuid });
const contactNone = z.object({ mode: z.literal("none") });

const nominate = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("none") }),
  z.object({ mode: z.literal("self") }),
  z.object({ mode: z.literal("user"), userId: uuid }),
]);

/** POST /api/crm/capture/commit. Ids and owners are re-checked in the RPC; nothing here is trusted. */
export const captureCommitRequestSchema = z.object({
  captureKey: uuid,
  account: z.discriminatedUnion("mode", [accountNew, accountExisting, accountNone]),
  contact: z.discriminatedUnion("mode", [contactNew, contactExisting, contactNone]),
  nominate,
  comment: optText(5000),
  eventId: uuid.optional(),
});
export type CaptureCommitRequest = z.infer<typeof captureCommitRequestSchema>;

export const captureCommitResponseSchema = z.object({
  accountId: uuid.nullish(),
  contactId: uuid.nullish(),
  leadId: uuid.nullish(),
  noteId: uuid.nullish(),
  memberIds: z.array(uuid),
  replayed: z.boolean(),
});
export type CaptureCommitResponse = z.infer<typeof captureCommitResponseSchema>;
