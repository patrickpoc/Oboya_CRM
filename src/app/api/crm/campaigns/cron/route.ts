import { NextResponse } from "next/server";
import { isCronAuthorized } from "@/lib/crm/industry-news/cron-auth";
import { runCampaignSend } from "@/lib/crm/server/admin-only/campaigns-send";
import { dbErrorResponse } from "@/lib/crm/setup/api.server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

/** Daily drain (Vercel Hobby): as many batches as fit in the 45 s budget. `Authorization: Bearer $CRON_SECRET`. */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) {
    return NextResponse.json({ error: "Cron not configured", code: "not_configured" }, { status: 503 });
  }
  if (!isCronAuthorized(request.headers.get("authorization"), secret)) {
    return NextResponse.json({ error: "Unauthorized", code: "unauthorized" }, { status: 401 });
  }
  try {
    return NextResponse.json({ run: await runCampaignSend({ maxBatches: Number.MAX_SAFE_INTEGER }) });
  } catch (error) {
    return dbErrorResponse(error as { code?: string; message?: string }, "Campaign cron run");
  }
}

export { GET as POST };
