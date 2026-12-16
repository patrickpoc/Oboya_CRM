import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { AccessDenied } from "@/components/crm/permissions/AccessDenied";
import { CountriesSetup } from "@/components/crm/setup/CountriesSetup";
import { requireCrmAuth } from "@/lib/crm/server/require-crm-auth";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("nav");
  return { title: t("countries") };
}

export default async function Page() {
  const { can, user } = await requireCrmAuth();
  // Who works where is access data: the same people who manage users, and only super admins see the page.
  if (!can("setup_users", "view") || user.role !== "super_admin") return <AccessDenied />;
  return <CountriesSetup />;
}