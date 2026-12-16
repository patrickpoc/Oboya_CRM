/* eslint-disable @typescript-eslint/no-explicit-any -- untyped SQL result rows */
import { BRAZIL_FIXTURE_SQL } from "./country-fixture";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";

// Real PostgreSQL in memory. Every migration runs once, then the account-pool
// migrations run a second time (idempotency). pg_cron does not exist here, so
// the cron migration must be a no-op.
const db = new PGlite({ extensions: { pgcrypto, pg_trgm } });
const id = (n: number) => `00000000-0000-4000-8000-0000000000${n}`;
const U = { admin: id(11), mgr: id(12), a: id(13), b: id(14), c: id(15), ro: id(16), mgr2: id(17) };
type Who = keyof typeof U;
type Row = Record<string, any>;
type Res = { rows?: Row[]; err?: string; code?: string };

const s = async (sql: string, p?: unknown[]) => (await db.query<Record<string, any>>(sql, p)).rows;
async function q(who: Who, sql: string, p?: unknown[]): Promise<Res> {
  await db.exec(`set role authenticated; select set_config('request.jwt.claims', '${JSON.stringify({ sub: U[who], role: "authenticated" })}', false)`);
  try {
    return { rows: (await db.query<Record<string, any>>(sql, p)).rows };
  } catch (e) {
    return { err: (e as Error).message, code: (e as { code?: string }).code };
  } finally {
    await db.exec("reset role; select set_config('request.jwt.claims','',false)");
  }
}
const okRows = (r: Res) => {
  expect(r.err).toBeUndefined();
  return r.rows!;
};

let n = 0;
const newAccount = async (owner: Who = "a") =>
  (await s(`insert into crm_accounts (name, owner_id) values ('Acct ${++n}', '${U[owner]}') returning id`))[0].id as string;
const age = (acc: string, interval: string) =>
  db.exec(`update crm_account_inactivity set last_activity_at = now() - interval '${interval}', owner_since = now() - interval '${interval}', warned_at = null where account_id = '${acc}'`);
const inact = async (acc: string) => (await s("select * from crm_account_inactivity where account_id=$1", [acc]))[0];
const account = async (acc: string) => (await s("select * from crm_accounts where id=$1", [acc]))[0];
const notifs = async (user: string, kind: string, rec?: string) =>
  (await s("select count(*)::int n from crm_notifications where user_id=$1 and kind=$2 and ($3::uuid is null or record_id=$3)", [user, kind, rec ?? null]))[0].n as number;
const run = async (at = "now()", trigger = "manual") => (await s(`select crm_run_account_pool(${at},'${trigger}',null) r`))[0].r;
const release = async (acc: string, owner: Who = "a") => {
  await age(acc, "7 months");
  await run();
  const a = await account(acc);
  expect([a.owner_id, a.pool_former_owner_id]).toEqual([null, U[owner]]);
};
const contact = async (acc: string, owner: Who) =>
  (await s(`insert into crm_contacts (account_id, last_name, owner_id) values ('${acc}','C${++n}','${U[owner]}') returning id`))[0].id as string;

let pipe = "", s1 = "", won = "";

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
  for (const f of files.filter((f) => f.includes("account_pool"))) await db.exec(readFileSync(path.join(dir, f), "utf8"));

  for (const [k, v] of Object.entries(U)) await db.exec(`insert into auth.users (id,email) values ('${v}','${k}@x.com')`);
  const roles: Record<Who, string> = { admin: "super_admin", mgr: "sales_manager", mgr2: "sales_manager", a: "sales_rep", b: "sales_rep", c: "sales_rep", ro: "read_only" };
  for (const [k, r] of Object.entries(roles)) await db.exec(`update crm_users set role='${r}', status='active' where id='${U[k as Who]}'`);
  await db.exec(BRAZIL_FIXTURE_SQL);
  await db.exec(`insert into crm_teams (id,name,manager_id) values ('${id(21)}','A','${U.mgr}'), ('${id(22)}','B','${U.mgr2}');
    update crm_users set team_id='${id(21)}' where id in ('${U.a}','${U.b}'); update crm_users set team_id='${id(22)}' where id='${U.c}'`);
  pipe = (await s("select id from crm_pipelines where is_default"))[0].id;
  s1 = (await s("select id from crm_pipeline_stages where pipeline_id=$1 and kind='open' order by sort_order", [pipe]))[0].id;
  won = (await s("select id from crm_pipeline_stages where pipeline_id=$1 and kind='won' limit 1", [pipe]))[0].id;
}, 120_000);
afterAll(async () => { await db.close(); });

describe("migration", () => {
  it("grants the module, seeds a disabled policy, and is a no-op without pg_cron", async () => {
    const mx = (await s("select matrix from crm_access_control"))[0].matrix;
    expect([mx.super_admin.account_pool, mx.sales_manager.account_pool, mx.sales_rep.account_pool, mx.read_only.account_pool])
      .toEqual(["full", ["view", "create", "edit"], ["view", "create"], ["view"]]);
    const set = (await s("select * from crm_account_pool_settings"))[0];
    expect([set.enabled, set.warn_after_months, set.release_after_months, set.lock_months, set.active_since]).toEqual([false, 5, 6, 6, null]);
    expect((await s("select count(*)::int n from pg_extension where extname = 'pg_cron'"))[0].n).toBe(0);
    await expect(db.exec("update crm_account_pool_settings set warn_after_months = 6, release_after_months = 6")).rejects.toThrow();
  });

  it("keeps earlier notification kinds allowed and adds the pool kinds", async () => {
    const def = (await s("select pg_get_constraintdef(oid) d from pg_constraint where conname = 'crm_notifications_kind_check'"))[0].d as string;
    for (const k of ["lead_assigned", "stalled_deal", "account_inactivity_warning", "account_released", "account_reclaim_requested", "account_reclaim_decided"]) {
      expect(def).toContain(k);
    }
  });
});

describe("activity stamping", () => {
  let acc = "", ct = "", opp = "";
  const reset = () => db.exec(`update crm_account_inactivity set last_activity_at = now() - interval '1 year' where account_id = '${acc}'`);
  const moved = async () => new Date((await inact(acc)).last_activity_at).getTime() > Date.now() - 3600_000;

  it("a done call on a contact and an outbound email on an opportunity move it forward", async () => {
    acc = await newAccount();
    ct = await contact(acc, "a");
    opp = (await s(`insert into crm_opportunities (name,account_id,pipeline_id,stage_id,owner_id) values ('O','${acc}','${pipe}','${s1}','${U.a}') returning id`))[0].id;
    await reset();
    okRows(await q("a", `insert into crm_activities (type,subject,status,what_object,what_id,owner_id) values ('call','x','done','contact','${ct}','${U.a}')`));
    expect(await moved()).toBe(true);
    await reset();
    okRows(await q("a", `insert into crm_activities (type,subject,status,what_object,what_id,owner_id) values ('email','x','done','opportunity','${opp}','${U.a}')`));
    expect(await moved()).toBe(true);
  });

  it("an open task completed later counts only when done", async () => {
    await reset();
    const t = okRows(await q("a", `insert into crm_activities (type,subject,what_object,what_id,owner_id) values ('task','t','account','${acc}','${U.a}') returning id`));
    expect(await moved()).toBe(false);
    okRows(await q("a", "update crm_activities set status='done' where id=$1 returning id", [t[0].id]));
    expect(await moved()).toBe(true);
  });

  it("inbound emails, automated activities, account edits and backdated activities do not", async () => {
    await reset();
    okRows(await q("a", `insert into crm_activities (type,subject,status,what_object,what_id,owner_id,meta) values ('email','x','done','contact','${ct}','${U.a}','{"direction":"inbound"}')`));
    await db.exec(`insert into crm_activities (type,subject,status,what_object,what_id,owner_id,meta) values ('call','x','done','account','${acc}','${U.a}','{"automation":{"kind":"x"}}')`);
    okRows(await q("a", "update crm_accounts set phone='123' where id=$1 returning id", [acc]));
    expect(await moved()).toBe(false);
    // privileged inserts may backdate: the stored value never moves backwards
    await db.exec(`update crm_account_inactivity set last_activity_at = now() - interval '1 day' where account_id = '${acc}'`);
    await db.exec(`insert into crm_activities (type,subject,status,what_object,what_id,owner_id,created_at,completed_at) values ('call','old','done','account','${acc}','${U.a}', now() - interval '2 years', now() - interval '2 years')`);
    const t = new Date((await inact(acc)).last_activity_at).getTime();
    expect(Date.now() - t).toBeGreaterThan(23 * 3600_000);
  });

  it("opportunity changes and new contacts count; automation-attributed changes do not", async () => {
    await reset();
    okRows(await q("a", "update crm_opportunities set next_step='call' where id=$1 returning id", [opp]));
    expect(await moved()).toBe(true);
    await reset();
    okRows(await q("a", "update crm_opportunities set name='renamed' where id=$1 returning id", [opp]));
    expect(await moved()).toBe(false);
    await contact(acc, "a");
    expect(await moved()).toBe(true);
  });
});

describe("runner", () => {
  it("is skipped while the policy is disabled and releases nothing", async () => {
    const acc = await newAccount();
    await age(acc, "3 years");
    const r = await run();
    expect([r.status, r.counts.poolReleased]).toEqual(["skipped", 0]);
    expect((await account(acc)).owner_id).toBe(U.a);
  });

  it("enabling stamps active_since, so dormant accounts are not released on day one", async () => {
    const acc = await newAccount();
    await age(acc, "2 years");
    okRows(await q("admin", "update crm_account_pool_settings set enabled = true returning id"));
    expect((await s("select active_since from crm_account_pool_settings"))[0].active_since).not.toBeNull();
    const r = await run();
    expect([r.status, r.counts.poolWarned, r.counts.poolReleased]).toEqual(["ok", 0, 0]);
    expect((await account(acc)).owner_id).toBe(U.a);
    await db.exec("update crm_account_pool_settings set active_since = now() - interval '10 years'");
  });

  it("warns once, never twice, and re-arms after new activity", async () => {
    const acc = await newAccount();
    await age(acc, "5 months 1 day");
    const r1 = await run();
    expect(r1.counts.poolWarned).toBe(1);
    expect(await notifs(U.a, "account_inactivity_warning", acc)).toBe(1);
    await run("now()", "pg_cron");
    expect(await notifs(U.a, "account_inactivity_warning", acc)).toBe(1);
    await db.exec(`insert into crm_activities (type,subject,status,what_object,what_id,owner_id) values ('call','x','done','account','${acc}','${U.a}')`);
    expect((await run()).counts.poolWarned).toBe(0);
    await run("now() + interval '5 months 1 day'");
    expect(await notifs(U.a, "account_inactivity_warning", acc)).toBe(2);
  });

  it("releases at 6 months: pool row, lock, notification and Automation audit; then idempotent", async () => {
    const acc = await newAccount();
    await age(acc, "6 months 1 day");
    const r1 = await run();
    expect(r1.counts.poolReleased).toBeGreaterThanOrEqual(1);
    const a = await account(acc);
    expect([a.owner_id, a.pool_reason, a.pool_former_owner_id]).toEqual([null, "inactivity", U.a]);
    expect(a.pooled_at).not.toBeNull();
    const lock = (await s("select *, locked_until = released_at + interval '6 months' ok from crm_account_reclaim_locks where account_id=$1", [acc]));
    expect(lock).toHaveLength(1);
    expect([lock[0].user_id, lock[0].ok]).toEqual([U.a, true]);
    expect(await notifs(U.a, "account_released", acc)).toBe(1);
    const au = (await s("select actor_id, actor_name, context, action from crm_audit_logs where object='account' and record_id=$1 and action='owner_change' order by id desc limit 1", [acc]))[0];
    expect([au.actor_name, au.actor_id, au.context.kind]).toEqual(["Automation", null, "account_pool_release"]);
    const r2 = await run();
    expect(r2.counts.poolReleased).toBe(0);
    expect((await s("select count(*)::int n from crm_account_reclaim_locks where account_id=$1", [acc]))[0].n).toBe(1);
  });

  it("notifies the manager on release when configured", async () => {
    await db.exec("update crm_account_pool_settings set notify_manager_on_release = true");
    const acc = await newAccount();
    await age(acc, "7 months");
    await run();
    expect(await notifs(U.mgr, "account_released", acc)).toBe(1);
    await db.exec("update crm_account_pool_settings set notify_manager_on_release = false");
  });

  it("stores only the SQLSTATE of a failing section", async () => {
    await db.exec("alter table crm_notifications rename to crm_notifications_x");
    try {
      const acc = await newAccount();
      await age(acc, "5 months 1 day");
      const r = await run();
      expect(r.status).not.toBe("ok");
      for (const e of r.errors) expect(e.message).toMatch(/^SQLSTATE [0-9A-Z]{5}$/);
    } finally {
      await db.exec("alter table crm_notifications_x rename to crm_notifications");
    }
  });
});

describe("pool visibility and claim", () => {
  let acc = "", ct = "", openOpp = "", closedOpp = "";

  it("a rep with pool.view sees a pooled account but cannot update it; others do not see it", async () => {
    acc = await newAccount("a");
    ct = await contact(acc, "a");
    openOpp = (await s(`insert into crm_opportunities (name,account_id,pipeline_id,stage_id,owner_id) values ('Open','${acc}','${pipe}','${s1}','${U.a}') returning id`))[0].id;
    closedOpp = (await s(`insert into crm_opportunities (name,account_id,pipeline_id,stage_id,owner_id) values ('Won','${acc}','${pipe}','${won}','${U.a}') returning id`))[0].id;
    await release(acc);
    expect(okRows(await q("b", "select id from crm_accounts where id=$1", [acc]))).toHaveLength(1);
    expect(okRows(await q("ro", "select id from crm_accounts where id=$1", [acc]))).toHaveLength(1);
    const upd = await q("b", "update crm_accounts set phone='1' where id=$1 returning id", [acc]);
    expect(upd.err !== undefined || upd.rows!.length === 0).toBe(true);
    const forge = await q("a", "update crm_accounts set pooled_at=null where id=$1 returning id", [acc]);
    expect(forge.err !== undefined || forge.rows!.length === 0).toBe(true);
    await db.exec(`update crm_users set permission_overrides='{"denies":{"account_pool":["view"]}}' where id='${U.c}'`);
    expect(okRows(await q("c", "select id from crm_accounts where id=$1", [acc]))).toHaveLength(0);
    await db.exec(`update crm_users set permission_overrides='{}' where id='${U.c}'`);
  });

  it("read_only cannot claim; the former owner is locked out; clients cannot touch pool columns on their own account", async () => {
    expect((await q("ro", "select crm_account_pool_claim($1)", [acc])).code).toBe("42501");
    const locked = await q("a", "select crm_account_pool_claim($1)", [acc]);
    expect(locked.err).toBe("reclaim_locked");
    const own = await newAccount("b");
    okRows(await q("b", "update crm_accounts set pool_reason='manual', pooled_at=now() where id=$1 returning id", [own]).then((r) => (r.err ? { rows: [{}] } : r)));
    expect((await account(own)).pool_reason).toBeNull();
  });

  it("claim moves the account, the former owner's contacts and open opportunities; closed stay; owner_since resets", async () => {
    await age(acc, "7 months");
    await db.exec(`update crm_account_inactivity set last_activity_at = now() - interval '7 months' where account_id='${acc}'`);
    okRows(await q("b", "select crm_account_pool_claim($1)", [acc]));
    const a = await account(acc);
    expect([a.owner_id, a.pooled_at, a.pool_former_owner_id]).toEqual([U.b, null, null]);
    expect((await s("select owner_id from crm_contacts where id=$1", [ct]))[0].owner_id).toBe(U.b);
    expect((await s("select owner_id from crm_opportunities where id=$1", [openOpp]))[0].owner_id).toBe(U.b);
    expect((await s("select owner_id from crm_opportunities where id=$1", [closedOpp]))[0].owner_id).toBe(U.a);
    expect(Date.now() - new Date((await inact(acc)).owner_since).getTime()).toBeLessThan(3600_000);
    // the second claim of an account that is no longer pooled
    expect((await q("c", "select crm_account_pool_claim($1)", [acc])).err).toBe("not_in_pool");
  });

  it("the lock also stops a plain owner change; a client GUC cannot bypass it; it ends with locked_until", async () => {
    const r = await q("admin", "update crm_accounts set owner_id=$2 where id=$1 returning id", [acc, U.a]);
    expect(r.err).toBe("reclaim_locked");
    await db.exec("reset role");
    await q("admin", "select set_config('crm.pool_override','request:x|assign',false)");
    expect((await q("admin", "update crm_accounts set owner_id=$2 where id=$1 returning id", [acc, U.a])).err).toBe("reclaim_locked");
    await db.exec(`update crm_account_reclaim_locks set locked_until = now() - interval '1 day' where account_id='${acc}'`);
    okRows(await q("admin", "update crm_accounts set owner_id=$2 where id=$1 returning id", [acc, U.a]));
  });

  it("after the lock ends the former owner claims normally", async () => {
    const x = await newAccount("a");
    await release(x);
    await db.exec(`update crm_account_reclaim_locks set locked_until = now() - interval '1 day' where account_id='${x}'`);
    okRows(await q("a", "select crm_account_pool_claim($1)", [x]));
    expect((await account(x)).owner_id).toBe(U.a);
  });
});

describe("reclaim approval", () => {
  const req = async (acc: string, who: Who = "a", reason = "I was working on it") =>
    q(who, "select crm_account_pool_request_reclaim($1,$2) r", [acc, reason]);
  const status = async (rid: string) => (await s("select status, decided_by from crm_account_claim_requests where id=$1", [rid]))[0];

  it("request, duplicate, manager notified, approval hands the account back and lifts the lock", async () => {
    const acc = await newAccount("a");
    await release(acc);
    const r = okRows(await req(acc));
    const rid = r[0].r.id as string;
    expect(await notifs(U.mgr, "account_reclaim_requested", acc)).toBe(1);
    expect((await req(acc)).err).toBe("request_pending");
    expect((await req(acc, "b")).err).toBe("not_locked");
    expect((await q("a", "select crm_account_pool_decide($1,'approve',null)", [rid])).code).toBe("42501");
    expect((await q("mgr2", "select crm_account_pool_decide($1,'approve',null)", [rid])).code).toBe("P0002");
    expect(okRows(await q("a", "select id from crm_account_claim_requests"))).toHaveLength(1);
    expect(okRows(await q("b", "select id from crm_account_claim_requests"))).toHaveLength(0);
    expect(okRows(await q("mgr", "select id from crm_account_claim_requests where id=$1", [rid]))).toHaveLength(1);
    expect(okRows(await q("mgr2", "select id from crm_account_claim_requests where id=$1", [rid]))).toHaveLength(0);

    okRows(await q("mgr", "select crm_account_pool_decide($1,'approve','ok')", [rid]));
    expect(await status(rid)).toEqual({ status: "approved", decided_by: U.mgr });
    expect((await account(acc)).owner_id).toBe(U.a);
    expect((await s("select count(*)::int n from crm_account_reclaim_locks where account_id=$1 and lifted_at is not null", [acc]))[0].n).toBe(1);
    expect(await notifs(U.a, "account_reclaim_decided", acc)).toBe(1);
    expect((await q("mgr", "select crm_account_pool_decide($1,'approve',null)", [rid])).err).toBe("request_not_pending");
  });

  it("reject leaves the account pooled; the requester can cancel and cannot decide their own request", async () => {
    const acc = await newAccount("a");
    await release(acc);
    const rid = okRows(await req(acc))[0].r.id as string;
    okRows(await q("mgr", "select crm_account_pool_decide($1,'reject','no')", [rid]));
    expect((await status(rid)).status).toBe("rejected");
    expect((await account(acc)).owner_id).toBeNull();
    const rid2 = okRows(await req(acc))[0].r.id as string;
    expect((await q("b", "select crm_account_pool_cancel_request($1)", [rid2])).code).toBe("P0002");
    okRows(await q("a", "select crm_account_pool_cancel_request($1)", [rid2]));
    expect((await status(rid2)).status).toBe("cancelled");
    // a manager requesting for their own released account cannot self-approve
    const own = await newAccount("mgr");
    await release(own, "mgr");
    const mrid = okRows(await req(own, "mgr"))[0].r.id as string;
    expect((await q("mgr", "select crm_account_pool_decide($1,'approve',null)", [mrid])).code).toBe("42501");
    okRows(await q("admin", "select crm_account_pool_decide($1,'approve',null)", [mrid]));
  });

  it("a request on an account claimed meanwhile expires", async () => {
    const acc = await newAccount("a");
    await release(acc);
    const rid = okRows(await req(acc))[0].r.id as string;
    okRows(await q("c", "select crm_account_pool_claim($1)", [acc]));
    expect((await status(rid)).status).toBe("expired");
    expect(await notifs(U.a, "account_reclaim_decided", acc)).toBeGreaterThanOrEqual(1);
  });

  it("the runner expires pending requests whose lock ended", async () => {
    const acc = await newAccount("a");
    await release(acc);
    const rid = okRows(await req(acc))[0].r.id as string;
    await db.exec(`update crm_account_reclaim_locks set locked_until = now() - interval '1 day' where account_id='${acc}'`);
    const r = await run();
    expect(r.counts.poolRequestsExpired).toBe(1);
    expect((await status(rid)).status).toBe("expired");
  });

  it("management assigns a pooled account to a visible eligible user, lifting the lock; others fail", async () => {
    const acc = await newAccount("a");
    await release(acc);
    const rid = okRows(await req(acc))[0].r.id as string;
    expect((await q("a", "select crm_account_pool_assign($1,$2)", [acc, U.a])).code).toBe("42501");
    expect((await q("mgr", "select crm_account_pool_assign($1,$2)", [acc, U.c])).err).toBe("invalid_owner"); // other team
    await db.exec(`update crm_users set status='disabled' where id='${U.b}'`);
    expect((await q("mgr", "select crm_account_pool_assign($1,$2)", [acc, U.b])).err).toBe("invalid_owner");
    await db.exec(`update crm_users set status='active' where id='${U.b}'`);
    okRows(await q("mgr", "select crm_account_pool_assign($1,$2)", [acc, U.a]));
    expect((await account(acc)).owner_id).toBe(U.a);
    expect((await status(rid)).status).toBe("approved");
    expect((await q("mgr", "select crm_account_pool_assign($1,$2)", [acc, U.b])).err).toBe("not_in_pool");
  });

  it("a locked manager cannot assign the account to themselves or approve their own request; an admin can", async () => {
    const acc = await newAccount("mgr");
    await release(acc, "mgr");
    expect((await q("mgr", "select crm_account_pool_assign($1,$2)", [acc, U.mgr])).err).toBe("reclaim_locked");
    expect((await account(acc)).owner_id).toBeNull();
    const rid = okRows(await req(acc, "mgr"))[0].r.id as string;
    expect((await q("mgr", "select crm_account_pool_assign($1,$2)", [acc, U.mgr])).err).toBe("reclaim_locked");
    expect((await status(rid)).status).toBe("pending");
    expect((await account(acc)).owner_id).toBeNull();
    okRows(await q("admin", "select crm_account_pool_assign($1,$2)", [acc, U.admin]));
    expect((await account(acc)).owner_id).toBe(U.admin);
  });

  it("an admin self-assign lifts their own lock", async () => {
    const acc = await newAccount("admin");
    await release(acc, "admin");
    okRows(await q("admin", "select crm_account_pool_assign($1,$2)", [acc, U.admin]));
    expect((await account(acc)).owner_id).toBe(U.admin);
    expect((await s("select count(*)::int n from crm_account_reclaim_locks where account_id=$1 and user_id=$2 and lifted_at is not null", [acc, U.admin]))[0].n).toBe(1);
  });

  it("approving needs accounts.edit as well", async () => {
    const acc = await newAccount("a");
    await release(acc);
    const rid = okRows(await req(acc))[0].r.id as string;
    await db.exec(`update crm_users set permission_overrides = '{"denies":{"accounts":["edit"]}}'::jsonb where id='${U.mgr}'`);
    const r = await q("mgr", "select crm_account_pool_decide($1,'approve',null)", [rid]);
    expect(r.code).toBe("42501");
  });
});

describe("security", () => {
  it("clients cannot call the runner or the internals", async () => {
    const acc = await newAccount("a");
    for (const f of [
      "crm_run_account_pool(now(),'manual',null)",
      `crm_account_pool_assign_internal('${acc}','${U.a}')`,
      `crm_account_touch('${acc}', now())`,
      `crm_activity_counts('call','done','{}'::jsonb)`,
    ]) {
      expect((await q("admin", `select ${f}`)).err, f).toBeDefined();
    }
  });

  it("settings: manager and rep read, only automation.edit writes; the new tables take no client writes", async () => {
    expect(okRows(await q("b", "select enabled from crm_account_pool_settings"))).toHaveLength(1);
    expect((await q("mgr", "update crm_account_pool_settings set lock_months=3 returning id")).rows ?? []).toHaveLength(0);
    expect(okRows(await q("admin", "update crm_account_pool_settings set lock_months=6 returning id"))).toHaveLength(1);
    expect((await q("admin", "insert into crm_account_reclaim_locks (account_id,user_id,locked_until) values ($1,$2,now())", [await newAccount("a"), U.a])).err).toBeDefined();
    expect((await q("admin", "insert into crm_account_claim_requests (account_id,reason) values ($1,'x')", [await newAccount("a")])).err).toBeDefined();
    expect((await q("admin", "insert into crm_account_inactivity (account_id,last_activity_at,owner_since) values ($1,now(),now())", [await newAccount("a")])).err).toBeDefined();
  });
});
