"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { FilterTabs } from "@/components/crm/common/FilterBar";
import { CrmPageHeader } from "@/components/crm/layout/CrmPageHeader";
import type { PoolAccountRow, PoolRequestRow } from "@/lib/crm/account-pool/repository";
import type { RecordLookups } from "@/lib/crm/objects/types";
import { PoolTable } from "./PoolTable";
import { RequestsTable } from "./RequestsTable";

export type PoolTab = "available" | "requests";

/** /accounts/pool: available accounts and reclaim requests (tab in the URL). */
export function AccountPoolPage({
  tab,
  accounts,
  requests,
  lookups,
  canClaim,
  canAssign,
  pendingCount,
}: {
  tab: PoolTab;
  accounts: PoolAccountRow[];
  requests: PoolRequestRow[];
  lookups: RecordLookups;
  canClaim: boolean;
  canAssign: boolean;
  pendingCount: number;
}) {
  const t = useTranslations("accountPool");
  const router = useRouter();

  return (
    <div className="space-y-4">
      <CrmPageHeader title={t("title")} description={t("description")} className="mb-0" />
      <FilterTabs
        value={tab}
        onChange={(value) => router.replace(value === "available" ? "/accounts/pool" : `/accounts/pool?tab=${value}`)}
        options={[
          { value: "available", label: t("tabs.available"), count: accounts.length },
          { value: "requests", label: t("tabs.requests"), count: pendingCount },
        ]}
      />
      {tab === "available" ? (
        <PoolTable rows={accounts} lookups={lookups} canClaim={canClaim} canAssign={canAssign} />
      ) : (
        <RequestsTable rows={requests} />
      )}
    </div>
  );
}
