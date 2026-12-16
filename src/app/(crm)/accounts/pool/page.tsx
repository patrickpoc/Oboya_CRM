import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { AccountPoolPage, type PoolTab } from "@/components/crm/account-pool/AccountPoolPage";
import { AccessDenied } from "@/components/crm/permissions/AccessDenied";
import { listPool, listRequests } from "@/lib/crm/account-pool/repository";
import { loadLookups } from "@/lib/crm/repositories/lookups";
import { requireCrmAuth } from "@/lib/crm/server/require-crm-auth";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("accountPool");
  return { title: t("title") };
}

export default async function AccountPoolRoute({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { supabase, user, can } = await requireCrmAuth();
  if (!can("account_pool", "view")) return <AccessDenied />;

  const raw = (await searchParams).tab;
  const tab: PoolTab = raw === "requests" ? "requests" : "available";
  const canDecide = can("account_pool", "edit");

  const [lookups, accounts, requests] = await Promise.all([
    loadLookups(supabase),
    listPool(supabase, user.id).catch((error) => {
      console.error("account pool list failed:", error);
      return [];
    }),
    listRequests(supabase, user.id, canDecide).catch((error) => {
      console.error("account pool requests failed:", error);
      return [];
    }),
  ]);

  return (
    <AccountPoolPage
      tab={tab}
      accounts={accounts}
      requests={requests}
      lookups={lookups}
      canClaim={can("account_pool", "create") && can("accounts", "edit")}
      canAssign={canDecide}
      pendingCount={requests.filter((r) => r.status === "pending").length}
    />
  );
}
