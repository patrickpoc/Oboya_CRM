import { NextResponse } from "next/server";
import { eventCreateSchema, eventListQuerySchema } from "@/lib/crm/events/api-contract";
import { createEvent, listEvents } from "@/lib/crm/events/repository";
import { errorResponse, invalid, readJson } from "@/lib/crm/objects/route-helpers";
import { crmGuard } from "@/lib/crm/server/require-crm-auth";

/** GET /api/crm/events?q&type&period&page — events.view. */
export async function GET(request: Request) {
  const guard = await crmGuard("events", "view");
  if (guard instanceof NextResponse) return guard;
  const query = eventListQuerySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!query.success) return invalid();
  try {
    return NextResponse.json(await listEvents(guard.supabase, query.data));
  } catch (error) {
    return errorResponse(error, "events list");
  }
}

/** POST /api/crm/events — events.create; the caller becomes the owner. */
export async function POST(request: Request) {
  const guard = await crmGuard("events", "create");
  if (guard instanceof NextResponse) return guard;
  const body = eventCreateSchema.safeParse(await readJson(request));
  if (!body.success) return invalid();
  try {
    const id = await createEvent(guard.supabase, guard.user.id, body.data);
    return NextResponse.json({ id }, { status: 201 });
  } catch (error) {
    return errorResponse(error, "event create");
  }
}
