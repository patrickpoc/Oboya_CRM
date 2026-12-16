// crm_verify_current_password: callable only by signed-in users, rate limited.
import { describe, expect, it } from "vitest";
import { testEnv } from "../support/env";
import { anon, as } from "./context";

describe("crm_verify_current_password", () => {
  it("anon cannot execute it", async () => {
    const { error } = await anon().rpc("crm_verify_current_password", { p_password: "x" });
    expect(error).not.toBeNull();
  });

  it("returns true for the right password", async () => {
    const { data, error } = await as("lucas").rpc("crm_verify_current_password", {
      p_password: testEnv().demoPassword,
    });
    expect(error).toBeNull();
    expect(data).toBe(true);
  });

  it("returns false for a wrong password and raises rate_limited on the 6th call", async () => {
    const db = as("pieter");
    for (let i = 0; i < 5; i++) {
      const { data, error } = await db.rpc("crm_verify_current_password", { p_password: "wrong-password" });
      expect(error).toBeNull();
      expect(data).toBe(false);
    }
    const { error } = await db.rpc("crm_verify_current_password", { p_password: "wrong-password" });
    expect(error?.code).toBe("P0429");
    expect(error?.message).toContain("rate_limited");
  });
});
