import { NextResponse } from "next/server";
import {
  captureMatchRequestSchema,
  type CaptureAccountMatch,
  type CaptureMatchResponse,
} from "@/lib/crm/capture/contract";
import { sameCity } from "@/lib/crm/atlas/normalize";
import { captureRpcError } from "@/lib/crm/capture/errors.server";
import { crmGuard } from "@/lib/crm/server/require-crm-auth";
import { parseBody } from "@/lib/crm/setup/api.server";

export const dynamic = "force-dynamic";

/** A similar account in another known city is not a duplicate; exact matches always stay. */
const keep = (m: CaptureAccountMatch, city: string | undefined) => m.match === "exact" || sameCity(m.city, city) !== false;

/** POST /api/crm/capture/match: events.create -> rpc crm_capture_match (definer; hidden rows carry no id). */
export async function POST(request: Request) {
  const guard = await crmGuard("events", "create");
  if (guard instanceof NextResponse) return guard;
  const body = await parseBody(request, captureMatchRequestSchema);
  if (body instanceof NextResponse) return body;
  const { country, company, contact } = body.data;

  const { data, error } = await guard.supabase.rpc("crm_capture_match", {
    p_country: country,
    p_company: company,
    p_contact: contact ?? null,
  });
  if (error) return captureRpcError(error, "match");
  const raw = (data ?? {}) as Partial<CaptureMatchResponse>;
  const result: CaptureMatchResponse = {
    accounts: (raw.accounts ?? []).filter((m) => keep(m, company.city)),
    contacts: raw.contacts ?? [],
  };
  return NextResponse.json(result);
}
