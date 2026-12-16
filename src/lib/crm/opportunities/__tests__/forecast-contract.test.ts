import { describe, expect, it } from "vitest";
import { ForecastQuerySchema } from "../forecast-contract";

const id = "7b8f2a4e-1c3d-4e5f-8a9b-0c1d2e3f4a5b";
const ok = (v: unknown) => ForecastQuerySchema.safeParse(v).success;

describe("ForecastQuerySchema", () => {
  it("applies defaults", () => {
    expect(ForecastQuerySchema.parse({})).toMatchObject({ owner: [], group: "none" });
  });
  it("accepts valid input including category=none", () => {
    expect(ok({ category: "none", month: "2026-12", owner: [id], team: id, group: "category" })).toBe(true);
    expect(ok({ category: "pots" })).toBe(true);
  });
  it("rejects bad month, category, tz and long owner lists", () => {
    expect(ok({ month: "2026-13" })).toBe(false);
    expect(ok({ month: "2026-1" })).toBe(false);
    expect(ok({ category: "Pots!" })).toBe(false);
    expect(ok({ tz: "x".repeat(65) })).toBe(false);
    expect(ok({ owner: Array(51).fill(id) })).toBe(false);
    expect(ok({ owner: ["nope"] })).toBe(false);
  });
});
