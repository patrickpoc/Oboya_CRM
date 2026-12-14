import { describe, expect, it } from "vitest";
import { renderCampaign, unknownMergeFields, escapeHtml } from "../render";
import type { CampaignProduct } from "../products";

const opts = {
  senderEntity: "Oboya Brasil Ltda",
  footer: { reason: "You get this because of your account.", unsubscribe: "Unsubscribe" },
  productUrl: (p: CampaignProduct) => `https://shop.example/p/${p.id}`,
};
const rcpt = { locale: "pt-BR", firstName: "<b>Ana</b>", lastName: "Silva", accountName: "Acme" };
const url = "https://crm.example/api/inbound/unsubscribe?t=" + "a".repeat(64);
const product: CampaignProduct = {
  id: "p1",
  sku: "S1",
  name: { en: "Pot", "pt-BR": "Vaso" },
  short_description: { en: "Round pot" },
  image_url: "https://img.example/p1.png",
  prices: { EUR: 12.5 },
};

describe("renderCampaign", () => {
  it("escapes user content and merge values", () => {
    const r = renderCampaign(
      { subject: "Hi {{firstName}}\r\nBcc: x", preheader: "<i>", body: "<script>alert(1)</script> {{firstName}} **bold** *it*" },
      rcpt,
      [],
      url,
      opts,
    );
    expect(r.html).not.toContain("<script>");
    expect(r.html).not.toContain("<b>Ana");
    expect(r.html).toContain("&lt;script&gt;");
    expect(r.html).toContain("<strong>bold</strong>");
    expect(r.subject).not.toMatch(/[\r\n]/);
  });
  it("only allows http(s)/mailto links", () => {
    const r = renderCampaign(
      { subject: "s", body: '[x](javascript:alert(1)) [ok](https://a.example/?a=1&b="2)' },
      rcpt,
      [],
      url,
      opts,
    );
    expect(r.html).not.toContain('href="javascript');
    expect(r.html).toContain('href="https://a.example/');
    expect(r.html).not.toMatch(/href="[^"]*"2/);
  });
  it("renders lists, headings and a text part", () => {
    const r = renderCampaign({ subject: "s", body: "# Title\n\n- one\n- two" }, rcpt, [], url, opts);
    expect(r.html).toContain("<li>one</li>");
    expect(r.html).toContain("<h2");
    expect(r.text).toContain("- two");
  });
  it("renders product cards with locale fallback", () => {
    const r = renderCampaign({ subject: "s", body: "x" }, rcpt, [product], url, opts);
    expect(r.html).toContain("Vaso");
    expect(r.html).toContain("Round pot");
    expect(r.html).toContain("https://shop.example/p/p1");
    expect(r.text).toContain("Vaso");
  });
  it("always appends the footer", () => {
    const r = renderCampaign({ subject: "s", body: "" }, rcpt, [], url, opts);
    for (const out of [r.html, r.text]) {
      expect(out).toContain("Oboya Brasil Ltda");
      expect(out).toContain(url);
    }
  });
  it("rejects a non-http unsubscribe url", () => {
    expect(() => renderCampaign({ subject: "s", body: "x" }, rcpt, [], "javascript:1", opts)).toThrow();
  });
});

describe("helpers", () => {
  it("unknownMergeFields", () => expect(unknownMergeFields("{{firstName}} {{foo}} {{ bar }}")).toEqual(["foo", "bar"]));
  it("escapeHtml", () => expect(escapeHtml(`<a href="x">&'`)).toBe("&lt;a href=&quot;x&quot;&gt;&amp;&#39;"));
});
