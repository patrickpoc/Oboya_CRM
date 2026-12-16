import { NextResponse } from "next/server";
import { crmGuard } from "@/lib/crm/server/require-crm-auth";
import { dbErrorResponse, jsonError, parseBody } from "@/lib/crm/setup/api.server";
import { countryCreateSchema, type SetupCountry, type SetupCountryUser } from "@/lib/crm/setup/countries";

export const dynamic = "force-dynamic";

type RoleJoin = { label: string } | { label: string }[] | null;

/** GET /api/crm/countries: the countries and, for each person, the countries they work in. */
export async function GET() {
  const guard = await crmGuard("setup_users", "view");
  if (guard instanceof NextResponse) return guard;
  // Who works where is access data: super admins only (the database also hides other people's rows).
  if (guard.user.role !== "super_admin") return jsonError(403, "forbidden", "Forbidden");

  const [countries, users, access] = await Promise.all([
    guard.supabase.from("crm_countries").select("code, name, active, sort_order").order("sort_order").order("code"),
    guard.supabase.from("crm_users").select("id, full_name, email, role, status, crm_roles(label)").order("full_name"),
    guard.supabase.from("crm_user_countries").select("user_id, country_code, is_default"),
  ]);
  const error = countries.error ?? users.error ?? access.error;
  if (error) return dbErrorResponse(error, "Countries read");

  const byUser = new Map<string, { codes: string[]; def: string | null }>();
  for (const row of access.data ?? []) {
    const entry = byUser.get(row.user_id) ?? { codes: [], def: null };
    entry.codes.push(row.country_code);
    if (row.is_default) entry.def = row.country_code;
    byUser.set(row.user_id, entry);
  }
  const out: SetupCountryUser[] = (users.data ?? []).map((u) => {
    const role = u.crm_roles as RoleJoin;
    const entry = byUser.get(u.id);
    return {
      id: u.id,
      fullName: u.full_name,
      email: u.email,
      role: u.role,
      roleLabel: (Array.isArray(role) ? role[0]?.label : role?.label) ?? u.role,
      status: u.status,
      allCountries: u.role === "super_admin",
      countries: entry?.codes.sort() ?? [],
      defaultCode: entry?.def ?? null,
    };
  });
  const list: SetupCountry[] = (countries.data ?? []).map((c) => ({
    code: c.code,
    name: c.name,
    active: c.active,
    sortOrder: c.sort_order,
  }));
  return NextResponse.json({ countries: list, users: out });
}

export async function POST(request: Request) {
  const guard = await crmGuard("setup_users", "create");
  if (guard instanceof NextResponse) return guard;
  if (guard.user.role !== "super_admin") return jsonError(403, "forbidden", "Forbidden");
  const body = await parseBody(request, countryCreateSchema);
  if (body instanceof NextResponse) return body;

  const { data: last } = await guard.supabase
    .from("crm_countries")
    .select("sort_order")
    .order("sort_order", { ascending: false })
    .limit(1)
    .maybeSingle();
  const { data, error } = await guard.supabase
    .from("crm_countries")
    .insert({ code: body.data.code, name: body.data.name, active: true, sort_order: (last?.sort_order ?? 0) + 10 })
    .select("code, name, active, sort_order")
    .single();
  if (error) return dbErrorResponse(error, "Country create");
  return NextResponse.json(
    { country: { code: data.code, name: data.name, active: data.active, sortOrder: data.sort_order } satisfies SetupCountry },
    { status: 201 }
  );
}