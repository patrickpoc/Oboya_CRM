import { z } from "zod";

/** Events API contract (client-safe). Used by the routes, repository and UI. */

export const EVENT_TYPES = ["exhibition", "networking", "other"] as const;
export type EventType = (typeof EVENT_TYPES)[number];
export const EVENT_PERIODS = ["upcoming", "past", "all"] as const;
export type EventPeriod = (typeof EVENT_PERIODS)[number];
export const EVENT_MEMBER_OBJECTS = ["lead", "account", "contact"] as const;
export type EventMemberObject = (typeof EVENT_MEMBER_OBJECTS)[number];

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const countryCode = z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/);

const eventFields = {
  name: z.string().trim().min(1).max(200),
  type: z.enum(EVENT_TYPES),
  startsOn: date.nullish(),
  endsOn: date.nullish(),
  location: z.string().trim().max(200).nullish(),
  countryCode: countryCode.nullish(),
  entityId: z.string().uuid().nullish(),
  description: z.string().trim().max(5000).nullish(),
};
const datesOrdered = (v: { startsOn?: string | null; endsOn?: string | null }) =>
  !v.startsOn || !v.endsOn || v.endsOn >= v.startsOn;
const datesIssue = { path: ["endsOn"], message: "datesOrder" };

/** POST /api/crm/events */
export const eventCreateSchema = z.object(eventFields).strict().refine(datesOrdered, datesIssue);
export type EventCreate = z.infer<typeof eventCreateSchema>;

/** PATCH /api/crm/events/[id] */
export const eventPatchSchema = z
  .object(eventFields)
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: "empty" })
  .refine(datesOrdered, datesIssue);
export type EventPatch = z.infer<typeof eventPatchSchema>;

/** GET /api/crm/events */
export const eventListQuerySchema = z.object({
  q: z.string().trim().max(200).optional(),
  type: z.enum(EVENT_TYPES).optional(),
  period: z.enum(EVENT_PERIODS).default("upcoming"),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
export type EventListQuery = z.infer<typeof eventListQuerySchema>;

export type CrmEvent = {
  id: string;
  name: string;
  type: EventType;
  startsOn: string | null;
  endsOn: string | null;
  location: string | null;
  countryCode: string | null;
  entityId: string | null;
  description: string | null;
  ownerId: string;
  ownerName: string | null;
  memberCount: number;
  createdAt: string;
  updatedAt: string;
};

export type CrmEventMember = {
  id: string;
  eventId: string;
  object: EventMemberObject;
  recordId: string;
  recordName: string | null;
  capturedById: string | null;
  capturedByName: string | null;
  capturedAt: string;
  lastActivityAt: string | null;
};

export type EventListResponse = { items: CrmEvent[]; total: number };
export type EventDetailResponse = { event: CrmEvent; members: CrmEventMember[] };

/** Error codes returned as `{ error }` by the events routes. */
export const EVENT_ERROR_CODES = ["not_found", "forbidden", "validation"] as const;
export type EventErrorCode = (typeof EVENT_ERROR_CODES)[number];
