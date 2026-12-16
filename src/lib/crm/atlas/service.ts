import type { SupabaseClient } from "@supabase/supabase-js";
import { normalizeName, normalizeRegistration, sameCity, atlasRefCountry } from "./normalize";
import {
  buildStatus,
  latestTimestamp,
  type AtlasStatus,
  type OpportunityRow,
  type StageKind,
} from "./status";
import type { AtlasCompany, SendPayload } from "./schema";

/**
 * Database logic of the Atlas endpoints. The client is injected: the routes under src/app/api/inbound/atlas pass the
 * service-role client (allowed there by AGENTS.md rule 7), the tests pass a fake. Nothing here imports the admin client.
 */

type Db = SupabaseClient;

export type AccountRow = {
  id: string;
  name: string;
  owner_id: string | null;
  tax_id?: string | null;
  billing_city?: string | null;
  billing_state?: string | null;
  external_ref?: string | null;
  country_code?: string | null;
  updated_at?: string;
};

const ACCOUNT_COLS = "id, name, owner_id, tax_id, billing_city, billing_state, external_ref, country_code, updated_at";

/** Ids per `.in()` filter: they travel in the URL, so a long list would hit the gateway limit. */
const IN_CHUNK = 100;
/** Activities read per chunk of accounts (a busy account cannot push the others' last activity out). */
const ACTIVITY_CAP = 1000;

/** Escapes LIKE wildcards so ilike behaves as a case-insensitive equality. */
export const likeExact = (value: string) => value.replace(/[\\%_]/g, (c) => `\\${c}`);

function must<T>(r: { data: T | null; error: { message?: string } | null }, what: string): T {
  if (r.error) throw Object.assign(new Error(`${what}: ${r.error.message ?? "failed"}`), r.error);
  return (r.data ?? ([] as unknown)) as T;
}

function chunks<T>(items: T[], size = IN_CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

type StageRel = { label: string; kind: StageKind } | { label: string; kind: StageKind }[] | null;
const oneStage = (s: StageRel): { label: string; kind: StageKind } | null => (Array.isArray(s) ? (s[0] ?? null) : s);

// --------------------------------------------------------------------------------------------------------------------
// Status of accounts: stage, owner, last activity
// --------------------------------------------------------------------------------------------------------------------

export async function statusesFor(
  db: Db,
  accounts: AccountRow[],
  siteUrl: string,
  matches: Map<string, { match: "exact" | "similar"; score?: number }>
): Promise<AtlasStatus[]> {
  if (accounts.length === 0) return [];
  const accountIds = accounts.map((a) => a.id);

  const oppRows: (Omit<OpportunityRow, "stage"> & { stage: StageRel })[] = [];
  for (const ids of chunks(accountIds)) {
    oppRows.push(
      ...(must(
        await db
          .from("crm_opportunities")
          .select("id, account_id, owner_id, updated_at, stage:crm_pipeline_stages(label, kind)")
          .in("account_id", ids)
          .is("deleted_at", null),
        "opportunities"
      ) as unknown as (Omit<OpportunityRow, "stage"> & { stage: StageRel })[])
    );
  }
  const oppsByAccount = new Map<string, OpportunityRow[]>();
  for (const o of oppRows) {
    const row: OpportunityRow = { ...o, stage: oneStage(o.stage) };
    oppsByAccount.set(o.account_id, [...(oppsByAccount.get(o.account_id) ?? []), row]);
  }

  const ownerIds = [...new Set([...accounts.map((a) => a.owner_id), ...oppRows.map((o) => o.owner_id)].filter((x): x is string => !!x))];
  const ownerNames = new Map<string, string>();
  for (const ids of chunks(ownerIds)) {
    const users = must(await db.from("crm_users").select("id, full_name").in("id", ids), "users") as { id: string; full_name: string }[];
    for (const u of users) ownerNames.set(u.id, u.full_name);
  }

  // last activity of the account or of any of its opportunities
  const whatIds = [...accountIds, ...oppRows.map((o) => o.id)];
  const acts: { what_id: string; created_at: string; completed_at: string | null }[] = [];
  for (const ids of chunks(whatIds)) {
    acts.push(
      ...(must(
        await db
          .from("crm_activities")
          .select("what_id, created_at, completed_at")
          .in("what_id", ids)
          .is("deleted_at", null)
          .order("created_at", { ascending: false })
          .limit(ACTIVITY_CAP),
        "activities"
      ) as { what_id: string; created_at: string; completed_at: string | null }[])
    );
  }
  const oppAccount = new Map(oppRows.map((o) => [o.id, o.account_id]));
  const lastByAccount = new Map<string, string | null>();
  for (const a of acts) {
    const acc = oppAccount.get(a.what_id) ?? a.what_id;
    lastByAccount.set(acc, latestTimestamp([lastByAccount.get(acc), a.completed_at, a.created_at]));
  }

  return accounts.map((a) => {
    const m = matches.get(a.id) ?? { match: "exact" as const };
    const opps = oppsByAccount.get(a.id) ?? [];
    return buildStatus({
      match: m.match,
      account: a,
      opportunities: opps,
      ownerNames,
      lastActivityAt: latestTimestamp([lastByAccount.get(a.id), ...opps.map((o) => o.updated_at)]),
      siteUrl,
      score: m.score,
    });
  });
}

// --------------------------------------------------------------------------------------------------------------------
// Matching
// --------------------------------------------------------------------------------------------------------------------

export type Found = { exact: AccountRow[]; similar: { account: AccountRow; score: number }[] };

/** Every query is bound to the country that signed: an Atlas of one country never sees an account of another. */
export async function findMatches(
  db: Db,
  country: string,
  atlasRef: string,
  company: { name: string; registration?: string; city?: string }
): Promise<Found> {
  const exact = new Map<string, AccountRow>();

  const byRef = must(
    await db.from("crm_accounts").select(ACCOUNT_COLS).eq("external_ref", atlasRef).eq("country_code", country).is("deleted_at", null),
    "accounts by ref"
  ) as AccountRow[];
  for (const a of byRef) exact.set(a.id, a);

  const reg = normalizeRegistration(company.registration);
  if (reg.length >= 5) {
    const byReg = must(
      await db.from("crm_accounts").select(ACCOUNT_COLS).eq("country_code", country).eq("tax_id_norm", reg).is("deleted_at", null),
      "accounts by registration"
    ) as AccountRow[];
    for (const a of byReg) exact.set(a.id, a);
  }

  const similar: Found["similar"] = [];
  // 0.3 is pg_trgm's own threshold: "Flores" and "Flores (Pty) Ltd" score 0.47 and must still reach the name rule below
  const near = must(await db.rpc("crm_atlas_similar_accounts", { p_country: country, p_name: company.name, p_min: 0.3 }), "similar accounts") as {
    id: string;
    score: number;
  }[];
  const candidateIds = near.map((n) => n.id).filter((id) => !exact.has(id));
  if (candidateIds.length > 0) {
    const rows = must(await db.from("crm_accounts").select(ACCOUNT_COLS).in("id", candidateIds).is("deleted_at", null), "similar accounts rows") as AccountRow[];
    const score = new Map(near.map((n) => [n.id, n.score]));
    const wanted = normalizeName(company.name);
    for (const a of rows) {
      const s = score.get(a.id) ?? 0;
      // a name that normalizes to nothing (all legal words, or no Latin letters) is never "the same name"
      const sameName = wanted !== "" && normalizeName(a.name) === wanted;
      if (!(sameName || s >= 0.8)) continue; // below 0.8 only counts when the names agree once legal suffixes are dropped
      if (sameCity(a.billing_city, company.city) === false) continue; // another city: another branch
      similar.push({ account: a, score: sameName ? Math.max(s, 0.9) : s });
    }
    similar.sort((x, y) => y.score - x.score);
  }
  return { exact: [...exact.values()], similar };
}

/** What `lookup` needs; the parsed payload fits it, and callers may leave the optional fields out. */
export type LookupInput = { atlasRef: string; company: { name: string; registration?: string; city?: string } };

export async function lookup(db: Db, country: string, payload: LookupInput, siteUrl: string): Promise<{ matches: AtlasStatus[] }> {
  // a reference of another country is not ours to look up (the route answers 400; this keeps the rule in the logic too)
  if (atlasRefCountry(payload.atlasRef) !== country) return { matches: [] };
  const found = await findMatches(db, country, payload.atlasRef, payload.company);
  const map = new Map<string, { match: "exact" | "similar"; score?: number }>();
  for (const a of found.exact) map.set(a.id, { match: "exact" });
  for (const s of found.similar) map.set(s.account.id, { match: "similar", score: s.score });
  const rows = [...found.exact, ...found.similar.map((s) => s.account)];
  return { matches: await statusesFor(db, rows, siteUrl, map) };
}

// --------------------------------------------------------------------------------------------------------------------
// Entities and the sync page
// --------------------------------------------------------------------------------------------------------------------

export async function listEntities(db: Db, country: string) {
  const rows = must(
    await db.from("crm_entities").select("id, name, country_code, default_currency").eq("active", true).eq("country_code", country).order("sort_order"),
    "entities"
  ) as { id: string; name: string; country_code: string | null; default_currency: string }[];
  // each country has its own companies: Atlas of a country offers only the ones registered in that country
  // (a company with no country belongs to nobody yet: an admin gives it a country in Setup -> Companies)
  return rows;
}

/** Creates a group company from Atlas (name unique, case-insensitive; a name that exists answers 409 with the existing one). */
export async function createEntity(
  db: Db,
  country: string,
  input: { name: string; legalName?: string; taxId?: string; defaultCurrency: string }
): Promise<{ status: 201; body: { entity: { id: string; name: string; country_code: string; default_currency: string } } } | { status: 409; body: { error: "exists"; entity: { id: string; name: string } } }> {
  input = { ...input, name: input.name.trim() };
  const same = must(await db.from("crm_entities").select("id, name").ilike("name", likeExact(input.name)).limit(5), "entity by name") as { id: string; name: string }[];
  const hit = same.find((e) => e.name.trim().toLowerCase() === input.name.trim().toLowerCase());
  if (hit) return { status: 409, body: { error: "exists", entity: hit } };
  const last = must(await db.from("crm_entities").select("sort_order").order("sort_order", { ascending: false }).limit(1), "entity order") as { sort_order: number }[];
  const ins = await db
    .from("crm_entities")
    .insert({
      name: input.name,
      legal_name: input.legalName ?? null,
      country_code: country,
      tax_id: input.taxId ?? null,
      default_currency: input.defaultCurrency,
      active: true,
      sort_order: (last[0]?.sort_order ?? 0) + 10,
    })
    .select("id")
    .single();
  if (ins.error) throw ins.error;
  return { status: 201, body: { entity: { id: ins.data.id, name: input.name, country_code: country, default_currency: input.defaultCurrency } } };
}

export type AccountItem = AtlasStatus & { taxId: string | null; externalRef: string | null; city: string | null; state: string | null };

/** One page of the accounts of a country (keyset on id), with the status Atlas shows. Accounts deleted in the CRM are not listed: Atlas replaces its whole copy at every refresh. */
export async function accountsPage(db: Db, country: string, cursor: string | undefined, limit: number, siteUrl: string) {
  let q = db.from("crm_accounts").select(ACCOUNT_COLS).eq("country_code", country).is("deleted_at", null).order("id").limit(limit + 1);
  if (cursor) q = q.gt("id", cursor);
  const rows = must(await q, "accounts") as AccountRow[];
  const page = rows.slice(0, limit);
  const next = rows.length > limit ? page[page.length - 1].id : null;
  const statuses = await statusesFor(db, page, siteUrl, new Map());
  const byId = new Map(page.map((a) => [a.id, a]));
  const accounts: AccountItem[] = statuses.map((s) => {
    const a = byId.get(s.accountId)!;
    return { ...s, taxId: a.tax_id ?? null, externalRef: a.external_ref ?? null, city: a.billing_city ?? null, state: a.billing_state ?? null };
  });
  return { accounts, nextCursor: next };
}

// --------------------------------------------------------------------------------------------------------------------
// Send
// --------------------------------------------------------------------------------------------------------------------

export type SendResult =
  | { status: 200 | 201; body: { accountId: string; opportunityId: string | null; url: string; ownerName: string | null; stage: AtlasStatus["stage"]; replayed?: true } }
  | { status: 409; body: { error: "exists" | "similar"; matches: AtlasStatus[] } }
  | { status: 400; body: { error: string } }
  | { status: 422; body: { error: "no_owner" } };

const isUnique = (e: { code?: string } | null) => e?.code === "23505";

async function worksIn(db: Db, userId: string, country: string): Promise<boolean> {
  const r = await db.rpc("crm_user_has_country", { p_user: userId, p_code: country });
  if (r.error) throw r.error;
  return r.data === true;
}

/** The owner: the CRM user with exactly this e-mail (active, role that can write), else the Setup assignment RULES; null when none gives one. */
async function resolveOwner(db: Db, email: string, country: string, entityId: string): Promise<string | null> {
  const wanted = email.trim().toLowerCase();
  const users = must(
    await db.from("crm_users").select("id, email, status, role:crm_roles(can_write)").ilike("email", likeExact(wanted)).limit(5),
    "user"
  ) as unknown as { id: string; email: string; status: string; role: { can_write: boolean } | { can_write: boolean }[] | null }[];
  // compare in code as well: no pattern a client could smuggle into the filter can pick someone else
  const u = users.find((x) => x.email?.trim().toLowerCase() === wanted);
  const role = Array.isArray(u?.role) ? u.role[0] : u?.role;
  // the owner must be someone who can open this country: a record owned by a person who does not work there would be invisible to them
  if (u && u.status === "active" && role?.can_write && (await worksIn(db, u.id, country))) return u.id;
  const picked = await db.rpc("crm_atlas_pick_owner", { p_country: country, p_entity: entityId });
  if (picked.error) throw picked.error;
  const owner = (picked.data as string | null) ?? null;
  return owner && (await worksIn(db, owner, country)) ? owner : null;
}

function describe(country: string, c: AtlasCompany): string {
  const parts = [`Sent from Oboya Atlas (${country})`];
  if (c.lens) parts.push(`Lens: ${c.lens}`);
  if (c.segment) parts.push(`Segment: ${c.segment}`);
  if (c.activityCode) parts.push(`Activity: ${c.activityCode}${c.activityName ? ` ${c.activityName}` : ""}`);
  if (c.fit !== undefined) parts.push(`Fit: ${c.fit}/100`);
  if (c.tradeName && c.tradeName !== c.name) parts.push(`Trade name: ${c.tradeName}`);
  if (c.atlasUrl) parts.push(c.atlasUrl);
  return parts.join(" · ").slice(0, 2000);
}

type Entity = { id: string; country_code: string | null; default_currency: string };

async function loadEntity(db: Db, entityId: string, country: string): Promise<{ entity: Entity } | { error: SendResult }> {
  const rows = must(
    await db.from("crm_entities").select("id, country_code, default_currency").eq("id", entityId).eq("active", true).limit(1),
    "entity"
  ) as Entity[];
  const entity = rows[0];
  if (!entity) return { error: { status: 400, body: { error: "unknown_entity" } } };
  // a company of another country is not one of this country's: the same answer as an unknown one (no hint of what the other country has)
  if (entity.country_code !== country) return { error: { status: 400, body: { error: "unknown_entity" } } };
  return { entity };
}

// --------------------------------------------------------------------------------------------------------------------
// Pipelines of a country
// --------------------------------------------------------------------------------------------------------------------

export type PipelineOption = { id: string; name: string; default: boolean; stages: { id: string; label: string; probability: number }[] };

/**
 * The open stages a company of this country can be sent to, by pipeline (default pipeline first). A country that has pipelines of its
 * own uses only those; one that has none uses the shared ones (no country), so a new country works before anyone sets it up.
 */
export async function listStages(db: Db, country: string): Promise<PipelineOption[]> {
  type P = { id: string; name: string; is_default: boolean; sort_order: number };
  const cols = "id, name, is_default, sort_order";
  const own = must(await db.from("crm_pipelines").select(cols).eq("active", true).eq("country_code", country), "pipelines") as P[];
  const shared = own.length > 0 ? [] : (must(await db.from("crm_pipelines").select(cols).eq("active", true).is("country_code", null), "shared pipelines") as P[]);
  const pipes = [...own, ...shared].sort((a, b) => Number(b.is_default) - Number(a.is_default) || a.sort_order - b.sort_order);
  if (pipes.length === 0) return [];
  const stages = must(
    await db.from("crm_pipeline_stages").select("id, pipeline_id, label, probability, sort_order").in("pipeline_id", pipes.map((p) => p.id)).eq("active", true).eq("kind", "open").order("sort_order"),
    "stages"
  ) as { id: string; pipeline_id: string; label: string; probability: number }[];
  return pipes
    .map((p) => ({
      id: p.id,
      name: p.name,
      default: p.is_default,
      stages: stages.filter((s) => s.pipeline_id === p.id).map((s) => ({ id: s.id, label: s.label, probability: s.probability })),
    }))
    .filter((p) => p.stages.length > 0);
}

/** The stage a send goes to: the one Atlas chose (it must be an open stage of a pipeline of this country), else the first of the default pipeline. */
async function chooseStage(db: Db, country: string, stageId?: string): Promise<{ pipelineId: string; stage: { id: string; label: string; kind: StageKind } } | { error: SendResult }> {
  const pipes = await listStages(db, country);
  if (pipes.length === 0) return { error: { status: 400, body: { error: "no_pipeline" } } };
  if (stageId) {
    for (const p of pipes) {
      const s = p.stages.find((x) => x.id === stageId);
      if (s) return { pipelineId: p.id, stage: { id: s.id, label: s.label, kind: "open" } };
    }
    return { error: { status: 400, body: { error: "invalid_stage" } } };
  }
  const first = pipes[0].stages[0];
  return { pipelineId: pipes[0].id, stage: { id: first.id, label: first.label, kind: "open" } };
}

async function insertOpportunity(
  db: Db,
  a: { atlasRef: string; name: string; accountId: string; ownerId: string; description: string; entity: Entity; pipelineId: string; stageId: string }
) {
  return db
    .from("crm_opportunities")
    .insert({
      name: `${a.name} — Atlas`.slice(0, 200),
      account_id: a.accountId,
      pipeline_id: a.pipelineId,
      stage_id: a.stageId,
      currency: a.entity.default_currency,
      entity_id: a.entity.id,
      lead_source: "atlas",
      description: a.description,
      external_ref: a.atlasRef,
      owner_id: a.ownerId,
      created_by: a.ownerId,
      updated_by: a.ownerId,
    })
    .select("id")
    .single();
}

export async function sendCompany(db: Db, country: string, payload: SendPayload, siteUrl: string, attempt = 0): Promise<SendResult> {
  // one Atlas installation, one country: the reference must be of the country that signed the request
  if (atlasRefCountry(payload.atlasRef) !== country) return { status: 400, body: { error: "country_mismatch" } };

  const c = payload.company;
  const description = describe(country, c);
  const found = await findMatches(db, country, payload.atlasRef, { name: c.name, registration: c.registration, city: c.city });

  // the same Atlas reference again: a replay (checked before the entity, so a replay still answers after an entity is switched off)
  const mine = found.exact.find((a) => a.external_ref === payload.atlasRef);
  if (mine) {
    const [status] = await statusesFor(db, [mine], siteUrl, new Map());
    let opportunityId = status.opportunityId;
    let stage = status.stage;
    if (!opportunityId) {
      // an account without its opportunity (a send that was cut short): finish it instead of replaying an empty answer
      const e = await loadEntity(db, payload.entityId, country);
      if ("error" in e) return e.error;
      const st = await chooseStage(db, country, payload.stageId);
      if ("error" in st) return st.error;
      if (!mine.owner_id) return { status: 422, body: { error: "no_owner" } };
      const opp = await insertOpportunity(db, { atlasRef: payload.atlasRef, name: mine.name, accountId: mine.id, ownerId: mine.owner_id, description, entity: e.entity, pipelineId: st.pipelineId, stageId: st.stage.id });
      if (opp.error) throw opp.error;
      opportunityId = opp.data.id;
      stage = { label: st.stage.label, kind: st.stage.kind };
    }
    return { status: 200, body: { accountId: mine.id, opportunityId, url: status.url, ownerName: status.ownerName, stage, replayed: true } };
  }

  const e = await loadEntity(db, payload.entityId, country);
  if ("error" in e) return e.error;
  const entity = e.entity;

  if (found.exact.length > 0) {
    const matches = await statusesFor(db, found.exact, siteUrl, new Map(found.exact.map((a) => [a.id, { match: "exact" as const }])));
    return { status: 409, body: { error: "exists", matches } };
  }
  if (found.similar.length > 0 && !payload.confirmSimilar) {
    const matches = await statusesFor(
      db,
      found.similar.map((s) => s.account),
      siteUrl,
      new Map(found.similar.map((s) => [s.account.id, { match: "similar" as const, score: s.score }]))
    );
    return { status: 409, body: { error: "similar", matches } };
  }

  const ownerId = await resolveOwner(db, payload.userEmail, country, entity.id);
  if (!ownerId) return { status: 422, body: { error: "no_owner" } };

  const st = await chooseStage(db, country, payload.stageId);
  if ("error" in st) return st.error;

  // an opportunity still holding this reference belongs to an account that was deleted in the CRM (deleting an account does not delete
  // its opportunities): let go of the reference, or the unique index on it would fail every new send of this company
  const stale = must(await db.from("crm_opportunities").select("id").eq("external_ref", payload.atlasRef).is("deleted_at", null), "stale opportunities") as { id: string }[];
  for (const s of stale) {
    const freed = await db.from("crm_opportunities").update({ deleted_at: new Date().toISOString(), external_ref: null }).eq("id", s.id);
    if (freed.error) throw freed.error;
  }

  const account = await db
    .from("crm_accounts")
    .insert({
      name: c.name,
      type: "prospect",
      country_code: country,
      website: c.website ?? null,
      phone: c.phone ?? null,
      email: c.email ?? null,
      tax_id: c.registration ?? null,
      billing_street: c.street ?? null,
      billing_city: c.city ?? null,
      billing_state: c.state ?? null,
      billing_postal_code: c.postalCode ?? null,
      billing_country_code: country,
      description,
      external_ref: payload.atlasRef,
      owner_id: ownerId,
      created_by: ownerId,
      updated_by: ownerId,
    })
    .select("id")
    .single();
  // lost a race (the same reference or, with another reference, the same registration number): resolves to the winner
  if (isUnique(account.error) && attempt === 0) return sendCompany(db, country, payload, siteUrl, attempt + 1);
  if (account.error) throw account.error;

  // take the account back when the rest fails: the rollback itself is checked, so a failed rollback is never silent
  const undo = async () => {
    const r = await db.from("crm_accounts").update({ deleted_at: new Date().toISOString(), external_ref: null }).eq("id", account.data.id);
    if (r.error) throw r.error;
  };

  // the entity is also the account's primary entity (as crm_create_account and the XBB import do)
  const link = await db.from("crm_account_entities").insert({ account_id: account.data.id, entity_id: entity.id, is_primary: true, created_by: ownerId });
  if (link.error) {
    await undo();
    throw link.error;
  }

  const opp = await insertOpportunity(db, { atlasRef: payload.atlasRef, name: c.name, accountId: account.data.id, ownerId, description, entity, pipelineId: st.pipelineId, stageId: st.stage.id });
  if (opp.error) {
    await undo();
    throw opp.error;
  }

  const [status] = await statusesFor(db, [{ id: account.data.id, name: c.name, owner_id: ownerId }], siteUrl, new Map());
  return {
    status: 201,
    body: { accountId: account.data.id, opportunityId: opp.data.id, url: status.url, ownerName: status.ownerName, stage: { label: st.stage.label, kind: st.stage.kind } },
  };
}
