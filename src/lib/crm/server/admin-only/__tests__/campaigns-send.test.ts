import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const rpc = vi.fn();
const sendMail = vi.fn();
const tables: Record<string, unknown> = {};

function query(table: string) {
  const q: Record<string, unknown> = {};
  for (const m of ["select", "eq", "is", "in", "order"]) q[m] = () => q;
  q.limit = () => Promise.resolve({ data: tables[table] ?? [], error: null });
  q.maybeSingle = () => Promise.resolve({ data: tables[table] ?? null, error: null });
  q.then = (res: (v: unknown) => unknown) => res({ data: tables[table] ?? [], error: null });
  return q;
}

vi.mock("@/lib/supabase/admin", () => ({ createServiceClient: () => ({ rpc, from: (t: string) => query(t) }) }));
vi.mock("@/lib/crm/email/smtp", () => ({ sendMail: (...a: unknown[]) => sendMail(...a) }));
vi.mock("@/lib/crm/email/credentials", () => ({ decryptSecret: () => "pw" }));

import { classifySmtpError, runCampaignSend } from "../campaigns-send";

const TOKEN = "a".repeat(64);
const recipient = (id: string, email = `${id}@example.com`) => ({
  id, contact_id: null, email, locale: "en", attempts: 1, unsubscribe_token: TOKEN, first_name: "Ann", last_name: null, account_name: null,
});
const batch = (n: number, extra = {}) => ({
  campaign_id: "c1", sender_account_id: "s1", scheduled_by: "u1", send_interval_ms: 10, product_ids: [],
  recipients: Array.from({ length: n }, (_, i) => recipient(`r${i}`)),
  ...extra,
});

function claims(...b: unknown[]) {
  const queue = [...b];
  rpc.mockImplementation(async (fn: string) => {
    if (fn === "crm_campaign_claim_batch") return { data: queue.shift() ?? { campaign_id: null, recipients: [] }, error: null };
    return { data: {}, error: null };
  });
}
const recorded = () => rpc.mock.calls.find((c) => c[0] === "crm_campaign_record_results")?.[1].p_results;

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://crm.example.com");
  for (const k of Object.keys(tables)) delete tables[k];
  tables.crm_email_accounts = {
    id: "s1", label: "L", email: "sales@oboya.test", provider: "custom", username: "sales", smtp_host: "h", smtp_port: 465,
    smtp_secure: true, imap_host: "h", imap_port: 993, imap_secure: true, color: "#000", enabled: true, last_sync_at: null,
    updated_at: "x", password_encrypted: "v1.a.b.c",
  };
  tables.crm_campaign_templates = [{ locale: "en", subject: "Hi {{firstName}}", preheader: null, body: "Hello" }];
  tables.crm_entities = [{ name: "Oboya", legal_name: null }];
});

describe("classifySmtpError", () => {
  it("4xx and network errors are transient; 5xx, auth and unknown are permanent", () => {
    expect(classifySmtpError({ responseCode: 451 })).toEqual({ transient: true, code: "smtp_451" });
    expect(classifySmtpError({ code: "ETIMEDOUT" }).transient).toBe(true);
    expect(classifySmtpError({ responseCode: 550 })).toEqual({ transient: false, code: "smtp_550" });
    expect(classifySmtpError({ code: "EAUTH" })).toEqual({ transient: false, code: "auth" });
    expect(classifySmtpError(new Error("boom")).transient).toBe(false);
  });
});

describe("runCampaignSend", () => {
  it("sends with unsubscribe headers and records results", async () => {
    claims(batch(2));
    sendMail.mockResolvedValue({ messageId: "<m@x>" });
    const sleep = vi.fn().mockResolvedValue(undefined);
    const s = await runCampaignSend({ sleep });
    expect(s).toMatchObject({ campaignId: "c1", claimed: 2, sent: 2, failed: 0, stopped: null });
    const headers = sendMail.mock.calls[0][3];
    expect(headers["List-Unsubscribe"]).toContain(`<https://crm.example.com/api/inbound/unsubscribe?t=${TOKEN}>`);
    expect(headers["List-Unsubscribe"]).toContain("mailto:sales@oboya.test");
    expect(headers["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
    expect(sendMail.mock.calls[0][1].subject).toBe("Hi Ann");
    expect(sleep).toHaveBeenCalledTimes(1); // between the two messages only
    expect(recorded()).toEqual([
      { id: "r0", outcome: "sent", message_id: "<m@x>" },
      { id: "r1", outcome: "sent", message_id: "<m@x>" },
    ]);
  });

  it("retries transient errors, fails permanent ones, never records addresses", async () => {
    claims(batch(2));
    sendMail.mockRejectedValueOnce({ responseCode: 421, message: "r0@example.com busy" }).mockRejectedValueOnce({ responseCode: 550 });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const s = await runCampaignSend({ sleep: async () => {} });
    expect(s).toMatchObject({ sent: 0, failed: 1, retried: 1 });
    expect(recorded()).toEqual([
      { id: "r0", outcome: "retry", error: "smtp_421" },
      { id: "r1", outcome: "failed", error: "smtp_550" },
    ]);
    expect(JSON.stringify(log.mock.calls)).not.toContain("@");
  });

  it("stops at the deadline and re-queues unsent rows", async () => {
    let t = 0;
    claims(batch(3));
    let calls = 0;
    sendMail.mockImplementation(async () => {
      calls++;
      t += 6_000; // pushes past the 10 s budget after the first message
      return { messageId: "m" };
    });
    const s2 = await runCampaignSend({ budgetMs: 10_000, now: () => t, sleep: async () => {} });
    expect(calls).toBe(2);
    expect(s2).toMatchObject({ sent: 2, retried: 1, stopped: "deadline" });
    expect(recorded().at(-1)).toMatchObject({ id: "r2", outcome: "retry", retry_after_seconds: 30 });
  });

  it("fails the campaign when the sender mailbox is gone or the en template missing", async () => {
    claims(batch(1));
    tables.crm_email_accounts = null;
    expect((await runCampaignSend()).stopped).toBe("no_sender");
    expect(rpc).toHaveBeenCalledWith("crm_campaign_fail", { p_campaign_id: "c1", p_error: "no_sender" });
    expect(sendMail).not.toHaveBeenCalled();
  });

  it("does nothing without a due campaign or a site URL", async () => {
    claims();
    expect(await runCampaignSend()).toMatchObject({ campaignId: null, claimed: 0 });
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "");
    expect((await runCampaignSend()).stopped).toBe("no_site_url");
  });
});
