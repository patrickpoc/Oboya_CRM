import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { SuppressionsView } from "@/components/crm/campaigns/SuppressionsView";
import { AccessDenied } from "@/components/crm/permissions/AccessDenied";
import { requireCrmAuth } from "@/lib/crm/server/require-crm-auth";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("campaigns");
  return { title: t("suppressions.title") };
}

export default async function SuppressionsPage() {
  const { can } = await requireCrmAuth();
  if (!can("campaigns", "view")) return <AccessDenied />;
  return (
    <div className="mx-auto max-w-5xl">
      <SuppressionsView canEdit={can("campaigns", "edit")} canDelete={can("campaigns", "delete")} />
    </div>
  );
}
