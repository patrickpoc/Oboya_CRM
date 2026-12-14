import { createHash } from "node:crypto";
import { createServiceClient, isServiceRoleConfigured } from "@/lib/supabase/admin";
import { CAMPAIGN_TOKEN_RE, isCampaignLocale, type CampaignLocale } from "@/lib/crm/campaigns/contract";

/**
 * /api/inbound/unsubscribe?t=<64 hex> - public, no session. The token is the only
 * credential (256 bits, only its sha256 is stored). GET shows a confirm page, POST
 * (form or RFC 8058 one-click) unsubscribes. Unknown tokens get the same responses
 * as known ones. Service role allowed here by AGENTS.md rule 7.
 */
export const dynamic = "force-dynamic";

type Copy = { title: string; confirm: string; button: string; done: string; invalid: string };

const HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Robots-Tag": "noindex, nofollow",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
};

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ESCAPES[c]);

async function copyFor(locale: CampaignLocale): Promise<Copy> {
  try {
    return (await import(`../../../../../messages/${locale}/campaigns.json`)).default.unsubscribe;
  } catch {
    return (await import("../../../../../messages/en/campaigns.json")).default.unsubscribe;
  }
}

async function page(kind: "confirm" | "done" | "invalid", locale: CampaignLocale, token: string | null, status = 200) {
  const t = await copyFor(locale);
  const body =
    kind === "confirm"
      ? `<p>${escapeHtml(t.confirm)}</p><form method="post" action="?t=${escapeHtml(token ?? "")}"><button type="submit">${escapeHtml(t.button)}</button></form>`
      : `<p>${escapeHtml(kind === "done" ? t.done : t.invalid)}</p>`;
  const html = `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>${escapeHtml(t.title)}</title><style>
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#F1F5F1;color:#01203F;font-family:system-ui,sans-serif}
main{max-width:28rem;margin:1rem;padding:2rem;background:#fff;border-top:4px solid #ea5744;border-radius:8px}
h1{margin:0 0 1rem;font-size:1.25rem;color:#004F7C}
button{padding:.6rem 1.2rem;border:0;border-radius:6px;background:#004F7C;color:#fff;font-size:1rem;cursor:pointer}
button:hover{background:#009CD4}
</style></head><body><main><h1>${escapeHtml(t.title)}</h1>${body}</main></body></html>`;
  return new Response(html, { status, headers: HEADERS });
}

const hashToken = (token: string) => createHash("sha256").update(token, "utf8").digest("hex");

function queryToken(request: Request): string | null {
  const t = new URL(request.url).searchParams.get("t");
  return t && CAMPAIGN_TOKEN_RE.test(t) ? t : null;
}

export async function GET(request: Request) {
  const token = queryToken(request);
  if (!token) return page("invalid", "en", null, 400);
  let locale: CampaignLocale = "en";
  if (isServiceRoleConfigured()) {
    try {
      const { data } = await createServiceClient().rpc("crm_campaign_unsubscribe_lookup", {
        p_token_hash: hashToken(token),
      });
      if (data?.found && isCampaignLocale(data.locale)) locale = data.locale;
    } catch {
      // fall back to the English page; the response stays the same for every token
    }
  }
  return page("confirm", locale, token);
}

const MAX_BODY_BYTES = 4096;

/** Reads the body up to MAX_BODY_BYTES (also when chunked); null when it is larger. */
async function readCappedBody(request: Request): Promise<string | null> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > MAX_BODY_BYTES) return null;
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function POST(request: Request) {
  const body = await readCappedBody(request).catch(() => null);
  if (body === null) return page("invalid", "en", null, 413);
  let token = queryToken(request);
  if (!token) {
    const t = new URLSearchParams(body).get("t");
    token = t && CAMPAIGN_TOKEN_RE.test(t) ? t : null;
  }
  if (!token) return page("invalid", "en", null, 400);
  if (!isServiceRoleConfigured()) return page("invalid", "en", null, 503);

  try {
    const { data, error } = await createServiceClient().rpc("crm_campaign_unsubscribe", {
      p_token_hash: hashToken(token),
    });
    if (error) throw error;
    const locale = data?.found && isCampaignLocale(data.locale) ? data.locale : "en";
    return page("done", locale, null);
  } catch (error) {
    console.error("[inbound/unsubscribe] failed", (error as { code?: string } | null)?.code ?? "unknown");
    return page("invalid", "en", null, 500);
  }
}
