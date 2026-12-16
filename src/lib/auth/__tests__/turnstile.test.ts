import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { getTurnstileConfig } from "../turnstile";

const OFF = { enabled: false, siteKey: null };

describe("getTurnstileConfig", () => {
  it.each(["true", "1", "TRUE", " True "])("enables for flag %j with a key", (flag) => {
    expect(getTurnstileConfig({ TURNSTILE_ENABLED: flag, TURNSTILE_SITE_KEY: " k " })).toEqual({
      enabled: true,
      siteKey: "k",
    });
  });

  it.each(["false", "0", "", "yes"])("is off for flag %j", (flag) => {
    expect(getTurnstileConfig({ TURNSTILE_ENABLED: flag, TURNSTILE_SITE_KEY: "k" })).toEqual(OFF);
  });

  it("is off when the flag is unset", () => {
    expect(getTurnstileConfig({ TURNSTILE_SITE_KEY: "k" })).toEqual(OFF);
  });

  it.each([undefined, "", "   "])("is off when the key is %j", (key) => {
    expect(getTurnstileConfig({ TURNSTILE_ENABLED: "true", TURNSTILE_SITE_KEY: key })).toEqual(OFF);
  });
});
