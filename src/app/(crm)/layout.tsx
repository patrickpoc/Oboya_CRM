import { redirect } from "next/navigation";
import { CrmShell } from "@/components/crm/layout/CrmShell";
import { requireCrmAuth } from "@/lib/crm/server/require-crm-auth";

export default async function CrmLayout({ children }: { children: React.ReactNode }) {
  const { user, permissions, countries, activeCountry, viewAll } = await requireCrmAuth();
  // Several countries and none picked yet, or none at all: the country page explains and lets them choose.
  if (!activeCountry) redirect("/select-country");
  return (
    <CrmShell user={user} permissions={permissions()} countries={countries} activeCountry={activeCountry} viewAll={viewAll}>
      {children}
    </CrmShell>
  );
}