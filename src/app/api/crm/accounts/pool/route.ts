import { NextResponse } from "next/server";
import { listPool } from "@/lib/crm/account-pool/repository";
import { poolErrorResponse } from "@/lib/crm/account-pool/route-helpers";
import { crmGuard } from "@/lib/crm/server/require-crm-auth";

/** GET /api/crm/accounts/pool — pooled accounts (account_pool.view; RLS scopes the rows). */
export async function GET() {
  const guard = await crmGuard("account_pool", "view");
  if (guard instanceof NextResponse) return guard;
  try {
    return NextResponse.json({ rows: await listPool(guard.supabase, guard.user.id) });
  } catch (error) {
    return poolErrorResponse(error, "list");
  }
}
