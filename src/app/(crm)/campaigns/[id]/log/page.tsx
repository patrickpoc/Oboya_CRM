import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { RecipientLog } from "@/components/crm/campaigns/RecipientLog";
import { getCampaignRow } from "@/components/crm/campaigns/editor-data.server";
import { AccessDenied } from "@/components/crm/permissions/AccessDenied";
import { isRecordId } from "@/lib/crm/objects/route-helpers";
import { requireCrmAuth } from "@/lib/crm/server/require-crm-auth";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("campaigns");
  return { title: t("log.title") };
}

export default async function CampaignLogPage({ params }: { params: Promise<{ id: string }> }) {
  const { can, supabase } = await requireCrmAuth();
  if (!can("campaigns", "view")) return <AccessDenied />;
  const { id } = await params;
  if (!isRecordId(id)) notFound();
  const campaign = await getCampaignRow(supabase, id);
  if (!campaign) notFound();
  return (
    <div className="mx-auto max-w-7xl">
      <RecipientLog campaignId={campaign.id} name={campaign.name} canExport={can("campaigns", "export")} />
    </div>
  );
}
