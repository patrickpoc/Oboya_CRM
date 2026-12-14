import { isCampaignLocale, type CampaignLocale } from "./contract";

/** Shared by the cron/dispatch runner and the test-send route. */

export type FooterCopy = { reason: string; unsubscribe: string };

const FOOTER_FALLBACK: FooterCopy = {
  reason: "You are receiving this email because you are a contact of our company.",
  unsubscribe: "Unsubscribe",
};

/** Footer copy in the recipient locale (`campaigns.footer.*`), English when missing. */
export async function footerCopy(locale: string): Promise<FooterCopy> {
  const pick = (m: unknown): FooterCopy | null => {
    const f = (m as { default?: { footer?: Partial<FooterCopy> } })?.default?.footer;
    return f?.reason && f?.unsubscribe ? { reason: f.reason, unsubscribe: f.unsubscribe } : null;
  };
  const loc: CampaignLocale = isCampaignLocale(locale) ? locale : "en";
  try {
    const hit = pick(await import(`../../../../messages/${loc}/campaigns.json`));
    if (hit) return hit;
  } catch {
    /* fall through to English */
  }
  try {
    return pick(await import("../../../../messages/en/campaigns.json")) ?? FOOTER_FALLBACK;
  } catch {
    return FOOTER_FALLBACK;
  }
}

export function siteUrl(): string | null {
  const v = process.env.NEXT_PUBLIC_SITE_URL?.trim().replace(/\/+$/, "");
  return v && /^https?:\/\//i.test(v) ? v : null;
}

export const unsubscribeUrl = (site: string, token: string) => `${site}/api/inbound/unsubscribe?t=${token}`;

/** RFC 2369 + RFC 8058 one-click headers. */
export function listUnsubscribeHeaders(url: string, senderEmail: string): Record<string, string> {
  return {
    "List-Unsubscribe": `<${url}>, <mailto:${senderEmail}?subject=unsubscribe>`,
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  };
}

type EntityReader = {
  from: (t: string) => {
    select: (c: string) => {
      eq: (c: string, v: boolean) => {
        order: (c: string) => { limit: (n: number) => PromiseLike<{ data: { name: string; legal_name: string | null }[] | null }> };
      };
    };
  };
};

/** Group entity shown in the footer: first active entity by sort order. */
export async function senderEntityName(client: unknown): Promise<string> {
  try {
    const { data } = await (client as EntityReader).from("crm_entities").select("name, legal_name").eq("active", true).order("sort_order").limit(1);
    const e = data?.[0];
    return e?.legal_name?.trim() || e?.name || "Oboya";
  } catch {
    return "Oboya";
  }
}
