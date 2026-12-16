import { NextResponse } from "next/server";
import { decideRequest } from "@/lib/crm/account-pool/repository";
import { parseBody, poolErrorResponse } from "@/lib/crm/account-pool/route-helpers";
import { poolDecideSchema } from "@/lib/crm/account-pool/schemas";
import { isRecordId, notFound } from "@/lib/crm/objects/route-helpers";
import { crmGuard } from "@/lib/crm/server/require-crm-auth";

/** POST /api/crm/accounts/pool/requests/:id/decide — account_pool.edit; the RPC re-checks scope and requester. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const guard = await crmGuard("account_pool", "edit");
  if (guard instanceof NextResponse) return guard;
  const { id } = await params;
  if (!isRecordId(id)) return notFound();
  const body = await parseBody(request, poolDecideSchema);
  if (body instanceof NextResponse) return body;
  try {
    await decideRequest(guard.supabase, id, body.decision, body.note || null);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return poolErrorResponse(error, "decide");
  }
}
