import { describe, expect, it } from "vitest";
import { addMonths, inactivityClock, poolClockState, releaseOn, warnOn } from "../clock";

const policy = { warnAfterMonths: 5, releaseAfterMonths: 6 };
const d = (s: string) => new Date(s);

describe("addMonths", () => {
  it("clamps month ends like Postgres", () => {
    expect(addMonths(d("2026-01-31T10:00:00Z"), 1).toISOString()).toBe("2026-02-28T10:00:00.000Z");
    expect(addMonths(d("2028-01-31T10:00:00Z"), 1).toISOString()).toBe("2028-02-29T10:00:00.000Z");
    expect(addMonths(d("2026-08-31T00:00:00Z"), 6).toISOString()).toBe("2027-02-28T00:00:00.000Z");
    expect(addMonths(d("2026-12-15T00:00:00Z"), 1).toISOString()).toBe("2027-01-15T00:00:00.000Z");
  });
});

describe("inactivityClock", () => {
  it("is the greatest of the three timestamps", () => {
    const clock = inactivityClock({
      lastActivityAt: "2026-01-01T00:00:00Z",
      ownerSince: "2026-03-01T00:00:00Z",
      activeSince: "2026-02-01T00:00:00Z",
    });
    expect(clock?.toISOString()).toBe("2026-03-01T00:00:00.000Z");
  });
  it("ignores missing values", () => {
    expect(inactivityClock({ lastActivityAt: null, ownerSince: null, activeSince: null })).toBeNull();
    expect(inactivityClock({ lastActivityAt: "2026-01-01T00:00:00Z", ownerSince: null, activeSince: null })?.getUTCFullYear()).toBe(2026);
  });
});

describe("warn / release dates and state", () => {
  const clock = d("2026-01-31T00:00:00Z");
  it("computes dates", () => {
    expect(warnOn(clock, policy).toISOString()).toBe("2026-06-30T00:00:00.000Z");
    expect(releaseOn(clock, policy).toISOString()).toBe("2026-07-31T00:00:00.000Z");
  });
  it("is inclusive at the boundary", () => {
    expect(poolClockState(clock, policy, d("2026-06-29T23:59:59Z"))).toBe("ok");
    expect(poolClockState(clock, policy, d("2026-06-30T00:00:00Z"))).toBe("warning");
    expect(poolClockState(clock, policy, d("2026-07-31T00:00:00Z"))).toBe("release");
  });
});
