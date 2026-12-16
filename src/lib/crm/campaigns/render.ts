import { formatPrice, localized, priceEntries } from "@/lib/crm/products/format";
import type { CampaignProduct } from "./products";

export const MERGE_FIELDS = ["firstName", "lastName", "accountName"] as const;
export type MergeField = (typeof MERGE_FIELDS)[number];

export type RenderTemplate = { subject: string; preheader?: string | null; body: string };
export type RenderRecipient = {
  locale: string;
  firstName?: string | null;
  lastName?: string | null;
  accountName?: string | null;
};
export type RenderOptions = {
  /** Sending group entity, shown in the fixed footer. */
  senderEntity: string;
  /** Footer copy already localized for the recipient (campaigns.footer.*). */
  footer: { reason: string; unsubscribe: string };
  /** Webshop link for a product, or null for no link. */
  productUrl?: (p: CampaignProduct) => string | null;
};
export type RenderedCampaign = { subject: string; html: string; text: string };

const MERGE_RE = /\{\{\s*(\w+)\s*\}\}/g;
const BRAND = { blue: "#004F7C", dark: "#01203F", soft: "#F1F5F1" };

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** Merge field names used in `text` that are not supported. */
export function unknownMergeFields(text: string): string[] {
  const bad = new Set<string>();
  for (const m of text.matchAll(MERGE_RE)) if (!(MERGE_FIELDS as readonly string[]).includes(m[1])) bad.add(m[1]);
  return [...bad];
}

function mergeValue(r: RenderRecipient, name: string): string {
  return (MERGE_FIELDS as readonly string[]).includes(name) ? (r[name as MergeField] ?? "").trim() : "";
}
const merge = (s: string, r: RenderRecipient) => s.replace(MERGE_RE, (_, n: string) => mergeValue(r, n));

function safeUrl(u: string, allowMailto = false): string | null {
  try {
    const p = new URL(u);
    if (p.protocol === "https:" || p.protocol === "http:" || (allowMailto && p.protocol === "mailto:")) return p.href;
  } catch {
    /* invalid */
  }
  return null;
}

// ---- Restricted Markdown: #/##/### headings, paragraphs, "- " lists, **b**, *i*, [t](url) ----
type Inline = { t: "text" | "b" | "i"; v: string } | { t: "a"; v: string; href: string };
type Block = { t: "h"; v: Inline[] } | { t: "p"; v: Inline[][] } | { t: "ul"; v: Inline[][] };

const INLINE_RE = /\*\*(.+?)\*\*|\*(.+?)\*|\[([^\]]+)\]\(([^\s)]+)\)/g;

function parseInline(line: string): Inline[] {
  const out: Inline[] = [];
  let last = 0;
  for (const m of line.matchAll(INLINE_RE)) {
    if (m.index > last) out.push({ t: "text", v: line.slice(last, m.index) });
    if (m[1] !== undefined) out.push({ t: "b", v: m[1] });
    else if (m[2] !== undefined) out.push({ t: "i", v: m[2] });
    else {
      const href = safeUrl(m[4], true);
      out.push(href ? { t: "a", v: m[3], href } : { t: "text", v: m[0] });
    }
    last = m.index + m[0].length;
  }
  if (last < line.length) out.push({ t: "text", v: line.slice(last) });
  return out;
}

function parseBlocks(body: string): Block[] {
  const blocks: Block[] = [];
  for (const chunk of body.replace(/\r\n?/g, "\n").split(/\n{2,}/)) {
    const lines = chunk.split("\n").map((l) => l.trimEnd()).filter((l) => l.trim());
    if (!lines.length) continue;
    if (lines.every((l) => /^\s*[-*] /.test(l))) {
      blocks.push({ t: "ul", v: lines.map((l) => parseInline(l.replace(/^\s*[-*] /, ""))) });
    } else if (lines.length === 1 && /^#{1,3} /.test(lines[0])) {
      blocks.push({ t: "h", v: parseInline(lines[0].replace(/^#{1,3} /, "")) });
    } else {
      blocks.push({ t: "p", v: lines.map((l) => parseInline(l.trim())) });
    }
  }
  return blocks;
}

function inlineHtml(parts: Inline[], r: RenderRecipient): string {
  return parts
    .map((p) => {
      const v = escapeHtml(merge(p.v, r));
      if (p.t === "b") return `<strong>${v}</strong>`;
      if (p.t === "i") return `<em>${v}</em>`;
      if (p.t === "a") return `<a href="${escapeHtml(p.href)}" style="color:${BRAND.blue}">${v}</a>`;
      return v;
    })
    .join("");
}

function inlineText(parts: Inline[], r: RenderRecipient): string {
  return parts.map((p) => merge(p.v, r) + (p.t === "a" ? ` (${p.href})` : "")).join("");
}

function blocksHtml(blocks: Block[], r: RenderRecipient): string {
  return blocks
    .map((b) => {
      if (b.t === "h") return `<h2 style="margin:0 0 12px;color:${BRAND.dark};font-size:20px">${inlineHtml(b.v, r)}</h2>`;
      if (b.t === "ul") {
        return `<ul style="margin:0 0 16px;padding-left:20px">${b.v.map((l) => `<li>${inlineHtml(l, r)}</li>`).join("")}</ul>`;
      }
      return `<p style="margin:0 0 16px">${b.v.map((l) => inlineHtml(l, r)).join("<br>")}</p>`;
    })
    .join("\n");
}

function blocksText(blocks: Block[], r: RenderRecipient): string {
  return blocks
    .map((b) =>
      b.t === "ul"
        ? b.v.map((l) => `- ${inlineText(l, r)}`).join("\n")
        : b.t === "h"
          ? inlineText(b.v, r)
          : b.v.map((l) => inlineText(l, r)).join("\n"),
    )
    .join("\n\n");
}

function productCard(p: CampaignProduct, r: RenderRecipient, opts: RenderOptions) {
  const name = localized(p.name, r.locale, p.sku ?? p.id);
  const desc = localized(p.short_description, r.locale);
  const [price] = priceEntries(p.prices);
  const priceText = price ? formatPrice(price[1], price[0], r.locale) : "";
  const img = p.image_url ? safeUrl(p.image_url) : null;
  const rawUrl = opts.productUrl?.(p);
  const url = rawUrl ? safeUrl(rawUrl) : null;
  const title = escapeHtml(name);
  const html =
    `<tr><td style="padding:12px;border:1px solid ${BRAND.soft}">` +
    (img ? `<img src="${escapeHtml(img)}" alt="${title}" width="120" style="display:block;max-width:100%;height:auto;margin-bottom:8px">` : "") +
    `<div style="font-weight:bold;color:${BRAND.dark}">${url ? `<a href="${escapeHtml(url)}" style="color:${BRAND.blue}">${title}</a>` : title}</div>` +
    (desc ? `<div style="margin-top:4px">${escapeHtml(desc)}</div>` : "") +
    (priceText ? `<div style="margin-top:4px;color:${BRAND.blue}">${escapeHtml(priceText)}</div>` : "") +
    `</td></tr>`;
  const text = [name, desc, priceText, url].filter(Boolean).join("\n");
  return { html, text };
}

/** Escaped HTML + text part for one recipient. The footer (entity + unsubscribe) is always appended. */
export function renderCampaign(
  template: RenderTemplate,
  recipient: RenderRecipient,
  products: readonly CampaignProduct[],
  unsubscribeUrl: string,
  opts: RenderOptions,
): RenderedCampaign {
  const unsub = safeUrl(unsubscribeUrl);
  if (!unsub) throw new Error("invalid_unsubscribe_url");
  const blocks = parseBlocks(template.body);
  const cards = products.map((p) => productCard(p, recipient, opts));
  const subject = merge(template.subject, recipient).replace(/[\r\n]+/g, " ").trim();
  const pre = template.preheader ? merge(template.preheader, recipient).replace(/\s+/g, " ").trim() : "";

  const html =
    `<!doctype html><html><body style="margin:0;background:${BRAND.soft};font-family:Arial,Helvetica,sans-serif;color:${BRAND.dark};line-height:1.5">` +
    (pre ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0">${escapeHtml(pre)}</div>` : "") +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:16px">` +
    `<table role="presentation" width="600" style="max-width:100%;background:#fff" cellpadding="0" cellspacing="0"><tr><td style="padding:24px">` +
    blocksHtml(blocks, recipient) +
    (cards.length ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="8">${cards.map((c) => c.html).join("")}</table>` : "") +
    `<hr style="border:0;border-top:1px solid ${BRAND.soft};margin:24px 0">` +
    `<p style="margin:0;font-size:12px;color:${BRAND.dark}">${escapeHtml(opts.senderEntity)}<br>${escapeHtml(opts.footer.reason)} ` +
    `<a href="${escapeHtml(unsub)}" style="color:${BRAND.blue}">${escapeHtml(opts.footer.unsubscribe)}</a></p>` +
    `</td></tr></table></td></tr></table></body></html>`;

  const text = [
    blocksText(blocks, recipient),
    ...cards.map((c) => c.text),
    `--\n${opts.senderEntity}\n${opts.footer.reason}\n${opts.footer.unsubscribe}: ${unsub}`,
  ]
    .filter(Boolean)
    .join("\n\n");

  return { subject, html, text };
}
