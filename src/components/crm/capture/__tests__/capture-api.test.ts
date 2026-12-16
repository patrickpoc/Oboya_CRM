import { describe, expect, it } from "vitest";
import { ApiError } from "@/components/crm/common/api";
import { atlasErrorKey } from "../capture-api";

describe("atlasErrorKey", () => {
  it("maps known codes", () => {
    expect(atlasErrorKey(new ApiError(503, "busy", "x"))).toBe("busy");
    expect(atlasErrorKey(new ApiError(429, "rate_limited", "x"))).toBe("rate_limited");
  });
  it("keeps a reused capture key distinct from exists", () => {
    expect(atlasErrorKey(new ApiError(409, "capture_key_reused", "x"))).toBe("capture_key_reused");
    expect(atlasErrorKey(new ApiError(409, "exists", "x"))).toBe("exists");
  });
  it("falls back by status then unavailable", () => {
    expect(atlasErrorKey(new ApiError(503, "weird", "x"))).toBe("busy");
    expect(atlasErrorKey(new ApiError(409, "weird", "x"))).toBe("unavailable");
    expect(atlasErrorKey(new Error("x"))).toBe("unavailable");
  });
});
