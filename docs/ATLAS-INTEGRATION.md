# Oboya Atlas integration

Oboya Atlas (the prospecting map, one installation per country) sends companies to the CRM pipeline and shows the CRM status of
each company, so two sellers never approach the same one. Atlas is the caller; the CRM never calls Atlas.

- **Code:** `src/app/api/inbound/atlas/{entities,accounts,lookup,send}/route.ts` (+ `_shared.ts`), `src/lib/crm/atlas/*` (pure logic in
  `normalize.ts`, `status.ts`, `schema.ts`, `signature.ts`; database logic in `service.ts`, tests in `__tests__`).
- **Migration:** `supabase/migrations/20261207000000_crm_atlas_integration.sql` (the `atlas` lead source, `crm_accounts.tax_id_norm`,
  one live opportunity per Atlas reference, `crm_atlas_similar_accounts()`, `crm_atlas_pick_owner()`). Apply it before using the endpoints.
- **What is created:** an account (`type = prospect`, `external_ref = atlas:<CC>:<key>`) and one opportunity in the stage chosen in Atlas (else the first open stage) of the
  country's pipeline (its own if it has one, else the shared one) (`lead_source = atlas`, currency of the chosen entity), both owned by the seller who clicked in Atlas.

## Authentication

Same HMAC scheme as `docs/INBOUND-LEADS.md`, with the country in it:

| Header | Value |
|---|---|
| `X-Atlas-Country` | ISO alpha-2 of the country whose Atlas database signs: `BR`, `ZA` or `US` (one Atlas site serves all of them, one database each; every country signs for itself) |
| `X-Oboya-Signature` | `t=<unix seconds>,v1=<hex HMAC-SHA256(secret, t + "." + METHOD + "\n" + path?query + "\n" + CC + "\n" + rawBody)>` |

The secret is `ATLAS_INTEGRATION_SECRET` (one shared by every Atlas installation) unless a country has its own `ATLAS_INTEGRATION_SECRET_<CC>`, which then wins for that country (server-only on both sides). The country is still signed and every query stays inside it, but with a shared secret the separation between countries rests on each installation's own `country` setting. A signature is valid for one method, one path with its
query and one country; `|now - t| <= 300 s`. A country without a secret or a bad signature answers `401` (no detail, so the answer does not reveal which countries are configured); `503` only when the service role is missing; a bad country header `400`.
Every endpoint works only on the accounts of the country that signed, so a country's Atlas can neither read nor create another country's data.

## Endpoints

| Route | Purpose |
|---|---|
| `GET /api/inbound/atlas/entities` | Active group entities **of this country only** (a company belongs to one country; set it in Setup > Companies). A company with no country is offered to nobody until an admin sets one. Atlas lets the seller pick one. |
| `GET /api/inbound/atlas/stages` | `{ pipelines: [{ id, name, default, stages: [{ id, label, kind, probability }] }] }`: the open stages the country can send a lead to (its own pipeline(s) if any, else the shared one). Atlas shows them in a selector. |
| `GET /api/inbound/atlas/accounts?cursor=<id>&limit=<1-100, default 100>` | One page (keyset on id) of the country's accounts with `taxId`, `externalRef`, `city`, `state`, `ownerName`, `stage {label, kind}`, `opportunityId`, `lastActivityAt`, `url`. Atlas reads every page to refresh its copy. Response: `{ accounts, nextCursor, serverTime }`. |
| `POST /api/inbound/atlas/lookup` | `{ atlasRef, company: { name, registration?, city? } }` -> `{ matches: [{ match: "exact" \| "similar", ...status }] }`. |
| `POST /api/inbound/atlas/send` | `{ atlasRef, entityId, userEmail, stageId?, confirmSimilar?, company: {...} }` creates the account and the opportunity. `stageId` (optional) must be an open stage of a pipeline of the country (`400 invalid_stage` otherwise); without it the first open stage of the default pipeline is used. |

`atlasRef` is `atlas:<CC>:<key>` (`<key>` is the establishment id in Atlas for `BR` and `ZA`, and the company uuid for `US`) and `<CC>` must be the signing country (`400 country_mismatch` otherwise). `company` fields: `name`, `tradeName`,
`registration`, `website`, `phone` (international form), `email`, `street`, `city`, `state`, `postalCode`, `activityCode`, `activityName`, `lens`,
`segment`, `fit`, `atlasUrl`. Unknown keys are dropped.

### Same company

- **exact** (blocks): the same Atlas reference, or the same registration number in the same country, ignoring punctuation and case
  (`2015/123456/07` = `201512345607`; `11.222.333/0001-81` = `11222333000181`).
- **similar** (warns): a name close enough (trigram similarity >= 0.8, or equal once legal suffixes such as Pty/Ltd/Ltda/S.A. are dropped) and the
  same city when both sides have one. `send` answers `409 similar` until `confirmSimilar: true`.

### `send` answers

| Status | Body | When |
|---|---|---|
| `201` | `{ accountId, opportunityId, url, ownerName, stage }` | created |
| `200` | same + `replayed: true` | the same `atlasRef` was already sent; nothing written |
| `409` | `{ error: "exists" \| "similar", matches: [status] }` | already in the CRM (`status` = stage, owner, last activity, link) |
| `422` | `{ error: "no_owner" }` | the user is not an active CRM user who can write and no assignment rule gives an owner |
| `400` | `{ error }` | `country_mismatch`, `unknown_entity` (also a company of another country), `entity_country_mismatch`, `no_pipeline`, `no_stage`, `invalid_stage`, or `Invalid payload` with paths and codes only |
| `401` `413` `503` `500` | | as in INBOUND-LEADS.md |

### Owner

`userEmail` is matched (case-insensitive) with an active CRM user whose role can write; both systems sign in through the same Casdoor. When there
is no such user, the Setup assignment rules decide (country, entity, source `atlas`); with no rule the answer is `422 no_owner`.
The owner must also **work in the country** (Setup > Countries): a seller who exists in the CRM but has no access to that country is treated as not found, and so is a rule-picked owner without it. The database refuses to hand a record to somebody without the country as well (`owner_without_country`).

### Links

The `url` of an account is built from the host Atlas called (`x-forwarded-host`/`x-forwarded-proto`, else the request origin), so it always opens where Atlas reached the CRM.
`NEXT_PUBLIC_SITE_URL` is only a fallback. Atlas also rewrites the host of every link to its own `CRM_BASE_URL`, keeping the path.
(A wrong `NEXT_PUBLIC_SITE_URL` such as `crm.horticulture.com` used to produce dead links: the real address is `https://crm.oboya-horticulture.com`.)

An account sitting in the account pool has no owner: an Atlas replay (same `atlasRef`) on a pooled account answers `422 no_owner` until someone claims it in the CRM.

## Privacy

`accounts` and `lookup` return the owner's name, the stage and the last activity of accounts the Atlas user may not be allowed to open in the CRM
(RLS does not apply to the service role). This is the purpose (to avoid a second approach); nothing else of the account is returned, no e-mail of the
owner, no contacts, no amounts.

## Not covered

- Atlas does not write to the CRM except through `send`; stage changes and activities happen in the CRM and reach Atlas on its next refresh.
- The SQL of the two migrations (`20261207000000_crm_atlas_integration.sql`, `20261207000100_crm_atlas_hardening.sql`) was written without a local Postgres: apply both to the test project and run `send` and `accounts` once before production.
- The prefix `atlas:` of `external_ref` is reserved (trigger): only the service role writes it. One live Atlas account per registration number and country (unique index).
- Concurrency: two Atlas sends race safely (unique indexes). A company created in the CRM by hand at the same instant is not covered; the next lookup will show it.
- Deleting an account in the CRM does not delete its opportunities; a new send of that company releases the stale reference.
## CRM to Atlas (contact capture)

The CRM also calls Atlas, server-side only (`src/lib/crm/atlas/client.server.ts`), for the contact capture flow (`docs/CONTACT-CAPTURE.md`).

- Endpoints on Atlas: `GET /api/v1/integrations/crm/companies/search`, `GET /api/v1/integrations/crm/options`, `POST /api/v1/integrations/crm/companies`. They are on only with `[crm] enabled = true` and `[crm] inbound = true`.
- Same signature as above (`X-Atlas-Country`, `X-Oboya-Signature`), same per-country secret. The exact path and query string is signed and fetched. `country` is never sent as a query parameter.
- Env: `ATLAS_API_URL_<CC>` (BR, ZA, US), an origin only (https; `http://localhost` outside production). A country is enabled only when the URL and a secret both resolve.
- Hardening: `redirect: "error"`, no cache, 10 s timeout, 1 MB response cap, zod-validated responses, allowlisted error codes only.
- Atlas has no rate limit on these endpoints, so the CRM limits each user to 60 calls per 60 s (`capture.atlas`).
- The signature vector asserted on both sides: secret `"s"` x 32, `t=1800000000`, `GET`, `/api/v1/integrations/crm/companies/search?name=Flores+Ltd&limit=10`, `ZA`, empty body gives `v1=982b3e9a302578fa456ba98279a6f204556829271fa7234c797504a8c63b0c57`.
