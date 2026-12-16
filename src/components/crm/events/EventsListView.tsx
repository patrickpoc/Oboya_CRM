"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Plus } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { FilterBar, FilterSelect, FilterTabs, SearchInput } from "@/components/crm/common/FilterBar";
import { EmptyState } from "@/components/crm/common/states";
import { DataTable, type DataTableColumn } from "@/components/crm/data-table/DataTable";
import { Button } from "@/components/ui/button";
import { useCrm } from "@/contexts/CrmContext";
import { EVENT_PERIODS, EVENT_TYPES, type CrmEvent, type EventListQuery } from "@/lib/crm/events/api-contract";
import { eventsQueryString, EVENTS_PAGE_SIZE } from "@/lib/crm/events/query";
import type { Option } from "@/lib/crm/objects/types";
import { EventFormDrawer } from "./EventFormDrawer";

/** Events list: URL-driven filters (search, type, period), cards below md. */
export function EventsListView({ items, total, query, entities }: { items: CrmEvent[]; total: number; query: EventListQuery; entities: Option[] }) {
  const t = useTranslations("events");
  const format = useFormatter();
  const router = useRouter();
  const { can } = useCrm();
  const [search, setSearch] = useState(query.q ?? "");
  const [creating, setCreating] = useState(false);

  const go = (patch: Partial<EventListQuery>) => {
    const qs = eventsQueryString({ ...query, page: 1, ...patch });
    router.replace(qs ? `/events?${qs}` : "/events");
  };

  useEffect(() => {
    if (search.trim() === (query.q ?? "")) return;
    const timer = setTimeout(() => {
      const qs = eventsQueryString({ ...query, q: search.trim() || undefined, page: 1 });
      router.replace(qs ? `/events?${qs}` : "/events");
    }, 300);
    return () => clearTimeout(timer);
  }, [search, query, router]);

  const date = (iso: string | null) => (iso ? format.dateTime(new Date(`${iso}T00:00:00`), { dateStyle: "medium" }) : "—");
  const filtered = !!query.q || !!query.type || query.period !== "upcoming";

  const columns: DataTableColumn<CrmEvent>[] = [
    {
      key: "name",
      header: t("fields.name"),
      cell: (e) => (
        <Link href={`/events/${e.id}`} className="font-medium text-oboya-blue hover:underline" onClick={(ev) => ev.stopPropagation()}>
          {e.name}
        </Link>
      ),
    },
    { key: "type", header: t("fields.type"), cell: (e) => t(`type.${e.type}`) },
    {
      key: "dates",
      header: t("fields.startsOn"),
      cell: (e) => (e.endsOn && e.endsOn !== e.startsOn ? `${date(e.startsOn)} – ${date(e.endsOn)}` : date(e.startsOn)),
    },
    { key: "location", header: t("fields.location"), cell: (e) => e.location ?? "—" },
    { key: "owner", header: t("fields.owner"), cell: (e) => e.ownerName ?? "—" },
    { key: "members", header: t("fields.members"), cell: (e) => e.memberCount },
  ];

  return (
    <div className="space-y-3">
      <FilterBar
        showReset={filtered}
        onReset={() => {
          setSearch("");
          router.replace("/events");
        }}
      >
        <SearchInput value={search} onChange={setSearch} placeholder={t("list.searchPlaceholder")} />
        <FilterSelect
          label={t("list.filterType")}
          allLabel={t("list.filterType")}
          value={query.type ?? ""}
          onChange={(type) => go({ type: EVENT_TYPES.find((v) => v === type) })}
          options={EVENT_TYPES.map((v) => ({ value: v, label: t(`type.${v}`) }))}
        />
        <FilterTabs
          value={query.period}
          onChange={(period) => go({ period: period as EventListQuery["period"] })}
          options={EVENT_PERIODS.map((v) => ({ value: v, label: t(`list.period.${v}`) }))}
        />
        {can("events", "create") ? (
          <Button size="sm" className="rounded-full bg-oboya-blue text-white hover:bg-oboya-blue/90 sm:ml-auto" onClick={() => setCreating(true)}>
            <Plus />
            {t("list.new")}
          </Button>
        ) : null}
      </FilterBar>
      <p className="text-xs text-muted-foreground">{t("list.count", { count: total })}</p>
      <DataTable
        data={items}
        columns={columns}
        getRowId={(e) => e.id}
        mobileLayout="cards"
        onRowClick={(e) => router.push(`/events/${e.id}`)}
        emptyState={<EmptyState title={filtered ? t("list.emptyFiltered") : t("list.empty")} />}
        server={{
          total,
          page: query.page - 1,
          pageSize: EVENTS_PAGE_SIZE,
          sortKey: null,
          sortDir: "asc",
          onChange: (next) => go({ page: next.page + 1 }),
        }}
      />
      {creating ? <EventFormDrawer open event={null} entities={entities} onClose={() => setCreating(false)} /> : null}
    </div>
  );
}
