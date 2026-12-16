import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { AuthCard } from "@/app/(auth)/_components/AuthCard";
import { requireCrmAuth } from "@/lib/crm/server/require-crm-auth";
import { CountryPicker } from "./CountryPicker";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("countries");
  return { title: t("pageTitle") };
}

/**
 * First screen after signing in for someone who works in more than one country (same idea as the Atlas
 * country page). One country is opened straight away; none shows who to ask for access.
 */
export default async function SelectCountryPage() {
  const { countries, activeCountry, defaultCountry, user } = await requireCrmAuth();
  const t = await getTranslations("countries");
  const shell = await getTranslations("shell");

  // A person with one country never sees this page: the layout opens it directly.
  if (activeCountry && countries.length === 1) redirect("/dashboard");

  return (
    <AuthCard brand={shell("crm")} title={countries.length ? t("title") : t("none")} subtitle={countries.length ? t("subtitle") : t("noneHelp")} className="max-w-lg">
      <CountryPicker countries={countries} current={activeCountry} defaultCode={defaultCountry} name={user.fullName || user.email} />
    </AuthCard>
  );
}