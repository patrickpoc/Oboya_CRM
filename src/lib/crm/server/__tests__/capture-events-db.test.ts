/* eslint-disable @typescript-eslint/no-explicit-any -- untyped SQL result rows */
import { BRAZIL_FIXTURE_SQL } from "./country-fixture";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";

// Real PostgreSQL in memory: every migration runs, then the events/capture migration
// runs a second time (idempotency). Users act through real roles and JWT claims.
const db = new PGlite({ extensions: { pgcrypto, pg_trgm } });
const id = (n: number) => `00000000-0000-4000-8000-0000000000${n}`;
const U = { admin: id(11), mgr: id(12), a: id(13), b: id(14), gone: id(15), ro: id(16), far: id(17) };
type Who = keyof typeof U;
type Row = Record<string, any>;
type Res = { rows?: Row[]; err?: string; code?: string };
const FILE = "20261214000500_crm_events_capture.sql";
const key = (n: number) => `10000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`;

const s = async (sql: string, p?: unknown[]) => (await db.query<Row>(sql, p)).rows;
async function q(who: Who, sql: string, p?: unknown[]): Promise<Res> {
  await db.exec(`set role authenticated; select set_config('request.jwt.claims', '${JSON.stringify({ sub: U[who], role: "authenticated" })}', false)`);
  try {
    return { rows: (await db.query<Row>(sql, p)).rows };
  } catch (e) {
    return { err: (e as Error).message, code: (e as { code?: string }).code };
  } finally {
    await db.exec("reset role; select set_config('request.jwt.claims','',false)");
  }
}
const ok = (r: Res) => {
  expect(r.err).toBeUndefined();
  return r.rows!;
};
const commit = (who: Who, payload: Record<string, unknown>) =>
  q(who, "select public.crm_capture_commit($1::jsonb) r", [JSON.stringify(payload)]);
const match = (who: Who, company: Record<string, unknown>, contact?: Record<string, unknown>) =>
  q(who, "select public.crm_capture_match('BR', $1::jsonb, $2::jsonb) r", [JSON.stringify(company), contact ? JSON.stringify(contact) : null]);
const count = async (table: string, where = "true") => (await s(`select count(*)::int n from ${table} where ${where}`))[0].n as number;

let accFar = "", accA = "", accB = "", accGone = "", accPool = "", contA = "", contB = "", event = "";

beforeAll(async () => {
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    create schema auth; create schema extensions;
    create table auth.users (id uuid primary key default gen_random_uuid(), email text, raw_user_meta_data jsonb default '{}', raw_app_meta_data jsonb default '{}', email_confirmed_at timestamptz);
    create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
    create function auth.uid() returns uuid language sql stable as $$ select nullif(auth.jwt() ->> 'sub','')::uuid $$;
    create function auth.role() returns text language sql stable as $$ select auth.jwt() ->> 'role' $$;
    grant usage on schema public, auth, extensions to anon, authenticated, service_role;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
    alter database template1 set search_path = public, extensions;
    set search_path = public, extensions;
  `);
  const dir = path.resolve("supabase/migrations");
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) await db.exec(readFileSync(path.join(dir, f), "utf8"));
  await db.exec(readFileSync(path.join(dir, FILE), "utf8")); // applies twice

  for (const [k, v] of Object.entries(U)) await db.exec(`insert into auth.users (id,email) values ('${v}','${k}@x.com')`);
  const roles: Record<Who, string> = { admin: "super_admin", mgr: "sales_manager", a: "sales_rep", b: "sales_rep", gone: "sales_rep", ro: "read_only", far: "sales_rep" };
  for (const [k, r] of Object.entries(roles)) await db.exec(`update crm_users set role='${r}', status='active' where id='${U[k as Who]}'`);
  await db.exec(BRAZIL_FIXTURE_SQL);
  await db.exec(`insert into crm_teams (id,name,manager_id) values ('${id(21)}','A','${U.mgr}'); update crm_users set team_id='${id(21)}' where id in ('${U.a}','${U.b}','${U.gone}')`);
  await db.exec(`insert into crm_teams (id,name) values ('${id(22)}','Far'); update crm_users set team_id='${id(22)}' where id='${U.far}'`);
  await db.exec(`update crm_users set status='disabled' where id in ('${U.gone}','${U.far}')`);
  // A pool column may or may not exist yet (pool migration); capture must treat pooled accounts as not takable.
  await db.exec("alter table crm_accounts add column if not exists pooled_at timestamptz");

  const acc = async (name: string, owner: Who, extra = "") =>
    (await s(`insert into crm_accounts (name,owner_id,country_code,${extra ? extra.split("=")[0] : "tax_id"}) values ($1,'${U[owner]}','BR',${extra ? "$2" : "null"}) returning id`,
      extra ? [name, extra.split("=")[1]] : [name]))[0].id as string;
  accA = await acc("Alpha Mudas Ltda", "a");
  accB = await acc("Beta Flores Ltda", "b", "tax_id=11.222.333/0001-81");
  accGone = await acc("Gone Garden Ltda", "gone", "tax_id=99.999.999/0001-99");
  accPool = await acc("Pool Co Ltda", "gone");
  accFar = await acc("Far Away Farms Ltda", "far", "tax_id=88.888.888/0001-88");
  await db.exec(`update crm_accounts set owner_id = null, pooled_at = now() where id='${accPool}'; update crm_accounts set billing_city='Sao Paulo' where id='${accB}'`);
  contA = (await s(`insert into crm_contacts (account_id,last_name,email,owner_id) values ('${accA}','Alpha','ca@alpha.com','${U.a}') returning id`))[0].id;
  contB = (await s(`insert into crm_contacts (account_id,last_name,email,owner_id) values ('${accB}','Beta','cb@beta.com','${U.b}') returning id`))[0].id;
}, 120_000);
afterAll(async () => { await db.close(); });

describe("migration", () => {
  it("adds the events permission and the new picklist values", async () => {
    const mx = (await s("select matrix from crm_access_control"))[0].matrix;
    expect([mx.super_admin.events, mx.sales_manager.events, mx.sales_rep.events, mx.read_only.events])
      .toEqual(["full", "full", ["view", "create", "edit"], ["view"]]);
    expect(await count("crm_picklist_values", "picklist='lead_source' and value in ('business_card','event')")).toBe(2);
  });
  it("exposes the RPCs to authenticated only", async () => {
    expect((await q("a", "select public.crm_capture_host('https://www.X.com/a')")).code).toBe("42501");
    expect((await q("a", "select public.crm_capture_norm_name('x')")).code).toBe("42501");
  });
});

describe("crm_capture_match", () => {
  it("refuses a user without events.create", async () => {
    expect((await match("ro", { name: "Beta Flores" })).code).toBe("42501");
  });

  it("an invisible exact match exposes only name, city, country and owner name, never an id", async () => {
    const r = ok(await match("a", { name: "Beta Flores", registration: "11222333000181" }, { email: "CB@beta.com" }))[0].r;
    expect(r.accounts).toHaveLength(1);
    expect(Object.keys(r.accounts[0]).sort()).toEqual(["city", "country", "match", "name", "ownerName", "reason", "score", "unowned", "visible"]);
    expect(r.accounts[0]).toMatchObject({ visible: false, match: "exact", reason: "tax_id", name: "Beta Flores Ltda", city: "Sao Paulo", unowned: false });
    expect(r.contacts[0]).toMatchObject({ visible: false, match: "exact", reason: "email" });
    expect(r.contacts[0].id).toBeUndefined();
    expect(JSON.stringify(r)).not.toContain(accB);
  });

  it("returns the id of a visible account and a similar-name match", async () => {
    const own = ok(await match("a", { name: "Alpha Mudas" }))[0].r;
    expect(own.accounts[0]).toMatchObject({ visible: true, id: accA, match: "similar" });
    const host = await s("select public.crm_capture_host('HTTPS://www.Beta.com:8080/x?y=1') h");
    expect(host[0].h).toBe("beta.com");
    const none = ok(await match("a", { name: "Totally Different Corp" }))[0].r;
    expect(none.accounts).toEqual([]);
  });

  it("an ownerless account (inactive owner) is claimable: id and unowned; a pooled one has no id", async () => {
    const r = ok(await match("a", { name: "Gone Garden", registration: "99999999000199" }))[0].r;
    expect(r.accounts[0]).toMatchObject({ visible: false, unowned: true });
    expect(r.accounts[0].id).toBeUndefined(); // a rep cannot see the team's account: no id, so no take
    const mgr = ok(await match("mgr", { name: "Gone Garden", registration: "99999999000199" }))[0].r;
    expect(mgr.accounts[0]).toMatchObject({ visible: true, unowned: true, id: accGone });
    await db.exec(`update crm_users set full_name = ' ' where id='${U.far}'`);
    const far = ok(await match("a", { name: "Far Away Farms", registration: "88888888000188" }))[0].r;
    expect(far.accounts[0]).toMatchObject({ visible: false, unowned: true, name: "Far Away Farms Ltda" });
    expect(far.accounts[0].id).toBeUndefined();
    expect(far.accounts[0].ownerName).toBeNull(); // never the email
    expect(JSON.stringify(far)).not.toContain("@x.com");
    const pooled = ok(await match("a", { name: "Pool Co Ltda" }))[0].r;
    expect(pooled.accounts[0]).toMatchObject({ visible: false, unowned: false });
    expect(pooled.accounts[0].id).toBeUndefined();
  });
});

describe("events RLS", () => {
  it("rep creates an event; read_only sees but cannot create; end before start is refused", async () => {
    event = ok(await q("a", "insert into crm_events (name,type,starts_on) values ('Fair','exhibition','2026-12-20') returning id"))[0].id;
    expect(ok(await q("ro", "select id from crm_events where id=$1", [event]))).toHaveLength(1);
    expect((await q("ro", "insert into crm_events (name,type) values ('x','other')")).err).toBeDefined();
    expect((await q("a", "insert into crm_events (name,type,starts_on,ends_on) values ('x','other','2026-12-20','2026-12-19')")).err).toBeDefined();
    expect((await q("a", "insert into crm_events (name,type,owner_id) values ('x','other',$1)", [U.b])).err).toBeDefined();
  });
  it("a rep cannot edit another rep's event; the team manager can", async () => {
    expect(ok(await q("b", "update crm_events set name='Hacked' where id=$1 returning id", [event]))).toHaveLength(0);
    expect(ok(await q("mgr", "update crm_events set name='Fair 2026' where id=$1 returning id", [event]))).toHaveLength(1);
  });
});

describe("crm_capture_commit", () => {
  const gamma = (n: number, extra: Record<string, unknown> = {}) => ({
    captureKey: key(n),
    eventId: event,
    account: { mode: "new", name: "Gamma Roots Ltda", country: "BR", city: "Curitiba", taxId: "12.345.678/0001-95", atlasRef: "atlas:BR:77", website: "https://www.gamma.com.br" },
    contact: { mode: "new", firstName: "Maria", lastName: "Silva", email: "maria@gamma.com" },
    nominate: { mode: "self" },
    comment: "Met at the fair\nfollow up in January",
    ...extra,
  });
  let first: Row = {};

  it("creates account and contact owned by the caller, a note on the contact, members and a capture row", async () => {
    first = ok(await commit("a", gamma(1)))[0].r;
    expect(first).toMatchObject({ replayed: false, leadId: null });
    expect(first.memberIds).toHaveLength(2);
    const [account] = await s("select owner_id, external_ref, tax_id, created_by from crm_accounts where id=$1", [first.accountId]);
    // the reserved atlas: ref is never written by a user session; it is kept in crm_captures
    expect([account.owner_id, account.external_ref, account.tax_id, account.created_by]).toEqual([U.a, null, "12.345.678/0001-95", U.a]);
    const [contact] = await s("select owner_id, account_id from crm_contacts where id=$1", [first.contactId]);
    expect([contact.owner_id, contact.account_id]).toEqual([U.a, first.accountId]);
    const [note] = await s("select type, what_object, what_id, who_contact_id, meta, owner_id, subject from crm_activities where id=$1", [first.noteId]);
    expect([note.type, note.what_object, note.what_id, note.who_contact_id, note.owner_id, note.subject]).toEqual(["note", "contact", first.contactId, first.contactId, U.a, "Met at the fair"]);
    expect(note.meta).toEqual({ source: "capture", eventId: event });
    expect((await s("select user_id, event_id, account_id, atlas_ref from crm_captures where capture_key=$1", [key(1)]))[0]).toMatchObject({ user_id: U.a, event_id: event, account_id: first.accountId, atlas_ref: "atlas:BR:77" });
    const audit = await s("select actor_id from crm_audit_logs where object='account' and record_id=$1 and action='create'", [first.accountId]);
    expect(audit.map((r) => r.actor_id)).toEqual([U.a]);
  });

  it("a replay returns the first result and writes nothing; another user cannot reuse the key", async () => {
    const before = [await count("crm_accounts"), await count("crm_contacts"), await count("crm_activities"), await count("crm_event_members")];
    const again = ok(await commit("a", gamma(1)))[0].r;
    expect(again).toEqual({ ...first, replayed: true });
    expect([await count("crm_accounts"), await count("crm_contacts"), await count("crm_activities"), await count("crm_event_members")]).toEqual(before);
    expect((await commit("b", gamma(1))).code).toBe("42501");
  });

  it("an exact duplicate raises exists and writes nothing", async () => {
    await db.exec(`insert into crm_accounts (name,owner_id,country_code,external_ref) values ('Atlas Made Ltda','${U.b}','BR','atlas:BR:55')`);
    const before = await count("crm_accounts");
    for (const account of [
      { mode: "new", name: "Other name", country: "BR", taxId: "12345678000195" },
      { mode: "new", name: "Other name", country: "BR", atlasRef: "atlas:BR:55" },
      { mode: "new", name: "Other name", country: "BR", website: "gamma.com.br/en" },
      { mode: "new", name: "Other name", country: "BR", taxId: "11.222.333/0001-81" }, // invisible account
    ]) {
      const r = await commit("a", { captureKey: key(2), account, contact: { mode: "none" }, nominate: { mode: "self" } });
      expect(r.code).toBe("23505");
      expect(r.err).toBe("exists");
    }
    const dupContact = await commit("a", { captureKey: key(2), account: { mode: "none" }, contact: { mode: "new", lastName: "Other", email: "MARIA@gamma.com" }, nominate: { mode: "none" } });
    expect(dupContact.err).toBe("exists");
    expect(await count("crm_accounts")).toBe(before);
    expect(await count("crm_captures", `capture_key='${key(2)}'`)).toBe(0);
  });

  it("an existing visible contact with a comment writes only the note and the members", async () => {
    const before = [await count("crm_accounts"), await count("crm_contacts")];
    const r = ok(await commit("a", { captureKey: key(3), eventId: event, account: { mode: "existing", id: accA }, contact: { mode: "existing", id: contA }, nominate: { mode: "none" }, comment: "Called again" }))[0].r;
    expect(r).toMatchObject({ accountId: accA, contactId: contA, leadId: null, replayed: false });
    expect(r.noteId).toBeTruthy();
    expect(r.memberIds).toHaveLength(2);
    expect([await count("crm_accounts"), await count("crm_contacts")]).toEqual(before);
  });

  it("existing invisible records are forbidden", async () => {
    for (const p of [
      { account: { mode: "existing", id: accB }, contact: { mode: "none" } },
      { account: { mode: "none" }, contact: { mode: "existing", id: contB } },
      { account: { mode: "existing", id: accGone }, contact: { mode: "none" } },
    ]) {
      const r = await commit("a", { captureKey: key(4), nominate: { mode: "none" }, comment: "x", ...p });
      expect(r.code).toBe("42501");
    }
    expect(await count("crm_captures", `capture_key='${key(4)}'`)).toBe(0);
  });

  it("nominating another seller creates a lead for them, a notification, and no account", async () => {
    const accounts = await count("crm_accounts");
    const r = ok(await commit("a", {
      captureKey: key(5), eventId: event,
      account: { mode: "new", name: "Delta Seeds Ltda", country: "BR", website: "delta.com.br" },
      contact: { mode: "new", firstName: "Joao", lastName: "Costa", email: "joao@delta.com" },
      nominate: { mode: "user", userId: U.b }, comment: "Wants a quote",
    }))[0].r;
    expect(r).toMatchObject({ accountId: null, contactId: null, noteId: null });
    expect(await count("crm_accounts")).toBe(accounts);
    const [lead] = await s("select owner_id, source, company, last_name, message, raw_payload, created_by from crm_leads where id=$1", [r.leadId]);
    expect([lead.owner_id, lead.source, lead.company, lead.last_name, lead.message, lead.created_by]).toEqual([U.b, "event", "Delta Seeds Ltda", "Costa", "Wants a quote", U.a]);
    expect(lead.raw_payload).toMatchObject({ captureKey: key(5), nominatedBy: U.a });
    const [n] = await s("select user_id, params, record_id, dedupe_key from crm_notifications where kind='lead_nominated'");
    expect([n.user_id, n.record_id, n.dedupe_key]).toEqual([U.b, r.leadId, `capture:${key(5)}`]);
    expect(n.params).toMatchObject({ name: "Joao Costa", event: "Fair 2026" });
    expect(r.memberIds).toHaveLength(1);
    // the nominee owns the lead: the member is visible to them, not to the other rep's colleagues' records
    expect(ok(await q("b", "select object from crm_event_members where event_id=$1 order by object", [event])).map((x) => x.object)).toEqual(["lead"]);
    expect(ok(await q("a", "select object from crm_event_members where event_id=$1", [event])).map((x) => x.object).sort()).toEqual(["account", "account", "contact", "contact"]);
  });

  it("a lead without an event is sourced business_card", async () => {
    const r = ok(await commit("a", { captureKey: key(6), account: { mode: "none" }, contact: { mode: "new", lastName: "Lopes" }, nominate: { mode: "user", userId: U.b } }))[0].r;
    expect((await s("select source from crm_leads where id=$1", [r.leadId]))[0].source).toBe("business_card");
  });

  it("rejects a nominee who is the caller, inactive or read-only", async () => {
    for (const userId of [U.a, U.gone, U.ro]) {
      const r = await commit("a", { captureKey: key(7), account: { mode: "none" }, contact: { mode: "new", lastName: "Z" }, nominate: { mode: "user", userId } });
      expect(r.err).toBe("bad_nominee");
    }
  });

  it("self-take: an ownerless account is taken, an owned one is not, a pooled one is not", async () => {
    expect((await commit("a", { captureKey: key(18), account: { mode: "existing", id: accGone }, contact: { mode: "none" }, nominate: { mode: "self" } })).err).toBe("owner_taken");
    const taken = ok(await commit("mgr", { captureKey: key(8), account: { mode: "existing", id: accGone }, contact: { mode: "none" }, nominate: { mode: "self" }, comment: "Now mine" }))[0].r;
    expect(taken.accountId).toBe(accGone);
    expect((await s("select owner_id from crm_accounts where id=$1", [accGone]))[0].owner_id).toBe(U.mgr);
    expect((await s("select actor_id from crm_audit_logs where object='account' and record_id=$1 and action='owner_change'", [accGone])).map((r) => r.actor_id)).toEqual([U.mgr]);
    for (const [n, account] of [[9, accB], [10, accPool], [14, accFar]] as const) {
      const r = await commit("a", { captureKey: key(n), account: { mode: "existing", id: account }, contact: { mode: "none" }, nominate: { mode: "self" } });
      expect(r.err).toBe("owner_taken");
    }
    expect((await s("select owner_id from crm_accounts where id=$1", [accPool]))[0].owner_id).toBeNull();
    // taking an account that is already mine is a no-op
    ok(await commit("a", { captureKey: key(11), account: { mode: "existing", id: accA }, contact: { mode: "none" }, nominate: { mode: "self" } }));
  });

  it("rejects a malformed atlasRef in every account mode, before anything is stored", async () => {
    for (const [n, account] of [
      [15, { mode: "none", atlasRef: "bad" }],
      [16, { mode: "existing", id: accA, atlasRef: "atlas:br:1" }],
      [17, { mode: "new", name: "Zed Ltda", country: "BR", atlasRef: "atlas:BR:" + "x".repeat(121) }],
    ] as const) {
      expect((await commit("a", { captureKey: key(n), account, contact: { mode: "new", lastName: "Q" } })).err).toBe("validation");
      expect(await count("crm_captures", `capture_key='${key(n)}'`)).toBe(0);
    }
  });

  it("read-only users and empty requests are refused", async () => {
    expect((await commit("ro", gamma(12))).code).toBe("42501");
    expect((await commit("a", { captureKey: key(13), account: { mode: "none" }, contact: { mode: "none" }, nominate: { mode: "none" } })).err).toBe("validation");
    expect((await commit("a", { captureKey: "nope" })).err).toBe("validation");
  });

  it("clients cannot write the capture tables or read other users' captures", async () => {
    expect((await q("a", "insert into crm_captures (capture_key, user_id) values (gen_random_uuid(), $1)", [U.a])).err).toBeDefined();
    expect(ok(await q("b", "select capture_key from crm_captures where user_id=$1", [U.a]))).toHaveLength(0);
    expect(ok(await q("admin", "select capture_key from crm_captures where user_id=$1", [U.a])).length).toBeGreaterThan(0);
    expect((await q("a", "delete from crm_event_members")).err).toBeDefined();
  });

  it("a member can be unlinked by who captured it", async () => {
    const [m] = await s("select id from crm_event_members where event_id=$1 and object='lead'", [event]); // the capturer cannot see the nominee's lead, yet may unlink it
    expect(ok(await q("a", "select public.crm_event_member_unlink($1,$2) r", [event, m.id]))[0].r).toBe(true);
    expect(ok(await q("a", "select public.crm_event_member_unlink($1,$2) r", [event, m.id]))[0].r).toBe(false);
    expect(await count("crm_event_members", `id='${m.id}' and deleted_at is not null and deleted_by='${U.a}'`)).toBe(1);
  });

  it("soft delete: a rep cannot, the manager can, then non-admins no longer see the event", async () => {
    expect((await q("a", "select public.crm_event_soft_delete($1)", [event])).code).toBe("42501");
    expect(ok(await q("mgr", "select public.crm_event_soft_delete($1) r", [event]))[0].r).toBe(true);
    expect(ok(await q("a", "select id from crm_events where id=$1", [event]))).toHaveLength(0);
    expect(ok(await q("admin", "select id from crm_events where id=$1", [event]))).toHaveLength(1);
    expect((await commit("a", gamma(14, { account: { mode: "none" }, contact: { mode: "none" } }))).err).toBe("validation");
  });
});
