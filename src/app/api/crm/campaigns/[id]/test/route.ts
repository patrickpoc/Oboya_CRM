import { NextResponse } from "next/server";
import {
  campaignDbError,
  invalidId,
  loadCampaign,
  notFound,
  rateLimited,
  renderCampaignSample,
  sampleUnsubscribeUrl,
} from "@/lib/crm/campaigns/api.server";
import { TestSendRequestSchema } from "@/lib/crm/campaigns/contract";
import { listUnsubscribeHeaders } from "@/lib/crm/campaigns/mail";
import { mailError } from "@/lib/crm/email/api-response";
import { resolveBridgeAccount } from "@/lib/crm/email/server";
import { sendMail } from "@/lib/crm/email/smtp";
import { crmGuard } from "@/lib/crm/server/require-crm-auth";
import { jsonError, parseBody, type IdParams } from "@/lib/crm/setup/api.server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * POST `{ recipients: string[1..5], locale }` -> `{ sent: number }`. Sends through the
 * caller's own mailbox (the campaign's sender). No recipient rows. 10 calls per 10 minutes.
 */
export async function POST(request: Request, { params }: IdParams) {
  const guard = await crmGuard("campaigns", "edit");
  if (guard instanceof NextResponse) return guard;
  const { id } = await params;
  const bad = invalidId(id);
  if (bad) return bad;
  const parsed = await parseBody(request, TestSendRequestSchema);
  if (parsed instanceof NextResponse) return parsed;
  const limited = await rateLimited(guard.supabase, "campaigns.test", 10, 600);
  if (limited) return limited;

  try {
    const campaign = await loadCampaign(guard.supabase, id);
    if (!campaign) return notFound();
    if (!campaign.sender_account_id) return jsonError(422, "sender_required", "sender_required");
    const rendered = await renderCampaignSample(guard.supabase, campaign, parsed.data.locale, sampleUnsubscribeUrl());
    if (!rendered) return jsonError(422, "en_template_required", "en_template_required");
    const mailbox = await resolveBridgeAccount(guard.supabase, guard.user.id, campaign.sender_account_id);
    if (!mailbox) return jsonError(422, "sender_required", "sender_required");

    const headers = listUnsubscribeHeaders(sampleUnsubscribeUrl(), mailbox.account.email);
    let sent = 0;
    for (const to of parsed.data.recipients) {
      await sendMail(mailbox.smtp, { to: [to], cc: [], subject: `[TEST] ${rendered.subject}`, text: rendered.text, html: rendered.html }, [], headers);
      sent++;
    }
    return NextResponse.json({ sent });
  } catch (error) {
    if (error && typeof error === "object" && ("responseCode" in error || "command" in error)) return mailError("Campaign test send", error);
    return campaignDbError(error as { code?: string; message?: string }, "Campaign test send");
  }
}
