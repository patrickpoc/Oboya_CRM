import { describe, expect, it } from "vitest";
import { eventCreateSchema, eventPatchSchema } from "../api-contract";
import { eventsQueryString, noActivitySince, parseEventsQuery, periodFilter, sanitizeSearch } from "../query";

describe("events query", () => {
  it("parses with defaults and drops bad values", () => {
    expect(parseEventsQuery({})).toMatchObject({ period: "upcoming", page: 1 });
    expect(parseEventsQuery({ type: "fair", period: "past", page: "0" })).toMatchObject({ period: "past", page: 1 });
    expect(parseEventsQuery({ type: "networking", q: "expo", page: "3" })).toMatchObject({ type: "networking", q: "expo", page: 3 });
  });

  it("omits defaults from the query string", () => {
    expect(eventsQueryString({ period: "upcoming", page: 1 })).toBe("");
    expect(eventsQueryString({ q: "a b", type: "other", period: "all", page: 2 })).toBe("q=a+b&type=other&period=all&page=2");
  });

  it("builds period filters", () => {
    expect(periodFilter("all", "2026-12-14")).toBeNull();
    expect(periodFilter("upcoming", "2026-12-14")).toContain("ends_on.gte.2026-12-14");
    expect(periodFilter("past", "2026-12-14")).toContain("ends_on.lt.2026-12-14");
  });

  it("sanitizes search against or() injection", () => {
    expect(sanitizeSearch("a,b(c)%*")).toBe("a b c");
  });

  it("flags members without activity after the capture", () => {
    const capturedAt = "2026-12-14T10:00:00Z";
    expect(noActivitySince({ capturedAt, lastActivityAt: null })).toBe(true);
    expect(noActivitySince({ capturedAt, lastActivityAt: "2026-12-14T10:01:00Z" })).toBe(true);
    expect(noActivitySince({ capturedAt, lastActivityAt: "2026-12-15T10:00:00Z" })).toBe(false);
  });
});

describe("events schemas", () => {
  it("requires ordered dates and a name", () => {
    expect(eventCreateSchema.safeParse({ name: "Fair", type: "exhibition", startsOn: "2026-12-02", endsOn: "2026-12-01" }).success).toBe(false);
    expect(eventCreateSchema.safeParse({ name: "Fair", type: "exhibition", startsOn: "2026-12-01", endsOn: "2026-12-02" }).success).toBe(true);
    expect(eventCreateSchema.safeParse({ name: " ", type: "other" }).success).toBe(false);
    expect(eventPatchSchema.safeParse({}).success).toBe(false);
    expect(eventPatchSchema.safeParse({ owner_id: "x" }).success).toBe(false);
  });
});
