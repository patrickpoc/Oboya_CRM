import { NextResponse } from "next/server";
import { assignAccount } from "@/lib/crm/account-pool/repository";
import { parseBody, poolErrorResponse } from "@/lib/crm/account-pool/route-helpers";
import { poolAssignSchema } from "@/lib/crm/account-pool/schemas";
import { isRecordId, notFound } from "@/lib/crm/objects/route-helpers";
import { crmGuard } from "@/lib/crm/server/require-crm-auth";

/** POST /api/crm/accounts/:id/assign — account_pool.edit; assigning a locked former owner counts as approval. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const guard = await crmGuard("account_pool", "edit");
  if (guard instanceof NextResponse) return guard;
  const { id } = await params;
  if (!isRecordId(id)) return notFound();
  const body = await parseBody(request, poolAssignSchema);
  if (body instanceof NextResponse) return body;
  try {
    await assignAccount(guard.supabase, id, body.userId);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return poolErrorResponse(error, "assign");
  }
}
