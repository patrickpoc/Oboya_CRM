"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { CrmProvider } from "@/contexts/CrmContext";
import { CrmCountryProvider } from "@/contexts/CrmCountryContext";
import { CrmSidebar } from "@/components/crm/layout/CrmSidebar";
import { CrmTopbar } from "@/components/crm/layout/CrmTopbar";
import { CrmPageTransition } from "@/components/crm/layout/CrmPageTransition";
import { CrmLoadingProvider } from "@/components/crm/layout/CrmLoadingContext";
import { CrmRouteDocumentTitle } from "@/components/crm/layout/CrmRouteDocumentTitle";
import { useNavCounts } from "@/components/crm/layout/use-nav-counts";
import { GlobalSearch } from "@/components/crm/search/GlobalSearch";
import type { NavCounts } from "@/lib/crm/navigation";
import type { CrmCountry } from "@/lib/crm/countries";
import type { CrmUser, ResolvedPermissions } from "@/lib/crm/types";

function CrmShellFrame({
  children,
  counts,
  search,
  countries,
  activeCountry,
  viewAll,
}: {
  children: React.ReactNode;
  counts?: NavCounts;
  search?: React.ReactNode;
  countries?: CrmCountry[];
  activeCountry?: string | null;
  viewAll?: boolean;
}) {
  const t = useTranslations("shell");
  const pathname = usePathname();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const polledCounts = useNavCounts();

  // Close the drawer on route change and on Escape.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- route change closes the mobile drawer
    setSidebarOpen(false);
  }, [pathname]);
  useEffect(() => {
    if (!sidebarOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setSidebarOpen(false);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [sidebarOpen]);

  return (
    <CrmLoadingProvider>
      <CrmRouteDocumentTitle />
      <div className="min-h-screen bg-oboya-soft-white">
        {/* first stop for keyboard users: jump over the sidebar and the top bar */}
        <a
          href="#main-content"
          className="sr-only z-[60] rounded-md bg-white px-3 py-2 text-sm font-medium text-oboya-blue-dark shadow focus:not-sr-only focus:fixed focus:left-3 focus:top-3"
        >
          {t("skipToContent")}
        </a>
        {sidebarOpen && (
          <button
            type="button"
            className="fixed inset-0 z-40 bg-oboya-blue-dark/40 lg:hidden"
            aria-label={t("closeNav")}
            onClick={() => setSidebarOpen(false)}
          />
        )}
        <CrmSidebar
          mobileOpen={sidebarOpen}
          onNavigate={() => setSidebarOpen(false)}
          counts={counts ?? polledCounts}
        />
        <div className="lg:pl-64">
          <CrmTopbar
            onMenuClick={() => setSidebarOpen(true)}
            menuOpen={sidebarOpen}
            search={search ?? <GlobalSearch />}
            countries={countries}
            activeCountry={activeCountry}
            viewAll={viewAll}
          />
          <main id="main-content" tabIndex={-1} className="p-4 outline-none sm:p-6">
            <CrmPageTransition>{children}</CrmPageTransition>
          </main>
        </div>
      </div>
    </CrmLoadingProvider>
  );
}

export function CrmShell({
  children,
  user,
  permissions,
  counts,
  search,
  countries,
  activeCountry,
  viewAll,
}: {
  children: React.ReactNode;
  user: CrmUser;
  permissions: ResolvedPermissions;
  /** Countries the person may work in, and the one on screen (switcher in the topbar). */
  countries?: CrmCountry[];
  activeCountry?: string | null;
  /** The person looks at all their countries at once. */
  viewAll?: boolean;
  /** Overrides the `/api/crm/nav-counts` poll (e.g. counts computed on the server). */
  counts?: NavCounts;
  /** Global search control for the topbar slot. */
  search?: React.ReactNode;
}) {
  return (
    <CrmProvider initialUser={user} initialPermissions={permissions}>
      <CrmCountryProvider value={activeCountry ?? null}>
      <CrmShellFrame counts={counts} search={search} countries={countries} activeCountry={activeCountry} viewAll={viewAll}>
        {children}
      </CrmShellFrame>
      </CrmCountryProvider>
    </CrmProvider>
  );
}
