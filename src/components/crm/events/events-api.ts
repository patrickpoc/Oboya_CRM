"use client";

import { apiFetch } from "@/components/crm/common/api";
import type { EventCreate, EventPatch } from "@/lib/crm/events/api-contract";

export const createEventApi = (body: EventCreate) =>
  apiFetch<{ id: string }>("/api/crm/events", { method: "POST", body: JSON.stringify(body) });
export const updateEventApi = (id: string, body: EventPatch) =>
  apiFetch<unknown>(`/api/crm/events/${id}`, { method: "PATCH", body: JSON.stringify(body) });
export const deleteEventApi = (id: string) => apiFetch<{ ok: true }>(`/api/crm/events/${id}`, { method: "DELETE" });
export const unlinkMemberApi = (eventId: string, memberId: string) =>
  apiFetch<{ ok: true }>(`/api/crm/events/${eventId}/members/${memberId}`, { method: "DELETE" });
