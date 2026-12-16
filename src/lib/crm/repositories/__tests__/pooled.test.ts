import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { accountConfig } from "@/lib/crm/objects/account";
import { leadConfig } from "@/lib/crm/objects/lead";
import type { ListQuery } from "@/lib/crm/objects/types";
import { baseQuery } from "../object-repository";

function recorder() {
  const calls: Array<[string, unknown[]]> = [];
  const b: Record<string, unknown> = new Proxy(
    {},
    { get: (_t, name: string) => (...args: unknown[]) => (calls.push([name, args]), b) }
  );
  return { client: { from: () => b } as never, calls };
}

const query = { view: "all", filters: {}, q: "", page: 0, pageSize: 25 } as unknown as ListQuery;
const ctx = { userId: "u1" } as never;
const pooledFilter = (calls: Array<[string, unknown[]]>) => calls.some(([n, a]) => n === "is" && a[0] === "pooled_at");

describe("baseQuery pooled accounts", () => {
  it("hides pooled accounts from lists", () => {
    const r = recorder();
    baseQuery(r.client, accountConfig, query, ctx, null);
    expect(pooledFilter(r.calls)).toBe(true);
  });

  it("keeps them for reports (includePooled)", () => {
    const r = recorder();
    baseQuery(r.client, accountConfig, query, ctx, null, { includePooled: true });
    expect(pooledFilter(r.calls)).toBe(false);
  });

  it("never filters other objects", () => {
    const r = recorder();
    baseQuery(r.client, leadConfig, query, ctx, null);
    expect(pooledFilter(r.calls)).toBe(false);
  });
});
