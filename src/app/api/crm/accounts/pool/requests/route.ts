import { NextResponse } from "next/server";
import { listRequests, requestReclaim } from "@/lib/crm/account-pool/repository";
import { parseBody, poolErrorResponse } from "@/lib/crm/account-pool/route-helpers";
import { poolRequestCreateSchema, poolRequestsQuerySchema } from "@/lib/crm/account-pool/schemas";
import { invalid } from "@/lib/crm/objects/route-helpers";
import { canAccessUser } from "@/lib/crm/permissions/access-resolve";
import { crmGuard } from "@/lib/crm/server/require-crm-auth";

/** GET /api/crm/accounts/pool/requests — reclaim requests the caller may see (account_pool.view). */
export async function GET(request: Request) {
  const guard = await crmGuard("account_pool", "view");
  if (guard instanceof NextResponse) return guard;
  const query = poolRequestsQuerySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!query.success) return invalid();
  try {
    const canDecide = canAccessUser(guard.user, "account_pool", "edit", guard.matrix);
    return NextResponse.json({ rows: await listRequests(guard.supabase, guard.user.id, canDecide, query.data.status) });
  } catch (error) {
    return poolErrorResponse(error, "requests list");
  }
}

/** POST /api/crm/accounts/pool/requests — ask management to approve a reclaim (account_pool.create). */
export async function POST(request: Request) {
  const guard = await crmGuard("account_pool", "create");
  if (guard instanceof NextResponse) return guard;
  const body = await parseBody(request, poolRequestCreateSchema);
  if (body instanceof NextResponse) return body;
  try {
    await requestReclaim(guard.supabase, body.accountId, body.reason);
    return NextResponse.json({ ok: true }, { status: 201 });
  } catch (error) {
    return poolErrorResponse(error, "request reclaim");
  }
}
