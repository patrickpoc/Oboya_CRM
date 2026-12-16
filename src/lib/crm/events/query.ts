import {
  EVENT_PERIODS,
  EVENT_TYPES,
  eventListQuerySchema,
  type CrmEventMember,
  type EventListQuery,
} from "./api-contract";

/** Pure helpers for the events list (URL <-> query, PostgREST filters, member rules). */

export const EVENTS_PAGE_SIZE = 25;
const DEFAULTS: EventListQuery = { period: "upcoming", page: 1, pageSize: EVENTS_PAGE_SIZE };

type Params = Record<string, string | string[] | undefined>;

/** Parses `searchParams` into a valid query; bad values fall back to defaults. */
export function parseEventsQuery(params: Params): EventListQuery {
  const first = (key: string) => (Array.isArray(params[key]) ? params[key][0] : params[key]);
  const raw = {
    q: first("q") || undefined,
    type: first("type") || undefined,
    period: first("period") || undefined,
    page: first("page") || undefined,
  };
  const parsed = eventListQuerySchema.safeParse(raw);
  if (parsed.success) return parsed.data;
  return {
    ...DEFAULTS,
    q: typeof raw.q === "string" ? raw.q.slice(0, 200) : undefined,
    type: EVENT_TYPES.find((t) => t === raw.type),
    period: EVENT_PERIODS.find((p) => p === raw.period) ?? DEFAULTS.period,
  };
}

/** Query string without defaults (empty when nothing is set). */
export function eventsQueryString(query: Partial<EventListQuery>): string {
  const sp = new URLSearchParams();
  if (query.q) sp.set("q", query.q);
  if (query.type) sp.set("type", query.type);
  if (query.period && query.period !== DEFAULTS.period) sp.set("period", query.period);
  if (query.page && query.page > 1) sp.set("page", String(query.page));
  return sp.toString();
}

/** Strips characters that would break a PostgREST `or(...)` expression or act as ilike wildcards. */
export function sanitizeSearch(q: string): string {
  return q.replace(/[,()%*\\_"']/g, " ").replace(/\s+/g, " ").trim();
}

/**
 * PostgREST `or` expression for the period filter, or null for "all".
 * An event is upcoming until its end date (its start date when there is no end);
 * events without dates are listed as upcoming.
 */
export function periodFilter(period: EventListQuery["period"], today: string): string | null {
  if (period === "all") return null;
  if (period === "upcoming") {
    return `ends_on.gte.${today},and(ends_on.is.null,starts_on.gte.${today}),and(ends_on.is.null,starts_on.is.null)`;
  }
  return `ends_on.lt.${today},and(ends_on.is.null,starts_on.lt.${today})`;
}

/** Latest of two ISO timestamps (null-safe). */
export function latest(a: string | null | undefined, b: string | null | undefined): string | null {
  if (!a) return b ?? null;
  if (!b) return a;
  return new Date(a) >= new Date(b) ? a : b;
}

/** The capture itself writes a note; activity within this window of the capture does not count. */
export const CAPTURE_GRACE_MS = 5 * 60_000;

/** True when nothing happened on the record after it was captured. */
export function noActivitySince(member: Pick<CrmEventMember, "capturedAt" | "lastActivityAt">): boolean {
  if (!member.lastActivityAt) return true;
  return new Date(member.lastActivityAt).getTime() - new Date(member.capturedAt).getTime() <= CAPTURE_GRACE_MS;
}
