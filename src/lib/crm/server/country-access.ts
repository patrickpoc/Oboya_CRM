import "server-only";

import type { CrmCountry } from "@/lib/crm/countries";
import type { CrmSupabaseClient } from "@/lib/supabase/server";

export type CountryAccess = {
  /** Open countries the person may work in, in the CRM's order. super_admin: every open country. */
  countries: CrmCountry[];
  /** The country they open first (marked by the admin); null when none is marked. */
  defaultCode: string | null;
};

type CountryRow = { code: string; name: string; active: boolean; sort_order: number };

/** User-scoped client: RLS lets everybody read the countries and their own access rows. */
export async function loadCountryAccess(
  supabase: CrmSupabaseClient,
  user: { id: string; role: string }
): Promise<CountryAccess> {
  if (user.role === "super_admin") {
    const { data, error } = await supabase
      .from("crm_countries")
      .select("code, name, active, sort_order")
      .eq("active", true)
      .order("sort_order")
      .returns<CountryRow[]>();
    if (error) throw error;
    return { countries: (data ?? []).map(({ code, name }) => ({ code, name })), defaultCode: null };
  }

  const { data, error } = await supabase
    .from("crm_user_countries")
    .select("country_code, is_default, country:crm_countries!inner(code, name, active, sort_order)")
    .eq("user_id", user.id)
    .returns<Array<{ country_code: string; is_default: boolean; country: CountryRow | CountryRow[] }>>();
  if (error) throw error;

  const rows = (data ?? [])
    .map((r) => ({ is_default: r.is_default, country: Array.isArray(r.country) ? r.country[0] : r.country }))
    .filter((r) => r.country?.active)
    .sort((a, b) => a.country.sort_order - b.country.sort_order);
  return {
    countries: rows.map((r) => ({ code: r.country.code, name: r.country.name })),
    defaultCode: rows.find((r) => r.is_default)?.country.code ?? null,
  };
}