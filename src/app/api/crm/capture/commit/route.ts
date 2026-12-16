import { NextResponse } from "next/server";
import { captureCommitRequestSchema, captureCommitResponseSchema } from "@/lib/crm/capture/contract";
import { captureRpcError } from "@/lib/crm/capture/errors.server";
import { crmGuard } from "@/lib/crm/server/require-crm-auth";
import { jsonError, parseBody } from "@/lib/crm/setup/api.server";

export const dynamic = "force-dynamic";

/** POST /api/crm/capture/commit: events.create -> rpc crm_capture_commit (one transaction, replay-safe by captureKey). */
export async function POST(request: Request) {
  const guard = await crmGuard("events", "create");
  if (guard instanceof NextResponse) return guard;
  const body = await parseBody(request, captureCommitRequestSchema);
  if (body instanceof NextResponse) return body;

  const { data, error } = await guard.supabase.rpc("crm_capture_commit", { p_payload: body.data });
  if (error) return captureRpcError(error, "commit");
  const parsed = captureCommitResponseSchema.safeParse(data);
  if (!parsed.success) {
    console.error("[crm capture] commit: unexpected RPC result");
    return jsonError(500, "unavailable", "Request failed");
  }
  return NextResponse.json(parsed.data);
}
