// Mail campaigns: permission gate, audience visibility, recipient snapshot,
// service-only queue RPCs, unsubscribe. Real user JWTs; the service role only
// sets up and asserts. Contacts use country KI and run-tagged emails; every row
// created here is removed in afterAll. Campaigns are scheduled 30 days ahead so
// no runner picks them up (claims are made explicitly by id).
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { testEnv } from "../support/env";
import { anon, as, ctx, type Actor } from "./context";

let service: SupabaseClient;
const country = "KI";
const made = {
  campaigns: [] as string[],
  contacts: [] as string[],
  mailboxes: [] as string[],
  suppressions: [] as string[],
};
const overridesBefore = new Map<string, unknown>();
const em = (c: string) => `camp-${ctx().run}-${c}@example.com`;
const sha = (t: string) => createHash("sha256").update(t).digest("hex");

/** A write that RLS refuses fails with an error or touches no row. */
async function refused(p: PromiseLike<{ data: unknown; error: unknown }>) {
  const { data, error } = await p;
  return !!error || (Array.isArray(data) ? data.length === 0 : !data);
}

async function grantCampaigns(actor: Actor) {
  const id = ctx().users[actor];
  const { data } = await service.from("crm_users").select("permission_overrides").eq("id", id).single();
  if (!overridesBefore.has(id)) overridesBefore.set(id, data?.permission_overrides ?? {});
  const next = { ...((data?.permission_overrides as object) ?? {}), grants: { campaigns: "full" } };
  const { error } = await service.from("crm_users").update({ permission_overrides: next }).eq("id", id);
  expect(error).toBeNull();
}

async function mailbox(actor: Actor) {
  const { data, error } = await service
    .from("crm_email_accounts")
    .insert({
      owner_id: ctx().users[actor],
      label: `rls ${ctx().run}`,
      email: em(`mbx-${actor}`),
      provider: "custom",
      username: "rls",
      password_encrypted: "rls-not-a-secret",
      smtp_host: "localhost",
      smtp_port: 25,
      imap_host: "localhost",
      imap_port: 993,
    })
    .select("id")
    .single();
  expect(error).toBeNull();
  made.mailboxes.push(data!.id);
  return data!.id as string;
}

async function contact(owner: Actor, label: string, extra: Record<string, unknown> = {}) {
  const { data, error } = await service
    .from("crm_contacts")
    .insert({
      last_name: `rls camp ${label}`,
      owner_id: ctx().users[owner],
      country_code: country,
      email: em(label),
      external_ref: `rls-test:${ctx().run}:camp:${label}`,
      ...extra,
    })
    .select("id")
    .single();
  expect(error).toBeNull();
  made.contacts.push(data!.id);
  return data!.id as string;
}

const segment = { countries: [country] };
const preview = (a: Actor) => as(a).rpc("crm_campaign_audience_preview", { p_segment: segment });

beforeAll(async () => {
  const env = testEnv();
  service = createClient(env.url, env.serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
});

afterAll(async () => {
  const cleanup = async (table: string, ids: string[], audit = true) => {
    if (!ids.length) return;
    await service.from(table).delete().in("id", ids);
    if (audit) await service.from("crm_audit_logs").delete().in("record_id", ids);
  };
  const { data: sup } = await service.from("crm_email_suppressions").select("id").like("email_norm", `camp-${ctx().run}-%`);
  await cleanup("crm_email_suppressions", [...made.suppressions, ...(sup ?? []).map((s) => s.id)]);
  await cleanup("crm_campaigns", made.campaigns);
  await cleanup("crm_contacts", made.contacts);
  await cleanup("crm_email_accounts", made.mailboxes, false);
  for (const [id, before] of overridesBefore) {
    await service.from("crm_users").update({ permission_overrides: before }).eq("id", id);
  }
});

describe("campaigns permission", () => {
  it("is hidden and read-only-denied for roles without the module", async () => {
    const id = (await as("admin").from("crm_campaigns").insert({ name: `rls ${ctx().run} hidden` }).select("id").single()).data!.id;
    made.campaigns.push(id);
    for (const actor of ["ricardo", "lucas", "wei"] as const) {
      expect((await as(actor).from("crm_campaigns").select("id").eq("id", id)).data ?? []).toEqual([]);
      expect(await refused(as(actor).from("crm_campaigns").insert({ name: "x" }).select("id"))).toBe(true);
      expect(await refused(as(actor).from("crm_campaigns").update({ name: "x" }).eq("id", id).select("id"))).toBe(true);
      expect((await as(actor).from("crm_campaign_templates").select("id")).data ?? []).toEqual([]);
      expect((await as(actor).from("crm_campaign_recipients").select("id")).data ?? []).toEqual([]);
      expect((await as(actor).from("crm_email_suppressions").select("email_norm")).data ?? []).toEqual([]);
      expect((await preview(actor)).error?.code).toBe("42501");
      expect((await as(actor).rpc("crm_campaign_schedule", { p_id: id })).error).not.toBeNull();
    }
    expect((await anon().from("crm_campaigns").select("id")).data ?? []).toEqual([]);
  });

  it("clients cannot set protected columns", async () => {
    const created = await as("admin")
      .from("crm_campaigns")
      .insert({ name: `rls ${ctx().run} protected`, status: "sent", counts: { total: 9 } })
      .select("id, status, counts")
      .single();
    expect(created.data?.status).toBe("draft");
    expect(created.data?.counts).toEqual({});
    made.campaigns.push(created.data!.id);
    const upd = await as("admin").from("crm_campaigns").update({ status: "sent" }).eq("id", created.data!.id).select("id");
    expect(upd.error).not.toBeNull();
  });

  it("the sender mailbox must be the caller's own", async () => {
    const lucasBox = await mailbox("lucas");
    expect(await refused(as("admin").from("crm_campaigns").insert({ name: "x", sender_account_id: lucasBox }).select("id"))).toBe(true);
  });
});

describe("service-only RPCs", () => {
  it("authenticated and anon cannot execute the queue functions", async () => {
    const zero = "00000000-0000-4000-8000-000000000000";
    const calls: [string, Record<string, unknown>][] = [
      ["crm_campaign_claim_batch", { p_campaign_id: null, p_limit: 1 }],
      ["crm_campaign_record_results", { p_results: [] }],
      ["crm_campaign_fail", { p_campaign_id: zero, p_error: "x" }],
      ["crm_campaign_finalize", { p_id: zero }],
      ["crm_campaign_unsubscribe", { p_token_hash: "a".repeat(64) }],
      ["crm_campaign_unsubscribe_lookup", { p_token_hash: "a".repeat(64) }],
    ];
    for (const [fn, args] of calls) {
      for (const client of [as("admin"), as("lucas"), anon()]) {
        expect((await client.rpc(fn, args)).error, fn).not.toBeNull();
      }
    }
  });
});

describe("audience and scheduling respect RLS", () => {
  const ids: Record<string, string> = {};
  let lucasBox = "";
  let adminBox = "";
  let lucasCampaign = "";

  beforeAll(async () => {
    await grantCampaigns("lucas");
    await grantCampaigns("ricardo");
    ids.l1 = await contact("lucas", "l1");
    ids.l2 = await contact("lucas", "l2");
    ids.l3 = await contact("lucas", "l3", { email: em("l1").toUpperCase() }); // duplicate of l1
    ids.l4 = await contact("lucas", "l4", { email: null }); // no email
    ids.l5 = await contact("lucas", "l5", { email_opt_out: true });
    ids.l6 = await contact("lucas", "l6");
    ids.c1 = await contact("camila", "c1");
    ids.p1 = await contact("pieter", "p1");
    const s = await service.from("crm_email_suppressions").insert({ email_norm: em("l6"), reason: "manual" }).select("id").single();
    expect(s.error).toBeNull();
    made.suppressions.push(s.data!.id);
    lucasBox = await mailbox("lucas");
    adminBox = await mailbox("admin");
  });

  it("a rep with the grant sees only own contacts, deduped, with exclusions counted", async () => {
    const r = await preview("lucas");
    expect(r.error).toBeNull();
    expect(r.data.total).toBe(2); // l1 + l2 (l3 is a duplicate of l1)
    expect(r.data.excluded).toEqual({ no_email: 1, opt_out: 1, suppressed: 1 });
    expect(r.data.by_locale).toEqual({ en: 2 });
    const emails = (r.data.sample as { email: string }[]).map((x) => x.email).sort();
    expect(emails).toEqual([em("l1"), em("l2")].sort());
  });

  it("a wider scope sees more: manager at least own team, admin everything", async () => {
    expect((await preview("ricardo")).data.total).toBeGreaterThanOrEqual(3);
    expect((await preview("admin")).data.total).toBe(4); // l1 l2 c1 p1
  });

  it("scheduling needs an en template, a draft and the caller's own mailbox", async () => {
    const c = await as("lucas")
      .from("crm_campaigns")
      .insert({ name: `rls ${ctx().run} lucas`, segment, sender_account_id: lucasBox })
      .select("id")
      .single();
    expect(c.error).toBeNull();
    lucasCampaign = c.data!.id;
    made.campaigns.push(lucasCampaign);
    const at = new Date(Date.now() + 30 * 86400_000).toISOString();

    expect((await as("lucas").rpc("crm_campaign_schedule", { p_id: lucasCampaign, p_at: at })).error?.message).toContain("en_template_required");

    const tpl = await as("lucas")
      .from("crm_campaign_templates")
      .insert({ campaign_id: lucasCampaign, locale: "en", subject: "Hello", body: "Body" })
      .select("id")
      .single();
    expect(tpl.error).toBeNull();

    const ok = await as("lucas").rpc("crm_campaign_schedule", { p_id: lucasCampaign, p_at: at });
    expect(ok.error).toBeNull();
    expect(ok.data.total).toBe(2);

    const rows = await as("lucas").from("crm_campaign_recipients").select("email_norm, status").eq("campaign_id", lucasCampaign);
    expect((rows.data ?? []).map((r) => r.email_norm).sort()).toEqual([em("l1"), em("l2")].sort());
    expect((rows.data ?? []).every((r) => r.status === "queued")).toBe(true);

    expect((await as("lucas").rpc("crm_campaign_schedule", { p_id: lucasCampaign })).error?.message).toContain("campaign_not_draft");
  });

  it("recipients are written only by the schedule RPC; a scheduled campaign is frozen", async () => {
    const row = { campaign_id: lucasCampaign, email_norm: em("zz"), locale: "en" };
    expect(await refused(as("lucas").from("crm_campaign_recipients").insert(row).select("id"))).toBe(true);
    expect(await refused(as("admin").from("crm_campaign_recipients").insert(row).select("id"))).toBe(true);
    expect(await refused(as("lucas").from("crm_campaign_recipients").update({ status: "sent" }).eq("campaign_id", lucasCampaign).select("id"))).toBe(true);
    expect(await refused(as("lucas").from("crm_campaign_recipients").delete().eq("campaign_id", lucasCampaign).select("id"))).toBe(true);

    const rename = await as("lucas").from("crm_campaigns").update({ name: "changed" }).eq("id", lucasCampaign).select("id");
    expect(rename.error).not.toBeNull();
    expect(await refused(as("lucas").from("crm_campaign_templates").update({ subject: "changed" }).eq("campaign_id", lucasCampaign).select("id"))).toBe(true);
    expect(await refused(as("lucas").from("crm_campaign_templates").insert({ campaign_id: lucasCampaign, locale: "es", subject: "s", body: "b" }).select("id"))).toBe(true);
  });

  it("suppressed and opted-out contacts are skipped at claim time", async () => {
    // Make the campaign due, then suppress l2 and opt l1 out after the snapshot.
    expect((await service.from("crm_campaigns").update({ scheduled_at: new Date(Date.now() - 60_000).toISOString() }).eq("id", lucasCampaign)).error).toBeNull();
    const s = await service.from("crm_email_suppressions").insert({ email_norm: em("l2"), reason: "manual" }).select("id").single();
    expect(s.error).toBeNull();
    made.suppressions.push(s.data!.id);
    expect((await service.from("crm_contacts").update({ email_opt_out: true }).eq("id", ids.l1)).error).toBeNull();

    const claim = await service.rpc("crm_campaign_claim_batch", { p_campaign_id: lucasCampaign, p_limit: 50 });
    expect(claim.error).toBeNull();
    expect(claim.data.recipients).toEqual([]);

    const rows = await service.from("crm_campaign_recipients").select("email_norm, status").eq("campaign_id", lucasCampaign);
    const byEmail = Object.fromEntries((rows.data ?? []).map((r) => [r.email_norm, r.status]));
    expect(byEmail[em("l1")]).toBe("skipped_opt_out");
    expect(byEmail[em("l2")]).toBe("skipped_suppressed");
    const camp = await service.from("crm_campaigns").select("status, counts").eq("id", lucasCampaign).single();
    expect(camp.data?.status).toBe("sent");
    expect(camp.data?.counts).toMatchObject({ skipped_opt_out: 1, skipped_suppressed: 1 });
  });

  it("unsubscribe suppresses the address, opts contacts out and is idempotent", async () => {
    // Contacts already suppressed / opted out are excluded now, so the admin audience is c1 + p1.
    expect((await preview("admin")).data.total).toBe(2);
    const c = await as("admin")
      .from("crm_campaigns")
      .insert({ name: `rls ${ctx().run} admin`, segment, sender_account_id: adminBox })
      .select("id")
      .single();
    expect(c.error).toBeNull();
    made.campaigns.push(c.data!.id);
    expect((await as("admin").from("crm_campaign_templates").insert({ campaign_id: c.data!.id, locale: "en", subject: "Hi", body: "Body" })).error).toBeNull();
    const at = new Date(Date.now() + 30 * 86400_000).toISOString();
    expect((await as("admin").rpc("crm_campaign_schedule", { p_id: c.data!.id, p_at: at })).data.total).toBe(2);
    await service.from("crm_campaigns").update({ scheduled_at: new Date(Date.now() - 60_000).toISOString() }).eq("id", c.data!.id);

    const claim = await service.rpc("crm_campaign_claim_batch", { p_campaign_id: c.data!.id, p_limit: 50 });
    expect(claim.error).toBeNull();
    const recips = claim.data.recipients as { email: string; unsubscribe_token: string }[];
    expect(recips).toHaveLength(2);
    const mine = recips.find((r) => r.email === em("c1"))!;
    expect(mine.unsubscribe_token).toMatch(/^[0-9a-f]{64}$/);
    const hash = sha(mine.unsubscribe_token);

    const lookup = await service.rpc("crm_campaign_unsubscribe_lookup", { p_token_hash: hash });
    expect(lookup.data).toMatchObject({ found: true, locale: "en" });

    for (let i = 0; i < 2; i++) {
      const res = await service.rpc("crm_campaign_unsubscribe", { p_token_hash: hash });
      expect(res.error).toBeNull();
      expect(res.data).toMatchObject({ found: true, locale: "en" });
    }
    const sup = await service.from("crm_email_suppressions").select("id, reason").eq("email_norm", em("c1"));
    expect(sup.data).toHaveLength(1);
    expect(sup.data![0].reason).toBe("unsubscribe");
    made.suppressions.push(sup.data![0].id);
    const optOut = await service.from("crm_contacts").select("email_opt_out, email_opt_out_at").eq("id", ids.c1).single();
    expect(optOut.data?.email_opt_out).toBe(true);
    expect(optOut.data?.email_opt_out_at).not.toBeNull();

    // A retry issues a new token; the earlier one keeps working.
    const recipRow = await service.from("crm_campaign_recipients").select("id").eq("campaign_id", c.data!.id).eq("email_norm", em("c1")).single();
    await service.from("crm_campaign_recipients").update({ status: "sending", claimed_at: new Date(Date.now() - 20 * 60_000).toISOString() }).eq("id", recipRow.data!.id);
    const retry = await service.rpc("crm_campaign_claim_batch", { p_campaign_id: c.data!.id, p_limit: 50 });
    const second = (retry.data.recipients as { email: string; unsubscribe_token: string }[]).find((x) => x.email === em("c1"));
    expect(second?.unsubscribe_token).toBeTruthy();
    expect(second!.unsubscribe_token).not.toBe(mine.unsubscribe_token);
    for (const t of [mine.unsubscribe_token, second!.unsubscribe_token]) {
      expect((await service.rpc("crm_campaign_unsubscribe_lookup", { p_token_hash: sha(t) })).data).toMatchObject({ found: true });
    }
    // Recipients follow contact visibility: lucas does not see camila's contact on the admin campaign.
    const lucasView = await as("lucas").from("crm_campaign_recipients").select("email_norm").eq("campaign_id", c.data!.id);
    expect((lucasView.data ?? []).map((x) => x.email_norm)).not.toContain(em("c1"));
    expect(((await as("admin").from("crm_campaign_recipients").select("id").eq("campaign_id", c.data!.id)).data ?? []).length).toBe(2);
    // Tokens are service-only; the opt-out is not attributed to a staff user.
    expect((await as("admin").from("crm_campaign_unsubscribe_tokens").select("token_hash")).data ?? []).toEqual([]);
    const audit = await service.from("crm_audit_logs").select("actor_id").eq("object", "contact").eq("record_id", ids.c1).order("id", { ascending: false }).limit(1);
    expect(audit.data?.[0]?.actor_id ?? null).toBeNull();

    for (const bad of ["a".repeat(64), "short", sha("unknown")]) {
      const res = await service.rpc("crm_campaign_unsubscribe", { p_token_hash: bad });
      expect(res.data).toEqual({ found: false });
    }

    // The unsubscribe suppression is protected from deletion; manual ones are not.
    expect((await as("admin").from("crm_email_suppressions").delete().eq("email_norm", em("c1")).select("email_norm")).data ?? []).toEqual([]);
    expect((await service.from("crm_email_suppressions").select("email_norm").eq("email_norm", em("c1"))).data).toHaveLength(1);

    // An unsubscribe upgrades a deletable (manual) suppression instead of leaving it deletable.
    await service.from("crm_email_suppressions").update({ reason: "manual" }).eq("email_norm", em("c1"));
    await service.rpc("crm_campaign_unsubscribe", { p_token_hash: hash });
    expect((await service.from("crm_email_suppressions").select("reason").eq("email_norm", em("c1"))).data?.[0].reason).toBe("unsubscribe");

    // Later audiences exclude the unsubscribed address.
    expect((await preview("admin")).data.total).toBe(1); // p1 only
    expect((await as("admin").from("crm_email_suppressions").select("email_norm").eq("email_norm", em("c1"))).data).toHaveLength(1);
  });
});
