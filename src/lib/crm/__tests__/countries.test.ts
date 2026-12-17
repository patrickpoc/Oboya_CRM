import { describe, expect, it } from "vitest";
import { ALL_COUNTRIES, canUseCountry, pickActiveCountry, pickScope } from "@/lib/crm/countries";

const BR = { code: "BR", name: "Brasil" };
const US = { code: "US", name: "United States" };
const AR = { code: "AR", name: "Argentina" };

describe("pickActiveCountry", () => {
  it("uses the cookie when the person still has that country, else the only one, else asks", () => {
    expect(pickActiveCountry([BR, US], "us")).toBe("US");
    expect(pickActiveCountry([BR, US], "ZA")).toBeNull();
    expect(pickActiveCountry([BR], undefined)).toBe("BR");
    expect(pickActiveCountry([BR, US], undefined)).toBeNull();
    expect(pickActiveCountry([], "BR")).toBeNull();
  });
});

describe("pickScope (all my countries)", () => {
  it("looks at every country with ALL, working in the default one", () => {
    expect(pickScope([BR, US, AR], ALL_COUNTRIES, "US")).toEqual({ active: "US", scope: null, viewAll: true });
    expect(pickScope([BR, US, AR], "all", null)).toEqual({ active: "BR", scope: null, viewAll: true });
  });

  it("ignores ALL for somebody with a single country or none, and a default they no longer have", () => {
    expect(pickScope([BR], ALL_COUNTRIES)).toEqual({ active: "BR", scope: "BR", viewAll: false });
    expect(pickScope([], ALL_COUNTRIES)).toEqual({ active: null, scope: null, viewAll: false });
    expect(pickScope([BR, US], ALL_COUNTRIES, "ZA")).toEqual({ active: "BR", scope: null, viewAll: true });
  });

  it("narrows to the picked country otherwise", () => {
    expect(pickScope([BR, US], "BR")).toEqual({ active: "BR", scope: "BR", viewAll: false });
    expect(pickScope([BR, US], undefined)).toEqual({ active: null, scope: null, viewAll: false });
  });
});
describe("canUseCountry (clear message before the database refuses)", () => {
  it("accepts nothing chosen, the countries the person has, and anything for a super admin", () => {
    expect(canUseCountry([BR], false, undefined)).toBe(true);
    expect(canUseCountry([BR], false, null)).toBe(true);
    expect(canUseCountry([BR], false, "")).toBe(true);
    expect(canUseCountry([BR, US], false, "us")).toBe(true);
    expect(canUseCountry([], true, "AR")).toBe(true);
  });

  it("refuses a country the person does not work in", () => {
    expect(canUseCountry([BR], false, "AR")).toBe(false);
    expect(canUseCountry([], false, "BR")).toBe(false);
    expect(canUseCountry([BR], false, 5)).toBe(false);
  });
});
