import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { ForecastView } from "@/components/crm/dashboard/ForecastView";
import { AccessDenied } from "@/components/crm/permissions/AccessDenied";
import { loadForecastFilterOptions } from "@/lib/crm/opportunities/forecast-query";
import { requireCrmAuth } from "@/lib/crm/server/require-crm-auth";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("forecasting");
  return { title: t("title") };
}

/** 12-month forecast of open opportunities by close month. RLS scopes every number. */
export default async function ForecastingPage() {
  const { supabase, user, can } = await requireCrmAuth();
  if (!can("opportunities")) return <AccessDenied />;

  const options = await loadForecastFilterOptions(supabase);
  return <ForecastView options={options} meId={user.id} />;
}
