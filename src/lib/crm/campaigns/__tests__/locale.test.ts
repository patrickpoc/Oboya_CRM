import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { COUNTRY_LOCALE, resolveCampaignLocale } from "../locale";

describe("resolveCampaignLocale", () => {
  it("contact locale wins", () => expect(resolveCampaignLocale("es", "CN", ["en", "es", "zh-CN"])).toBe("es"));
  it("maps countries", () => {
    expect(resolveCampaignLocale(null, "br")).toBe("pt-BR");
    expect(resolveCampaignLocale(null, "MX")).toBe("es");
    expect(resolveCampaignLocale("fr", "CN")).toBe("zh-CN");
    expect(resolveCampaignLocale(null, "DE")).toBe("en");
    expect(resolveCampaignLocale(undefined, null)).toBe("en");
  });
  it("falls back to en without a template", () => {
    expect(resolveCampaignLocale(null, "BR", ["en"])).toBe("en");
    expect(resolveCampaignLocale("es", null, ["en", "pt-BR"])).toBe("en");
  });
  it("mirrors the SQL crm_campaign_locale map", () => {
    const sql = readFileSync(join(process.cwd(), "supabase/migrations/20261214000200_crm_campaigns.sql"), "utf8");
    const fn = sql.slice(sql.indexOf("function public.crm_campaign_locale"));
    const start = fn.indexOf("as $$");
    const body = fn.slice(start, fn.indexOf("$$;", start + 5));
    const sqlMap: Record<string, string> = {};
    for (const m of body.matchAll(/in \(([^)]*)\) then '([^']+)'/g)) {
      for (const c of m[1].matchAll(/'([A-Z]{2})'/g)) sqlMap[c[1]] = m[2];
    }
    expect(Object.keys(sqlMap).length).toBeGreaterThan(20);
    expect(COUNTRY_LOCALE).toEqual(sqlMap);
  });
});
