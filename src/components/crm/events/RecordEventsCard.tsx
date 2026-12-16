import Link from "next/link";
import { CalendarDays } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import type { CrmEvent } from "@/lib/crm/events/api-contract";

/** Events a record was captured at. Rendered in the record page aside (account, contact, lead). */
export function RecordEventsCard({ events }: { events: Array<Pick<CrmEvent, "id" | "name" | "type" | "startsOn" | "location">> }) {
  const t = useTranslations("events");
  const format = useFormatter();
  return (
    <section className="rounded-xl border border-border/60 bg-white p-4">
      <h2 className="mb-2 flex items-center gap-2 font-display text-sm font-semibold text-oboya-blue-dark">
        <CalendarDays className="size-4 text-oboya-blue" />
        {t("recordCard.title")}
      </h2>
      {events.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("recordCard.empty")}</p>
      ) : (
        <ul className="space-y-2">
          {events.map((e) => (
            <li key={e.id} className="min-w-0 text-sm">
              <Link href={`/events/${e.id}`} className="font-medium break-words text-oboya-blue hover:underline">
                {e.name}
              </Link>
              <p className="text-xs text-muted-foreground">
                {[
                  t(`type.${e.type}`),
                  e.startsOn ? format.dateTime(new Date(`${e.startsOn}T00:00:00`), { dateStyle: "medium" }) : null,
                  e.location,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
