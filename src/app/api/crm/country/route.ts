import { NextResponse } from "next/server";
import { z } from "zod";
import { COUNTRY_COOKIE, COUNTRY_COOKIE_MAX_AGE } from "@/lib/crm/countries";
import { crmGuard } from "@/lib/crm/server/require-crm-auth";

const bodySchema = z.object({ code: z.string().trim().regex(/^[A-Za-z]{2}$/) }).strict();

/**
 * POST /api/crm/country { code } - opens the CRM on one of the countries the person may work in.
 * The cookie only says which country the screens show; what a person may read and write is decided by
 * the database (crm_user_countries + restrictive RLS), so a forged cookie shows nothing extra.
 */
export async function POST(request: Request) {
  const guard = await crmGuard();
  if (guard instanceof NextResponse) return guard;

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid input" }, { status: 400 });
  const code = parsed.data.code.toUpperCase();
  if (!guard.countries.some((c) => c.code === code)) {
    return NextResponse.json({ error: "Forbidden", code: "forbidden" }, { status: 403 });
  }

  const response = NextResponse.json({ ok: true, country: code });
  response.cookies.set(COUNTRY_COOKIE, code, {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
    maxAge: COUNTRY_COOKIE_MAX_AGE,
    secure: new URL(request.url).protocol === "https:",
  });
  return response;
}