import { NextResponse } from "next/server";
import { cancelRequest } from "@/lib/crm/account-pool/repository";
import { parseBody, poolErrorResponse } from "@/lib/crm/account-pool/route-helpers";
import { poolCancelSchema } from "@/lib/crm/account-pool/schemas";
import { isRecordId, notFound } from "@/lib/crm/objects/route-helpers";
import { crmGuard } from "@/lib/crm/server/require-crm-auth";

/** POST /api/crm/accounts/pool/requests/:id/cancel — account_pool.create; requester only (the RPC checks). */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const guard = await crmGuard("account_pool", "create");
  if (guard instanceof NextResponse) return guard;
  const { id } = await params;
  if (!isRecordId(id)) return notFound();
  const body = await parseBody(request, poolCancelSchema);
  if (body instanceof NextResponse) return body;
  try {
    await cancelRequest(guard.supabase, id);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return poolErrorResponse(error, "cancel");
  }
}
