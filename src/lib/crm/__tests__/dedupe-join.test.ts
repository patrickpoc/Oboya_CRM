import { describe, expect, it } from "vitest";
import { joinUnique } from "../dedupe-join";

describe("joinUnique", () => {
  it("dedupes case-insensitively keeping first casing", () => {
    expect(joinUnique(["CN", " cn ", "CN", "CN"])).toBe("CN");
    expect(joinUnique(["China", "CN", "", null, "china"])).toBe("China / CN");
  });
  it("returns empty string when nothing", () => {
    expect(joinUnique([undefined, " "])).toBe("");
  });
});
