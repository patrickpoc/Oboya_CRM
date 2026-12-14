import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { CampaignsListView } from "@/components/crm/campaigns/CampaignsListView";
import { listCampaignRows } from "@/components/crm/campaigns/editor-data.server";
import { CrmPageHeader } from "@/components/crm/layout/CrmPageHeader";
import { AccessDenied } from "@/components/crm/permissions/AccessDenied";
import { requireCrmAuth } from "@/lib/crm/server/require-crm-auth";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("campaigns");
  return { title: t("title") };
}

export default async function CampaignsPage() {
  const { can, supabase } = await requireCrmAuth();
  if (!can("campaigns", "view")) return <AccessDenied />;
  const t = await getTranslations("campaigns");
  const rows = await listCampaignRows(supabase);
  return (
    <div className="mx-auto max-w-7xl">
      <CrmPageHeader title={t("title")} description={t("description")} />
      <CampaignsListView rows={rows} />
    </div>
  );
}
