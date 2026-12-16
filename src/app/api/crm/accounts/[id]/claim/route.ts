import { NextResponse } from "next/server";
import { claimAccount } from "@/lib/crm/account-pool/repository";
import { parseBody, poolErrorResponse } from "@/lib/crm/account-pool/route-helpers";
import { poolClaimSchema } from "@/lib/crm/account-pool/schemas";
import { isRecordId, notFound } from "@/lib/crm/objects/route-helpers";
import { crmGuard } from "@/lib/crm/server/require-crm-auth";

/** POST /api/crm/accounts/:id/claim — account_pool.create; the RPC also needs accounts.edit and enforces the reclaim lock. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const guard = await crmGuard("account_pool", "create");
  if (guard instanceof NextResponse) return guard;
  const { id } = await params;
  if (!isRecordId(id)) return notFound();
  const body = await parseBody(request, poolClaimSchema);
  if (body instanceof NextResponse) return body;
  try {
    await claimAccount(guard.supabase, id);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return poolErrorResponse(error, "claim");
  }
}
