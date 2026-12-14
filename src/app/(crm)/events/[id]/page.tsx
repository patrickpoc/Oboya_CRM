import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { EventDetail } from "@/components/crm/events/EventDetail";
import { AccessDenied } from "@/components/crm/permissions/AccessDenied";
import { getEvent } from "@/lib/crm/events/repository";
import { isRecordId } from "@/lib/crm/objects/route-helpers";
import { getEntities } from "@/lib/crm/repositories/lookups";
import { requireCrmAuth } from "@/lib/crm/server/require-crm-auth";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("events");
  return { title: t("singular") };
}

/** Event detail: overview and the captured records the caller can see. */
export default async function EventPage({ params }: { params: Promise<{ id: string }> }) {
  const { can, supabase } = await requireCrmAuth();
  if (!can("events", "view")) return <AccessDenied />;
  const { id } = await params;
  if (!isRecordId(id)) notFound();
  const [detail, entities] = await Promise.all([getEvent(supabase, id), getEntities(supabase)]);
  if (!detail) notFound();
  return (
    <div className="mx-auto max-w-7xl">
      <EventDetail event={detail.event} members={detail.members} entities={entities} />
    </div>
  );
}
