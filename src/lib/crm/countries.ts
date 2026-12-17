/**
 * Countries the CRM runs in. One workspace per country: a person sees only the countries they were
 * given (crm_user_countries), super_admin sees all. The database enforces it (restrictive RLS,
 * migration 20261216000100); the "active country" below only decides which one a screen shows.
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

/** Cookie value for "all the countries I may work in" (people with more than one country). */
export const ALL_COUNTRIES = "ALL";

export type CountryScope = {
  /** The country new records go to and the one the pipeline/companies follow (always a real code, or null while they must choose). */
  active: string | null;
  /** The country lists are narrowed to; null = every country the person has (the database still enforces which ones). */
  scope: string | null;
  /** The person looks at all their countries at once. */
  viewAll: boolean;
};

/** Like pickActiveCountry, plus the "all my countries" view for people who have more than one. */
export function pickScope(
  accessible: readonly CrmCountry[],
  cookieValue: string | null | undefined,
  defaultCode?: string | null
): CountryScope {
  if (cookieValue?.toUpperCase() === ALL_COUNTRIES && accessible.length > 1) {
    const active = accessible.some((c) => c.code === defaultCode) ? (defaultCode as string) : accessible[0].code;
    return { active, scope: null, viewAll: true };
  }
  const active = pickActiveCountry(accessible, cookieValue);
  return { active, scope: active, viewAll: false };
}

/**
 * May this person register a record in `value`? Empty/unset is fine (the database fills it in); a super admin may use any country;
 * everybody else only the countries they work in. Used to answer with a clear message before the database refuses.
 */
export function canUseCountry(accessible: readonly CrmCountry[], isSuperAdmin: boolean, value: unknown): boolean {
  if (value === undefined || value === null || value === "") return true;
  if (typeof value !== "string") return false;
  return isSuperAdmin || accessible.some((c) => c.code === value.toUpperCase());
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