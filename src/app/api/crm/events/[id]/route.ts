import { NextResponse } from "next/server";
import { eventPatchSchema } from "@/lib/crm/events/api-contract";
import { deleteEvent, getEvent, updateEvent } from "@/lib/crm/events/repository";
import { errorResponse, invalid, isRecordId, notFound, readJson } from "@/lib/crm/objects/route-helpers";
import { crmGuard } from "@/lib/crm/server/require-crm-auth";

type Ctx = { params: Promise<{ id: string }> };

/** GET /api/crm/events/:id — event with the members the caller can see. */
export async function GET(_request: Request, { params }: Ctx) {
  const guard = await crmGuard("events", "view");
  if (guard instanceof NextResponse) return guard;
  const { id } = await params;
  if (!isRecordId(id)) return notFound();
  try {
    const detail = await getEvent(guard.supabase, id);
    return detail ? NextResponse.json(detail) : notFound();
  } catch (error) {
    return errorResponse(error, "event get");
  }
}

/** PATCH /api/crm/events/:id — events.edit (RLS: owner scope). */
export async function PATCH(request: Request, { params }: Ctx) {
  const guard = await crmGuard("events", "edit");
  if (guard instanceof NextResponse) return guard;
  const { id } = await params;
  if (!isRecordId(id)) return notFound();
  const body = eventPatchSchema.safeParse(await readJson(request));
  if (!body.success) return invalid();
  try {
    if (!(await updateEvent(guard.supabase, guard.user.id, id, body.data))) return notFound();
    const detail = await getEvent(guard.supabase, id);
    return detail ? NextResponse.json(detail) : notFound();
  } catch (error) {
    return errorResponse(error, "event update");
  }
}

/** DELETE /api/crm/events/:id — soft delete, events.delete. */
export async function DELETE(_request: Request, { params }: Ctx) {
  const guard = await crmGuard("events", "delete");
  if (guard instanceof NextResponse) return guard;
  const { id } = await params;
  if (!isRecordId(id)) return notFound();
  try {
    return (await deleteEvent(guard.supabase, id)) ? NextResponse.json({ ok: true }) : notFound();
  } catch (error) {
    return errorResponse(error, "event delete");
  }
}
