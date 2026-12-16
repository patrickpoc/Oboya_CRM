/**
 * Countries the CRM runs in. One workspace per country: a person sees only the countries they were
 * given (crm_user_countries), super_admin sees all. The database enforces it (restrictive RLS,
 * migration 20261216000000); the "active country" below only decides which one a screen shows.
 * Pure helpers, no server imports.
 */

export type CrmCountry = { code: string; name: string };

/** The workspace the person picked (httpOnly, set by POST /api/crm/country; validated again on every request). */
export const COUNTRY_COOKIE = "crm_country";
export const COUNTRY_COOKIE_MAX_AGE = 60 * 60 * 24 * 30;

export const isCountryCode = (value: unknown): value is string => typeof value === "string" && /^[A-Z]{2}$/.test(value);

/**
 * The country a request works in: the cookie when it names a country the person still has, else the only
 * one they have; null when they must choose (several countries, none picked) or have none.
 */
export function pickActiveCountry(accessible: readonly CrmCountry[], cookieValue: string | null | undefined): string | null {
  const wanted = cookieValue?.toUpperCase();
  if (wanted && accessible.some((c) => c.code === wanted)) return wanted;
  if (accessible.length === 1) return accessible[0].code;
  return null;
}

/** The column that holds the country on each object table (the others have no country of their own). */
export const COUNTRY_COLUMN: Readonly<Record<string, string>> = {
  crm_leads: "country_code",
  crm_accounts: "country_code",
  crm_contacts: "country_code",
  crm_opportunities: "market",
  crm_activities: "market",
  crm_cases: "market",
};