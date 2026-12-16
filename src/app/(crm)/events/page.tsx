import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { EventsListView } from "@/components/crm/events/EventsListView";
import { CrmPageHeader } from "@/components/crm/layout/CrmPageHeader";
import { AccessDenied } from "@/components/crm/permissions/AccessDenied";
import { parseEventsQuery } from "@/lib/crm/events/query";
import { listEvents } from "@/lib/crm/events/repository";
import { getEntities } from "@/lib/crm/repositories/lookups";
import { requireCrmAuth } from "@/lib/crm/server/require-crm-auth";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("events");
  return { title: t("title") };
}

/** Events list: server-rendered from the URL, read through the user client (RLS = events.view). */
export default async function EventsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { can, supabase } = await requireCrmAuth();
  if (!can("events", "view")) return <AccessDenied />;
  const t = await getTranslations("events");
  const query = parseEventsQuery(await searchParams);
  const [{ items, total }, entities] = await Promise.all([listEvents(supabase, query), getEntities(supabase)]);
  return (
    <div className="mx-auto max-w-7xl">
      <CrmPageHeader title={t("title")} description={t("description")} />
      <EventsListView items={items} total={total} query={query} entities={entities} />
    </div>
  );
}
