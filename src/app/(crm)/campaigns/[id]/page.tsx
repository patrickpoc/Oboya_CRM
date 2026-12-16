import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { CampaignEditor } from "@/components/crm/campaigns/CampaignEditor";
import { getCampaignRow, loadEditorData } from "@/components/crm/campaigns/editor-data.server";
import { AccessDenied } from "@/components/crm/permissions/AccessDenied";
import { isRecordId } from "@/lib/crm/objects/route-helpers";
import { requireCrmAuth } from "@/lib/crm/server/require-crm-auth";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("campaigns");
  return { title: t("singular") };
}

export default async function CampaignPage({ params }: { params: Promise<{ id: string }> }) {
  const { can, supabase, user } = await requireCrmAuth();
  if (!can("campaigns", "view")) return <AccessDenied />;
  const { id } = await params;
  if (!isRecordId(id)) notFound();
  const campaign = await getCampaignRow(supabase, id);
  if (!campaign) notFound();
  const data = await loadEditorData(supabase, user.id, campaign);
  return (
    <div className="mx-auto max-w-5xl">
      <CampaignEditor
        data={data}
        canEdit={can("campaigns", "edit")}
        canDelete={can("campaigns", "delete")}
      />
    </div>
  );
}
