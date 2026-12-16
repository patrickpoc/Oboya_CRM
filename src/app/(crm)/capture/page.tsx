import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { CaptureWorkspace } from "@/components/crm/capture/CaptureWorkspace";
import { CrmPageHeader } from "@/components/crm/layout/CrmPageHeader";
import { AccessDenied } from "@/components/crm/permissions/AccessDenied";
import { atlasTargets } from "@/lib/crm/atlas/env.server";
import { eventListQuerySchema } from "@/lib/crm/events/api-contract";
import { getEvent, listEvents } from "@/lib/crm/events/repository";
import { getUsers } from "@/lib/crm/repositories/lookups";
import { requireCrmAuth } from "@/lib/crm/server/require-crm-auth";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("capture");
  return { title: t("title") };
}

const LOCALE_COUNTRY: Record<string, string> = { "pt-BR": "BR", "zh-CN": "CN" };

/** Capture wizard: needs events.create. Lookups and the Atlas-enabled country codes (codes only) load here. */
export default async function CapturePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { can, supabase, user } = await requireCrmAuth();
  if (!can("events", "create")) return <AccessDenied />;
  const t = await getTranslations("capture");
  const sp = await searchParams;
  const eventParam = typeof sp.event === "string" ? sp.event : "";

  const [{ items: events }, users, preselected] = await Promise.all([
    listEvents(supabase, eventListQuerySchema.parse({ period: "upcoming", pageSize: 100 })),
    getUsers(supabase),
    /^[0-9a-f-]{36}$/i.test(eventParam) ? getEvent(supabase, eventParam) : Promise.resolve(null),
  ]);
  const eventList = preselected && !events.some((e) => e.id === preselected.event.id) ? [preselected.event, ...events] : events;
  const atlasCountries = Object.entries(atlasTargets(process.env))
    .filter(([, target]) => target.ok)
    .map(([cc]) => cc);

  return (
    <div className="mx-auto max-w-7xl">
      <CrmPageHeader title={t("title")} description={t("description")} />
      <CaptureWorkspace
        events={eventList.map((e) => ({ value: e.id, label: e.name }))}
        initialEventId={preselected?.event.id ?? ""}
        users={users.filter((u) => u.active && u.value !== user.id)}
        atlasCountries={atlasCountries}
        defaultCountry={LOCALE_COUNTRY[user.locale] ?? atlasCountries[0] ?? ""}
      />
    </div>
  );
}
