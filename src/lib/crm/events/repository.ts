import "server-only";

import { RepositoryError } from "@/lib/crm/objects/errors";
import { getUsers } from "@/lib/crm/repositories/lookups";
import type { CrmSupabaseClient } from "@/lib/supabase/server";
import {
  type CrmEvent,
  type CrmEventMember,
  type EventCreate,
  type EventListQuery,
  type EventMemberObject,
  type EventPatch,
  type EventType,
} from "./api-contract";
import { latest, periodFilter, sanitizeSearch } from "./query";

/** Events read/write through the user-scoped client; RLS (events.* + record visibility) decides. */

type EventRow = {
  id: string;
  name: string;
  type: EventType;
  starts_on: string | null;
  ends_on: string | null;
  location: string | null;
  country_code: string | null;
  entity_id: string | null;
  description: string | null;
  owner_id: string;
  created_at: string;
  updated_at: string;
  members?: Array<{ count: number }> | null;
};

type MemberRow = {
  id: string;
  event_id: string;
  object: EventMemberObject;
  record_id: string;
  created_by: string | null;
  created_at: string;
};

const EVENT_COLUMNS =
  "id, name, type, starts_on, ends_on, location, country_code, entity_id, description, owner_id, created_at, updated_at, members:crm_event_members(count)";

function fail(error: { code?: string; message?: string }, context: string): never {
  throw new RepositoryError(error, context);
}

const toColumns = (input: EventCreate | EventPatch) => ({
  ...(input.name !== undefined && { name: input.name }),
  ...(input.type !== undefined && { type: input.type }),
  ...(input.startsOn !== undefined && { starts_on: input.startsOn || null }),
  ...(input.endsOn !== undefined && { ends_on: input.endsOn || null }),
  ...(input.location !== undefined && { location: input.location || null }),
  ...(input.countryCode !== undefined && { country_code: input.countryCode || null }),
  ...(input.entityId !== undefined && { entity_id: input.entityId || null }),
  ...(input.description !== undefined && { description: input.description || null }),
});

function toEvent(row: EventRow, owners: Map<string, string>): CrmEvent {
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    startsOn: row.starts_on,
    endsOn: row.ends_on,
    location: row.location,
    countryCode: row.country_code,
    entityId: row.entity_id,
    description: row.description,
    ownerId: row.owner_id,
    ownerName: owners.get(row.owner_id) ?? null,
    memberCount: row.members?.[0]?.count ?? 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function userNames(client: CrmSupabaseClient): Promise<Map<string, string>> {
  return new Map((await getUsers(client)).map((u) => [u.value, u.label]));
}

export async function listEvents(
  client: CrmSupabaseClient,
  query: EventListQuery,
  today = new Date().toISOString().slice(0, 10)
): Promise<{ items: CrmEvent[]; total: number }> {
  let request = client.from("crm_events").select(EVENT_COLUMNS, { count: "exact" }).is("deleted_at", null).is("members.deleted_at", null);
  const q = query.q ? sanitizeSearch(query.q) : "";
  if (q) request = request.or(`name.ilike.%${q}%,location.ilike.%${q}%`);
  if (query.type) request = request.eq("type", query.type);
  const period = periodFilter(query.period, today);
  if (period) request = request.or(period);
  const from = (query.page - 1) * query.pageSize;
  const upcoming = query.period === "upcoming";
  const { data, error, count } = await request
    .order("starts_on", { ascending: upcoming, nullsFirst: false })
    .order("name")
    .range(from, from + query.pageSize - 1);
  if (error) fail(error, "events list");
  const owners = await userNames(client);
  return { items: ((data ?? []) as unknown as EventRow[]).map((r) => toEvent(r, owners)), total: count ?? 0 };
}

/** Events a record was captured at (record card). Hidden events/members come back empty. */
export async function listRecordEvents(
  client: CrmSupabaseClient,
  object: EventMemberObject,
  recordId: string
): Promise<Array<Pick<CrmEvent, "id" | "name" | "type" | "startsOn" | "location">>> {
  const { data, error } = await client
    .from("crm_event_members")
    .select("event:crm_events!inner(id, name, type, starts_on, location, deleted_at)")
    .eq("object", object)
    .eq("record_id", recordId)
    .is("deleted_at", null)
    .is("event.deleted_at", null);
  if (error) fail(error, "record events");
  type Row = { event: { id: string; name: string; type: EventType; starts_on: string | null; location: string | null } | null };
  return ((data ?? []) as unknown as Row[])
    .flatMap((r) => (r.event ? [r.event] : []))
    .map((e) => ({ id: e.id, name: e.name, type: e.type, startsOn: e.starts_on, location: e.location }))
    .sort((a, b) => (b.startsOn ?? "").localeCompare(a.startsOn ?? ""));
}

async function memberNames(client: CrmSupabaseClient, rows: MemberRow[]): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  const tables = { account: ["crm_accounts", "name"], contact: ["crm_contacts", "full_name"], lead: ["crm_leads", "full_name, company"] } as const;
  await Promise.all(
    (Object.keys(tables) as EventMemberObject[]).map(async (object) => {
      const ids = rows.filter((r) => r.object === object).map((r) => r.record_id);
      if (ids.length === 0) return;
      const [table, columns] = tables[object];
      const { data, error } = await client.from(table).select(`id, ${columns}`).in("id", ids);
      if (error) fail(error, `member names ${object}`);
      for (const r of (data ?? []) as unknown as Array<Record<string, string | null>>) {
        const label = object === "lead" ? [r.full_name, r.company].filter(Boolean).join(" · ") : r.name ?? r.full_name;
        names.set(`${object}:${r.id}`, label ?? "");
      }
    })
  );
  return names;
}

/** Newest non-deleted activity per record. */
async function lastActivity(client: CrmSupabaseClient, rows: MemberRow[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  await Promise.all(
    (["account", "contact", "lead"] as const).map(async (object) => {
      const ids = rows.filter((r) => r.object === object).map((r) => r.record_id);
      if (ids.length === 0) return;
      const { data, error } = await client
        .from("crm_activities")
        .select("what_id, created_at")
        .eq("what_object", object)
        .in("what_id", ids)
        .is("deleted_at", null)
        .order("created_at", { ascending: false })
        .limit(5000);
      if (error) fail(error, `member activity ${object}`);
      for (const a of (data ?? []) as Array<{ what_id: string; created_at: string }>) {
        const key = `${object}:${a.what_id}`;
        out.set(key, latest(out.get(key), a.created_at) ?? a.created_at);
      }
      if (object === "lead") {
        const leads = await client.from("crm_leads").select("id, last_activity_at").in("id", ids);
        if (leads.error) fail(leads.error, "member lead activity");
        for (const l of (leads.data ?? []) as Array<{ id: string; last_activity_at: string | null }>) {
          const key = `lead:${l.id}`;
          const best = latest(out.get(key), l.last_activity_at);
          if (best) out.set(key, best);
        }
      }
    })
  );
  return out;
}

/** The event and its members, or null when missing/hidden. */
export async function getEvent(
  client: CrmSupabaseClient,
  id: string
): Promise<{ event: CrmEvent; members: CrmEventMember[] } | null> {
  const { data, error } = await client.from("crm_events").select(EVENT_COLUMNS).eq("id", id).is("deleted_at", null).is("members.deleted_at", null).maybeSingle();
  if (error) fail(error, "event get");
  if (!data) return null;
  const members = await client
    .from("crm_event_members")
    .select("id, event_id, object, record_id, created_by, created_at")
    .eq("event_id", id)
    .is("deleted_at", null)
    .order("created_at", { ascending: false });
  if (members.error) fail(members.error, "event members");
  const rows = (members.data ?? []) as MemberRow[];
  const [owners, names, activity] = await Promise.all([userNames(client), memberNames(client, rows), lastActivity(client, rows)]);
  return {
    event: toEvent(data as unknown as EventRow, owners),
    members: rows.map((m) => ({
      id: m.id,
      eventId: m.event_id,
      object: m.object,
      recordId: m.record_id,
      recordName: names.get(`${m.object}:${m.record_id}`) ?? null,
      capturedById: m.created_by,
      capturedByName: m.created_by ? (owners.get(m.created_by) ?? null) : null,
      capturedAt: m.created_at,
      lastActivityAt: activity.get(`${m.object}:${m.record_id}`) ?? null,
    })),
  };
}

export async function createEvent(client: CrmSupabaseClient, userId: string, input: EventCreate): Promise<string> {
  const { data, error } = await client
    .from("crm_events")
    .insert({ ...toColumns(input), owner_id: userId, created_by: userId })
    .select("id")
    .single();
  if (error) fail(error, "event create");
  return (data as { id: string }).id;
}

/** False when the event is missing or not editable (RLS filters the row out). */
export async function updateEvent(client: CrmSupabaseClient, userId: string, id: string, patch: EventPatch): Promise<boolean> {
  const { data, error } = await client
    .from("crm_events")
    .update({ ...toColumns(patch), updated_by: userId })
    .eq("id", id)
    .is("deleted_at", null)
    .select("id");
  if (error) fail(error, "event update");
  return (data?.length ?? 0) > 0;
}

/** Soft delete through the security-definer RPC (a plain UPDATE fails the SELECT policy for non-admins). False = not found. */
export async function deleteEvent(client: CrmSupabaseClient, id: string): Promise<boolean> {
  const { data, error } = await client.rpc("crm_event_soft_delete", { p_id: id });
  if (error) fail(error, "event delete");
  return data === true;
}

export async function unlinkMember(client: CrmSupabaseClient, eventId: string, memberId: string): Promise<boolean> {
  const { data, error } = await client.rpc("crm_event_member_unlink", { p_event: eventId, p_member: memberId });
  if (error) fail(error, "member unlink");
  return data === true;
}
