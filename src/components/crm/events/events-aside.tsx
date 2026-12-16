import "server-only";

import { listRecordEvents } from "@/lib/crm/events/repository";
import type { EventMemberObject } from "@/lib/crm/events/api-contract";
import type { CrmModule, CrmAction } from "@/lib/crm/types";
import type { CrmSupabaseClient } from "@/lib/supabase/server";
import { RecordEventsCard } from "./RecordEventsCard";

/** `asideSlot` for account/contact/lead pages: null without events.view (or when events cannot be read). */
export async function eventsAside(
  supabase: CrmSupabaseClient,
  can: (module: CrmModule, action: CrmAction) => boolean,
  object: EventMemberObject,
  id: string
) {
  if (!can("events", "view")) return null;
  const events = await listRecordEvents(supabase, object, id).catch(() => null);
  return events ? <RecordEventsCard events={events} /> : null;
}
