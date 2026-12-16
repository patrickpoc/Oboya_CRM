import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { CampaignEditor } from "@/components/crm/campaigns/CampaignEditor";
import { loadEditorData } from "@/components/crm/campaigns/editor-data.server";
import { AccessDenied } from "@/components/crm/permissions/AccessDenied";
import { requireCrmAuth } from "@/lib/crm/server/require-crm-auth";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("campaigns");
  return { title: t("new") };
}

export default async function NewCampaignPage() {
  const { can, supabase, user } = await requireCrmAuth();
  if (!can("campaigns", "view") || !can("campaigns", "create")) return <AccessDenied />;
  const data = await loadEditorData(supabase, user.id, null);
  return (
    <div className="mx-auto max-w-5xl">
      <CampaignEditor data={data} canEdit canDelete={false} />
    </div>
  );
}
