import "server-only";

import { NextResponse } from "next/server";
import type { z } from "zod";
import { RepositoryError, mapDbError } from "@/lib/crm/objects/errors";
import { invalid } from "@/lib/crm/objects/route-helpers";
import { poolErrorFromMessage } from "./errors";

/** Pool rule codes first (P0001 would otherwise collapse to a generic rule), then the shared DB mapper. */
export function poolErrorResponse(error: unknown, context: string) {
  if (error instanceof RepositoryError) {
    const pool = error.pg.code === "54000" ? poolErrorFromMessage("rate_limited") : poolErrorFromMessage(error.pg.message);
    if (pool) return NextResponse.json({ error: pool.code, code: pool.code }, { status: pool.status });
    const mapped = mapDbError(error.pg);
    if (mapped.status >= 500) console.error(`[crm account-pool] ${context}:`, error.pg.code);
    return NextResponse.json(mapped.body, { status: mapped.status });
  }
  console.error(`[crm account-pool] ${context}: unexpected`);
  return NextResponse.json({ error: "Request failed", code: "unavailable" }, { status: 500 });
}

/** Parses the JSON body (empty allowed) with zod; returns the data or a 400 response. */
export async function parseBody<S extends z.ZodType>(request: Request, schema: S): Promise<z.infer<S> | NextResponse> {
  const text = await request.text();
  let raw: unknown = {};
  if (text.trim()) {
    try {
      raw = JSON.parse(text);
    } catch {
      return invalid();
    }
  }
  const parsed = schema.safeParse(raw);
  return parsed.success ? parsed.data : invalid();
}
