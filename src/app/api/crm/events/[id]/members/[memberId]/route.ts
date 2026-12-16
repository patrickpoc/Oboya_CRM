import { NextResponse } from "next/server";
import { unlinkMember } from "@/lib/crm/events/repository";
import { errorResponse, isRecordId, notFound } from "@/lib/crm/objects/route-helpers";
import { crmGuard } from "@/lib/crm/server/require-crm-auth";

/** DELETE /api/crm/events/:id/members/:memberId — soft unlink (the record itself is kept), events.edit. */
export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string; memberId: string }> }) {
  const guard = await crmGuard("events", "edit");
  if (guard instanceof NextResponse) return guard;
  const { id, memberId } = await params;
  if (!isRecordId(id) || !isRecordId(memberId)) return notFound();
  try {
    return (await unlinkMember(guard.supabase, id, memberId)) ? NextResponse.json({ ok: true }) : notFound();
  } catch (error) {
    return errorResponse(error, "member unlink");
  }
}
