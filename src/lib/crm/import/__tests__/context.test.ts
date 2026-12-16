import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { loadImportContext } from "../context.server";

type Call = [string, ...unknown[]];

/** Chainable stand-in for the Supabase query builder that records every filter. */
function fakeClient(calls: Record<string, Call[]>) {
  return {
    from(table: string) {
      const log = (calls[table] ??= []);
      const b: Record<string, unknown> = {};
      const result = { data: [], error: null };
      for (const m of ["select", "eq", "is", "order", "range"]) {
        b[m] = (...a: unknown[]) => {
          log.push([m, ...a]);
          return b;
        };
      }
      b.returns = () => b;
      b.then = (res: (v: unknown) => unknown) => Promise.resolve(result).then(res);
      return b;
    },
  };
}

describe("loadImportContext", () => {
  it("never offers pooled accounts as match candidates", async () => {
    const calls: Record<string, Call[]> = {};
    await loadImportContext(fakeClient(calls) as never, "u1");
    const filters = calls.crm_accounts.filter((c) => c[0] === "is").map((c) => c.slice(1));
    expect(filters).toContainEqual(["deleted_at", null]);
    expect(filters).toContainEqual(["pooled_at", null]);
  });
});
