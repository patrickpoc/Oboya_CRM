import { CAMPAIGN_LOCALES, isCampaignLocale, type CampaignLocale } from "./contract";

/**
 * Country -> locale map. Must mirror SQL `crm_campaign_locale` (migration
 * 20261214000200_crm_campaigns.sql); a test parses the SQL and compares.
 */
export const COUNTRY_LOCALE: Readonly<Record<string, CampaignLocale>> = Object.fromEntries([
  ...["BR", "PT", "AO", "MZ"].map((c) => [c, "pt-BR"]),
  ...[
    "ES", "AR", "BO", "CL", "CO", "CR", "CU", "DO", "EC", "SV", "GQ", "GT", "HN",
    "MX", "NI", "PA", "PY", "PE", "PR", "UY", "VE",
  ].map((c) => [c, "es"]),
  ...["CN", "TW", "HK", "MO", "SG"].map((c) => [c, "zh-CN"]),
]);

/** Locale a contact should receive, before template availability is considered. */
export function campaignLocaleFor(contactLocale: string | null | undefined, countryCode: string | null | undefined): CampaignLocale {
  if (isCampaignLocale(contactLocale)) return contactLocale;
  return COUNTRY_LOCALE[(countryCode ?? "").trim().toUpperCase()] ?? "en";
}

/** Contact locale, else country map, else en; falls back to en when no template exists for it. */
export function resolveCampaignLocale(
  contactLocale: string | null | undefined,
  countryCode: string | null | undefined,
  availableLocales: readonly string[] = CAMPAIGN_LOCALES,
): CampaignLocale {
  const loc = campaignLocaleFor(contactLocale, countryCode);
  return availableLocales.includes(loc) ? loc : "en";
}
