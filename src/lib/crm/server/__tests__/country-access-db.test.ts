/* eslint-disable @typescript-eslint/no-explicit-any -- untyped SQL result rows */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";

// Real PostgreSQL in memory. Every migration, then the users, then the country migration again
// (it is idempotent and its backfill is what gives the existing users Brazil).
const db = new PGlite({ extensions: { pgcrypto, pg_trgm } });
const id = (n: number) => `00000000-0000-4000-8000-0000000000${n}`;
const U = {
  admin: id(11), // super_admin: every country
  mgrUs: id(12), // sales_manager of the US team
  repUs: id(13), // sales_rep, US only, in mgrUs's team
  repBr: id(14), // sales_rep, BR only
  repBoth: id(15), // sales_rep, BR + US, no default
  roUs: id(16), // read_only, US only
  nobody: id(17), // sales_rep without any country
  mgrBr: id(18), // sales_manager, BR only (manages repBr)
};
type Who = keyof typeof U;
type Res = { rows?: Record<string, any>[]; err?: string };

const s = async (sql: string, p?: unknown[]) => (await db.query<Record<string, any>>(sql, p)).rows;
async function as(role: string, sql: string, p?: unknown[], who?: Who): Promise<Res> {
  const claims = who ? JSON.stringify({ sub: U[who], role: "authenticated" }) : "";
  await db.exec(`set role ${role}; select set_config('request.jwt.claims', '${claims}', false)`);
  try {
    return { rows: (await db.query<Record<string, any>>(sql, p)).rows };
  } catch (e) {
    return { err: (e as Error).message };
  } finally {
    await db.exec("reset role; select set_config('request.jwt.claims','',false)");
  }
}
const asUser = (who: Who, sql: string, p?: unknown[]) => as("authenticated", sql, p, who);
const names = async (who: Who, table: string, col = "name") =>
  ((await asUser(who, `select ${col} as name from ${table} order by 1`)).rows ?? []).map((r) => r.name as string);

const A = { us: id(31), br: id(32), brOfRepUs: id(33), none: id(34), usOfRepBoth: id(35), brOfRepBr: id(36) };
let stage = "";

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
  const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
  for (const f of files) await db.exec(readFileSync(path.join(dir, f), "utf8"));

  for (const [k, v] of Object.entries(U)) await db.exec(`insert into auth.users (id,email) values ('${v}','${k}@x.com')`);
  await db.exec(`
    update crm_users set role='super_admin', status='active' where id='${U.admin}';
    update crm_users set role='sales_manager', status='active' where id in ('${U.mgrUs}','${U.mgrBr}');
    update crm_users set role='sales_rep', status='active' where id in ('${U.repUs}','${U.repBr}','${U.repBoth}','${U.nobody}');
    update crm_users set role='read_only', status='active' where id='${U.roUs}';
    insert into crm_teams (id, name, manager_id) values ('${id(41)}', 'US team', '${U.mgrUs}'), ('${id(42)}', 'BR team', '${U.mgrBr}');
    update crm_users set team_id='${id(41)}' where id in ('${U.mgrUs}','${U.repUs}');
    update crm_users set team_id='${id(42)}' where id in ('${U.mgrBr}','${U.repBr}');
  `);

  // the country migration again, now that users exist: the backfill gives every non-admin Brazil
  await db.exec(readFileSync(path.join(dir, files.find((f) => f.includes("crm_country_access"))!), "utf8"));
}, 120_000);
afterAll(async () => {
  await db.close();
});

const seed = async () => {
  await db.exec(`
    delete from crm_user_countries;
    update crm_countries set active = true;
    insert into crm_user_countries (user_id, country_code, is_default) values
      ('${U.mgrUs}', 'US', true), ('${U.repUs}', 'US', true), ('${U.repBr}', 'BR', true),
      ('${U.repBoth}', 'BR', false), ('${U.repBoth}', 'US', false),
      ('${U.roUs}', 'US', true), ('${U.mgrBr}', 'BR', true);
  `);
};

describe("migration", () => {
  it("seeds every country of the Atlas menu (BR, US, ZA first) and gives the existing non-admin users Brazil (and not the admin)", async () => {
    const codes = (await s("select code from crm_countries order by sort_order, code")).map((r) => r.code as string);
    expect(codes.slice(0, 3)).toEqual(["BR", "US", "ZA"]);
    expect(codes).toHaveLength(47);
    // countries without any data yet are there too
    for (const cc of ["AR", "MX", "EC", "NL", "KE", "NZ", "CN"]) expect(codes).toContain(cc);
    const rows = await s("select user_id, country_code, is_default from crm_user_countries");
    expect(rows.length).toBe(7);
    expect(rows.every((r) => r.country_code === "BR" && r.is_default)).toBe(true);
    expect(rows.some((r) => r.user_id === U.admin)).toBe(false);
  });

  it("repair: a record of a country the first migration did not know was hidden; the repair shows it again and keeps admin-set access", async () => {
    // legacy-looking state: Norway has data but is not a known country; repBr holds only the automatic Brazil access;
    // mgrUs was set by an admin to the US only
    await db.exec(`insert into crm_accounts (name, country_code, owner_id) values ('Norsk Blomster', 'NO', '${U.repBr}')`);
    await db.exec(`insert into crm_accounts (name, country_code, owner_id) values ('Argentina Semillas', 'AR', '${U.repUs}')`);
    await db.exec(`delete from crm_user_countries where user_id = '${U.mgrUs}';
      insert into crm_user_countries (user_id, country_code, is_default, created_by) values ('${U.mgrUs}', 'US', true, '${U.admin}')`);
    expect(await names("repBr", "crm_accounts")).not.toContain("Norsk Blomster");

    await db.exec(readFileSync(path.resolve("supabase/migrations/20261217000000_crm_country_repair.sql"), "utf8"));

    expect(await names("repBr", "crm_accounts")).toContain("Norsk Blomster");
    expect((await s("select name from crm_countries where code = 'NO'"))[0].name).toBe("NO"); // found in the data, renamed later by an admin
    const rep = await s("select country_code, is_default from crm_user_countries where user_id = $1", [U.repBr]);
    // only the countries of what that person could already open (their own records): Brazil (default) and Norway
    expect(rep.map((r) => r.country_code).sort()).toEqual(["BR", "NO"]);
    expect(rep.find((r) => r.is_default)?.country_code).toBe("BR");
    // a manager gets the countries of the team; a person who owns nothing keeps just Brazil
    expect((await s("select country_code from crm_user_countries where user_id = $1 order by 1", [U.mgrBr])).map((r) => r.country_code)).toEqual(["BR", "NO"]);
    expect((await s("select country_code from crm_user_countries where user_id = $1", [U.nobody])).map((r) => r.country_code)).toEqual(["BR"]);
    expect((await s("select country_code from crm_user_countries where user_id = $1 order by 1", [U.repUs])).map((r) => r.country_code)).toEqual(["AR", "BR"]);
    expect((await s("select country_code from crm_user_countries where user_id = $1", [U.mgrUs])).map((r) => r.country_code)).toEqual(["US"]);
    expect((await s("select count(*)::int n from crm_user_countries where user_id = $1", [U.admin]))[0].n).toBe(0);
    // idempotent
    await db.exec(readFileSync(path.resolve("supabase/migrations/20261217000000_crm_country_repair.sql"), "utf8"));
    expect((await s("select count(*)::int n from crm_user_countries where user_id = $1", [U.repBr]))[0].n).toBe(rep.length);
    await db.exec("delete from crm_accounts where name in ('Norsk Blomster', 'Argentina Semillas')");
  });

  it("makes the seeded Oboya Horticulture company a US one", async () => {
    expect((await s("select country_code from crm_entities where id = $1", ["00000000-0000-4000-8000-000000000201"]))[0].country_code).toBe("US");
  });

  it("allows one default pipeline per country, not two for the same country", async () => {
    const p = async (cc: string | null, d: boolean) =>
      (await as("service_role", "insert into crm_pipelines (name, country_code, is_default) values ('x', $1, $2)", [cc, d])).err;
    const original = (await s("select id from crm_pipelines where is_default"))[0].id;
    await db.exec("update crm_pipelines set is_default = false where is_default");
    expect(await p("US", true)).toBeUndefined();
    expect(await p("ZA", true)).toBeUndefined();
    expect(await p("US", true)).toMatch(/duplicate key|unique/i);
    expect(await p(null, true)).toBeUndefined();
    expect(await p(null, true)).toMatch(/duplicate key|unique/i);
    await db.exec(`delete from crm_pipelines where name = 'x'; update crm_pipelines set is_default = true where id = '${original}'`);
  });

  it("gives a country its own pipeline: a copy of the shared one, once, and only by super_admin", async () => {
    const shared = (await s("select id from crm_pipelines where is_default and country_code is null"))[0].id;
    const sharedStages = (await s("select label, kind from crm_pipeline_stages where pipeline_id = $1 order by sort_order", [shared])).map((r) => `${r.label}/${r.kind}`);
    expect(sharedStages.length).toBeGreaterThan(2);
    const make = (who: Who, cc: string) => asUser(who, "select crm_create_country_pipeline($1) id", [cc]);
    expect((await make("mgrUs", "ZA")).err).toMatch(/forbidden/i);
    expect((await make("admin", "XX")).err).toMatch(/unknown country/i);
    const r = await make("admin", "ZA");
    expect(r.err).toBeUndefined();
    const own = await s("select id, is_default, country_code from crm_pipelines where country_code = 'ZA'");
    expect(own).toHaveLength(1);
    expect(own[0].is_default).toBe(true);
    expect((await s("select label, kind from crm_pipeline_stages where pipeline_id = $1 order by sort_order", [own[0].id])).map((x) => `${x.label}/${x.kind}`)).toEqual(sharedStages);
    expect((await make("admin", "ZA")).err).toMatch(/already has a pipeline/i);
    // the shared pipeline is untouched and still the default of the others
    expect((await s("select count(*)::int n from crm_pipelines where is_default and country_code is null"))[0].n).toBe(1);
  });
});

describe("the country wall", () => {
  beforeAll(async () => {
    await seed();
    await db.exec(`
      insert into crm_accounts (id, name, country_code, owner_id) values
        ('${A.us}', 'US-Acme', 'US', '${U.repUs}'),
        ('${A.br}', 'BR-Acme', 'BR', '${U.repBr}'),
        ('${A.brOfRepUs}', 'BR-OwnedByRepUs', 'BR', '${U.repUs}'),
        ('${A.usOfRepBoth}', 'US-OfRepBoth', 'US', '${U.repBoth}'),
        ('${A.brOfRepBr}', 'BR-ManagedByMgrBr', 'BR', '${U.repBr}');
      insert into crm_leads (last_name, company, country_code, owner_id, status, source) values
        ('US-Lead', 'US-Lead Co', 'US', '${U.repUs}', 'new', 'manual'),
        ('BR-Lead', 'BR-Lead Co', 'BR', '${U.repBr}', 'new', 'manual');
    `).catch(async (e) => {
      throw new Error(`seed failed: ${(e as Error).message}`);
    });
    stage = (await s("select id from crm_pipeline_stages where kind = 'open' order by sort_order limit 1"))[0].id;
  });

  it("shows a rep only the records of their country (and the country beats ownership)", async () => {
    expect(await names("repUs", "crm_accounts")).toEqual(["US-Acme"]); // BR-OwnedByRepUs is hidden although they own it
    expect(await names("repBr", "crm_accounts")).toEqual(["BR-Acme", "BR-ManagedByMgrBr"]);
    expect(await names("repBoth", "crm_accounts")).toEqual(["US-OfRepBoth"]); // two countries, own scope
  });

  it("applies to managers (team scope) and to read-only (all scope) as well", async () => {
    expect(await names("mgrUs", "crm_accounts")).toEqual(["US-Acme"]);
    expect(await names("mgrBr", "crm_accounts")).toEqual(["BR-Acme", "BR-ManagedByMgrBr"]);
    expect(await names("roUs", "crm_accounts")).toEqual(["US-Acme", "US-OfRepBoth"]);
  });

  it("shows super_admin everything, including rows with no country", async () => {
    await db.exec(`insert into crm_accounts (id, name, country_code, owner_id) values ('${A.none}', 'NoCountry', null, '${U.admin}')`);
    expect(await names("admin", "crm_accounts")).toEqual(["BR-Acme", "BR-ManagedByMgrBr", "BR-OwnedByRepUs", "NoCountry", "US-Acme", "US-OfRepBoth"]);
    for (const w of ["repUs", "repBr", "roUs", "mgrUs", "repBoth"] as Who[]) expect(await names(w, "crm_accounts")).not.toContain("NoCountry");
  });

  it("shows nothing to a user without a country", async () => {
    for (const t of ["crm_accounts", "crm_leads", "crm_contacts", "crm_opportunities", "crm_activities", "crm_cases"]) {
      expect((await asUser("nobody", `select 1 from ${t}`)).rows).toEqual([]);
    }
  });

  it("walls leads too", async () => {
    expect(await names("repUs", "crm_leads", "full_name")).toEqual(["US-Lead"]);
    expect(await names("repBr", "crm_leads", "full_name")).toEqual(["BR-Lead"]);
    expect(await names("roUs", "crm_leads", "full_name")).toEqual(["US-Lead"]);
  });

  it("stops a user from creating or moving a record into a country they do not have", async () => {
    const ins = (who: Who, cc: string) =>
      asUser(who, "insert into crm_accounts (name, country_code, owner_id) values ('Try', $1, $2) returning id", [cc, U[who]]);
    expect((await ins("repUs", "BR")).err).toMatch(/row-level security|owner_without_country/i);
    expect((await ins("repUs", "ZA")).err).toMatch(/row-level security|owner_without_country/i);
    expect((await ins("repUs", "US")).err).toBeUndefined();
    expect((await ins("repBoth", "BR")).err).toBeUndefined();
    // moving an own record out of the country
    const mv = await asUser("repUs", "update crm_accounts set country_code = 'BR' where id = $1", [A.us]);
    expect(mv.err).toMatch(/row-level security|owner_without_country/i);
    // and clearing the country
    expect((await asUser("repUs", "update crm_accounts set country_code = null where id = $1", [A.us])).err).toMatch(/row-level security|owner_without_country/i);
    await db.exec("delete from crm_accounts where name = 'Try'");
  });

  it("cannot edit a record of another country even if the rows were guessed", async () => {
    const r = await asUser("repUs", "update crm_accounts set name = 'hacked' where id = $1 returning id", [A.br]);
    expect(r.rows ?? []).toEqual([]);
    expect((await s("select name from crm_accounts where id = $1", [A.br]))[0].name).toBe("BR-Acme");
  });

  it("gives a new record the user's default country when none is sent, and refuses when there is none", async () => {
    const withDefault = await asUser("repUs", "insert into crm_accounts (name, owner_id) values ('AutoUS', $1) returning country_code", [U.repUs]);
    expect(withDefault.rows?.[0]?.country_code).toBe("US");
    // repBoth works in two countries and has no default: the record would be unassigned, so it is refused
    const noDefault = await asUser("repBoth", "insert into crm_accounts (name, owner_id) values ('AutoNone', $1) returning country_code", [U.repBoth]);
    expect(noDefault.err).toMatch(/row-level security/i);
    await db.exec("delete from crm_accounts where name in ('AutoUS','AutoNone')");
  });

  it("derives the market of opportunities, activities and cases from their account", async () => {
    const opp = await asUser("repUs", "insert into crm_opportunities (name, account_id, stage_id, owner_id) values ('Opp-US', $1, $2, $3) returning market", [A.us, stage, U.repUs]);
    expect(opp.err).toBeUndefined();
    expect(opp.rows?.[0].market).toBe("US");
    // an opportunity on an account of another country cannot even be created by this user
    const bad = await asUser("repUs", "insert into crm_opportunities (name, account_id, stage_id, owner_id) values ('Opp-BR', $1, $2, $3)", [A.brOfRepUs, stage, U.repUs]);
    expect(bad.err).toBeTruthy();

    await db.exec(`insert into crm_opportunities (name, account_id, stage_id, owner_id) values ('Opp-BR-svc', '${A.br}', '${stage}', '${U.repBr}')`);
    expect((await s("select market from crm_opportunities where name = 'Opp-BR-svc'"))[0].market).toBe("BR");

    const act = await asUser("repUs", "insert into crm_activities (type, subject, what_object, what_id, owner_id) values ('note', 'Act-US', 'account', $1, $2) returning market", [A.us, U.repUs]);
    expect(act.rows?.[0].market).toBe("US");
    await db.exec(`insert into crm_activities (type, subject, what_object, what_id, owner_id) values ('note', 'Act-BR', 'account', '${A.br}', '${U.repBr}')`);

    expect(await names("repUs", "crm_opportunities")).toEqual(["Opp-US"]);
    expect(await names("repBr", "crm_opportunities")).toEqual(["Opp-BR-svc"]);
    expect(((await asUser("repUs", "select subject from crm_activities order by subject")).rows ?? []).map((r) => r.subject)).toEqual(["Act-US"]);
    expect(((await asUser("repBr", "select subject from crm_activities order by subject")).rows ?? []).map((r) => r.subject)).toEqual(["Act-BR"]);
    expect(((await asUser("admin", "select subject from crm_activities order by subject")).rows ?? []).map((r) => r.subject)).toEqual(["Act-BR", "Act-US"]);
  });

  it("does not let a user hand a record to someone who cannot open its country (service role is not blocked)", async () => {
    const give = (who: Who, to: Who) => asUser(who, "update crm_accounts set owner_id = $2 where id = $1 returning id", [A.us, U[to]]);
    expect((await give("admin", "repBr")).err).toBe("owner_without_country");
    expect((await give("admin", "nobody")).err).toBe("owner_without_country");
    expect((await give("admin", "roUs")).err).toBeUndefined();
    expect((await give("admin", "repUs")).err).toBeUndefined();
    // creating a record owned by somebody from another country is refused as well
    const ins = await asUser("admin", "insert into crm_accounts (name, country_code, owner_id) values ('Mismatch', 'US', $1)", [U.repBr]);
    expect(ins.err).toBe("owner_without_country");
    // the service role (Atlas, imports, inbound leads) checks its owners in its own code
    expect((await as("service_role", "update crm_accounts set owner_id = $2 where id = $1", [A.us, U.repBr])).err).toBeUndefined();
    await db.exec(`update crm_accounts set owner_id = '${U.repUs}' where id = '${A.us}'`);
    // changing something else on an old record never trips the guard
    await db.exec(`update crm_accounts set owner_id = '${U.repBr}' where id = '${A.us}'`);
    expect((await asUser("admin", "update crm_accounts set phone = '1' where id = $1 returning id", [A.us])).err).toBeUndefined();
    await db.exec(`update crm_accounts set owner_id = '${U.repUs}' where id = '${A.us}'`);
  });

  it("keeps the market of an opportunity equal to its account, whatever was sent", async () => {
    const r = await asUser("repBoth", "insert into crm_opportunities (name, account_id, stage_id, owner_id, market) values ('Opp-forced', $1, $2, $3, 'BR') returning market", [A.usOfRepBoth, stage, U.repBoth]);
    expect(r.rows?.[0].market).toBe("US");
    await db.exec("delete from crm_opportunities where name = 'Opp-forced'");
  });

  it("lets the service role (Atlas, imports) write any country", async () => {
    const r = await as("service_role", "insert into crm_accounts (name, country_code, owner_id) values ('ZA-Svc', 'ZA', $1) returning country_code", [U.admin]);
    expect(r.rows?.[0].country_code).toBe("ZA");
    expect(await names("repUs", "crm_accounts")).not.toContain("ZA-Svc");
  });

  it("closes a country: nobody but super_admin works in an inactive one", async () => {
    await db.exec("update crm_countries set active = false where code = 'US'");
    expect(await names("repUs", "crm_accounts")).toEqual([]);
    expect(await names("roUs", "crm_accounts")).toEqual([]);
    expect(await names("repBoth", "crm_accounts")).toEqual([]); // only has the US row visible, BR rows belong to others
    expect(await names("admin", "crm_accounts")).toContain("US-Acme");
    await db.exec("update crm_countries set active = true where code = 'US'");
    expect(await names("repUs", "crm_accounts")).toEqual(["US-Acme"]);
  });

  it("stops at once for a disabled user", async () => {
    await db.exec(`update crm_users set status = 'disabled' where id = '${U.repUs}'`);
    expect(await names("repUs", "crm_accounts")).toEqual([]);
    await db.exec(`update crm_users set status = 'active' where id = '${U.repUs}'`);
  });

  it("answers crm_can_country: null and unknown countries only for super_admin", async () => {
    const q = async (who: Who, cc: string | null) => (await asUser(who, "select crm_can_country($1) ok", [cc])).rows?.[0].ok;
    expect(await q("admin", null)).toBe(true);
    expect(await q("admin", "ZA")).toBe(true);
    expect(await q("repUs", null)).toBe(false);
    expect(await q("repUs", "us")).toBe(true); // case-insensitive
    expect(await q("repUs", "BR")).toBe(false);
    expect(await q("nobody", "US")).toBe(false);
  });
});

describe("who may change access", () => {
  beforeAll(seed);

  it("lets a user read only their own country rows", async () => {
    const mine = (await asUser("repBoth", "select country_code from crm_user_countries order by 1")).rows ?? [];
    expect(mine.map((r) => r.country_code)).toEqual(["BR", "US"]);
    const all = (await asUser("admin", "select user_id from crm_user_countries")).rows ?? [];
    expect(all.length).toBe(7);
  });

  it("does not let a user (or a manager) give themselves or anyone a country", async () => {
    for (const who of ["repUs", "mgrUs", "roUs"] as Who[]) {
      const r = await asUser(who, "insert into crm_user_countries (user_id, country_code) values ($1, 'BR')", [U[who]]);
      expect(r.err).toMatch(/row-level security/i);
      const u = await asUser(who, "update crm_user_countries set country_code = 'BR' where user_id = $1 returning id", [U[who]]);
      expect(u.rows ?? []).toEqual([]);
      const d = await asUser(who, "delete from crm_user_countries where user_id = $1 returning id", [U[who]]);
      expect(d.rows ?? []).toEqual([]);
    }
    expect((await asUser("admin", "insert into crm_user_countries (user_id, country_code) values ($1, 'ZA') returning id", [U.repUs])).err).toBeUndefined();
    await db.exec(`delete from crm_user_countries where user_id = '${U.repUs}' and country_code = 'ZA'`);
  });

  it("does not let a non-admin open or close a country", async () => {
    expect((await asUser("mgrUs", "update crm_countries set active = false where code = 'US' returning code")).rows ?? []).toEqual([]);
    expect((await asUser("mgrUs", "insert into crm_countries (code, name) values ('IS', 'Iceland')")).err).toMatch(/row-level security/i);
    expect((await asUser("admin", "insert into crm_countries (code, name) values ('IS', 'Iceland')")).err).toBeUndefined();
  });

  it("replaces the countries of a person atomically, and only for super_admin", async () => {
    const set = (who: Who, target: Who, codes: string[], def: string | null) =>
      asUser(who, "select crm_set_user_countries($1, $2::text[], $3)", [U[target], codes, def]);
    expect((await set("mgrUs", "repUs", ["US", "BR"], "US")).err).toMatch(/forbidden/i);
    expect((await set("admin", "repUs", ["US", "BR"], "ZA")).err).toMatch(/default country/i);
    expect((await set("admin", "repUs", ["US", "XX"], "US")).err).toMatch(/unknown country/i);
    expect((await set("admin", "repUs", ["us", "br"], "br")).err).toBeUndefined();
    expect((await s("select country_code, is_default from crm_user_countries where user_id = $1 order by 1", [U.repUs])).map((r) => `${r.country_code}${r.is_default ? "*" : ""}`)).toEqual(["BR*", "US"]);
    expect((await set("admin", "repUs", ["US"], null)).err).toBeUndefined();
    expect((await s("select country_code, is_default from crm_user_countries where user_id = $1", [U.repUs])).map((r) => `${r.country_code}${r.is_default ? "*" : ""}`)).toEqual(["US"]);
    expect((await set("admin", "repUs", [], null)).err).toBeUndefined();
    expect((await s("select 1 from crm_user_countries where user_id = $1", [U.repUs])).length).toBe(0);
    expect((await asUser("admin", "select crm_set_user_countries($1, '{US}', null)", [id(99)])).err).toMatch(/unknown user/i);
    await seed();
  });

  it("keeps one default country per user", async () => {
    const r = await as("service_role", "update crm_user_countries set is_default = true where user_id = $1 and country_code = 'BR'", [U.repBoth]);
    expect(r.err).toBeUndefined();
    const dup = await as("service_role", "update crm_user_countries set is_default = true where user_id = $1 and country_code = 'US'", [U.repBoth]);
    expect(dup.err).toMatch(/duplicate key|unique/i);
  });

  it("tells Atlas whether an owner can open a country (service role only)", async () => {
    const q = async (user: string, cc: string) => (await s("select crm_user_has_country($1, $2) ok", [user, cc]))[0].ok;
    expect(await q(U.repUs, "US")).toBe(true);
    expect(await q(U.repUs, "BR")).toBe(false);
    expect(await q(U.admin, "ZA")).toBe(true);
    expect(await q(U.nobody, "US")).toBe(false);
    expect((await asUser("repUs", "select crm_user_has_country($1,'US')", [U.repUs])).err).toMatch(/permission denied/i);
  });
});
