# Countries: who sees what

The CRM serves several countries from one installation. Each country has its own accounts, leads, contacts, opportunities, activities, cases,
companies (entities) and, if wanted, its own pipeline. A person only sees the countries an admin gave them.

- **Migration:** `supabase/migrations/20261216000100_crm_country_access.sql` (apply it once; it is safe to read first).
- **Tests:** `src/lib/crm/server/__tests__/country-access-db.test.ts` (runs every migration in PGlite).

## The model

| Piece | What it is |
|---|---|
| `crm_countries` | The countries the CRM works in (code, name, active). Seeded: BR, US, ZA. A country is added in **Setup > Countries**. |
| `crm_user_countries` | Which person works in which country, and which one is their default. |
| `country_code` / `market` | On every record: `country_code` on leads, accounts, contacts, entities; `market` on opportunities, activities, cases. |
| `crm_pipelines.country_code` | `NULL` = shared by every country; a value = that country's own pipeline (copy of the shared one, made in **Setup > Pipeline stages**). |

`super_admin` sees every active country. Everybody else sees only the countries in `crm_user_countries`. Roles, scope (own / team / all) and the
module x action matrix still apply **inside** the country: country is an extra wall, not a replacement.

## How the wall is enforced

- **Database (the real lock):** a RESTRICTIVE row-level-security policy per object table. It is AND-ed with the existing policies, so it can only
  remove access. A record with no country is visible to `super_admin` only.
- `crm_fill_country` fills the country on insert: from the account (opportunities, cases, contacts), from what the activity is about, from what was sent,
  else from the author's default country. The market of an opportunity always equals its account's.
- `crm_owner_country_guard` refuses to make somebody the owner of a record in a country they cannot open (`owner_without_country`). The service role
  (Atlas, imports, inbound leads) is not blocked by it; Atlas checks its owners in its own code.
- **App:** the active country is the cookie `crm_country`, always validated against the countries the person really has. One country = chosen
  automatically; several and no cookie = `/select-country`; none = a "no access" page. The switcher is in the top bar. Every list, board, dashboard,
  counter and export is narrowed to the active country.

## Day-to-day

1. **New country:** Setup > Countries > add it (code + name).
2. **Give people access:** Setup > Countries > tick the countries of each person and choose the default one. A person created from Setup > Users gets the
   creating admin's active country.
3. **Companies:** Setup > Companies: each company belongs to one country. Atlas only offers the companies of its own country.
4. **Pipeline:** by default every country uses the shared pipeline. Setup > Pipeline stages, with the country on screen, offers "Create the pipeline of XX",
   a copy the country can then edit alone. Opportunities already in the shared pipeline stay there.
5. **Atlas:** each Atlas installation signs as one country (`ATLAS_INTEGRATION_SECRET_<CC>`), so a lead from the US lands only in the US CRM.

## What the backfill assumed (corrected on 2026-12-17, see COUNTRY-INCIDENT-2026-12-17.md)

The first version assumed a Brazil-only CRM with three countries. That hid the records of every other country. The repair migration
`20261217000000_crm_country_repair.sql` adds the 47 countries of the Atlas menu (open, even without data), every other code found in the data,
and gives back to the people who only had the automatic Brazil access the countries of the records they could already open (own, team, or all, as their role allowed).
Whoever registers a person (Setup > Users, or approving a Casdoor request) chooses the countries they work in; that decides which accounts they can open. "All my countries" (switcher) shows them together.
The text below is the original assumption, kept for the record.

- Every existing record without a country became **BR**; every existing non-admin user got **BR** as their default country.
- The seeded company "Oboya Horticulture" became **US**.
- Anything else must be corrected in Setup. New users created by Casdoor on first login get **no** country until an admin assigns one (they see the "no access" page).

## Known limits

- The newer modules (account pool, campaigns, events/capture) were written before the country wall: records they create without a signed-in user
  (service role, cron) have no country and are visible to `super_admin` only until a country is set. Narrowing their screens by country is a next step.
- The audit log, global search, reports and e-mail are not narrowed by the active country (the database wall still hides countries a person lacks).
- Inbound lead auto-assignment (`crm_assign_lead_owner`) can pick an owner without the country; the guard blocks it for signed-in users only.
- Opportunity and pipeline forms still list every pipeline.