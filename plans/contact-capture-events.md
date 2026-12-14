# Contact capture (card / logo / directory scanning) and Events

- status: done (code, 2026-12-14) — migrations to apply, RLS + e2e to run on test project
- requested: 2026-12-14 · by: Oboya sales users

## Goal
A seller scans name cards, logos or directory pages, one at a time or in a batch, from the phone camera or from uploaded images. Tesseract.js reads the text in the browser, and a heuristic parser fills an editable review form.

For each card:
1. The seller confirms the company against **Oboya Atlas** for its country. If Atlas does not have it, the seller can add it there.
2. The seller checks the CRM for the account and the contact:
   - a missing account or contact is created with all the data;
   - an existing one only gets an optional note.
3. For a new account, or an account without an active owner, the seller can nominate themselves as owner. They can also nominate another seller, which creates a lead owned by that person and sends them a notification.
4. An optional comment is saved as a note on the contact (or on the account or lead when there is no contact).
5. The capture is saved either stand-alone or inside an **Event** (exhibition, networking or other). The event can be followed up later from `/events`.

The CRM cannot query Atlas today. This plan adds signed CRM→Atlas endpoints on the Atlas side and a server-side client on the CRM side.

Out of scope:
- **ERP conversion tracking.** Roadmap note only.
- **A native app.** The camera works through `<input type="file" accept="image/*" capture="environment">`.
- **Logo recognition beyond OCR of the text in the logo.**
- **Storing the images.** They never leave the browser.

## Facts the plan relies on (verified in code)
- **Atlas signing (CRM→Atlas reuses it unchanged).** `X-Atlas-Country: CC` and `X-Oboya-Signature: t=<unix>,v1=<hex HMAC-SHA256(secret, t + "." + METHOD + "\n" + path?query + "\n" + CC + "\n" + body)>`.
  - Go side: `oboyaatlasrepo/backend/internal/crm/client.go:30-37` (`crm.Signature`).
  - TS side: `src/lib/crm/atlas/signature.ts:16-40` (`atlasSignatureHeader`, `signedBytes`), with tolerance 300 s and body cap 64 KiB (`src/lib/crm/inbound/signature.ts:5-6`).
  - Secret on the CRM: `secretForCountry` (`ATLAS_INTEGRATION_SECRET_<CC>`, else `ATLAS_INTEGRATION_SECRET`, `signature.ts:46-52`).
  - Secret on Atlas: `config.toml [crm] secret` (`backend/internal/config/config.go:96-101`).
- **Atlas multi-country routing.** One site serves several countries. Other countries run as loopback workers reached through `countryProxy` (`backend/internal/server/countries.go:299-366`), which **requires a session** (`a.authenticate`, `:333`) before forwarding any `/api/v1/*` request whose `X-Atlas-Country` header differs from the site's country.
  - The new session-less endpoints therefore need a bypass there.
  - US data can live in the site DB (`usElsewhere`, `:310-323`, `us_companies`, `server/us_api.go:570-590`).
  - Workers keep the `[crm]` config (`applyWorker`, `config.go:240-259`), so a worker has the secret.
- **Atlas manual create.**
  - `manualIn.clean` (`server/manual.go:49-99`) requires: a name; a valid identifier (CNPJ for BR, which is mandatory; CIPC for ZA, which is optional and generated when missing; see `identify`, `server/manual_country.go:28-57`); an activity code (`cleanActivity`, `:68-81`); and a municipality code.
  - `createManual` (`manual.go:254-289`) also requires a segment (`segments.bu_id`).
  - `insertManual` (`:202-252`) does the writes.
  - Name search uses `establishments_fts` (see `crm/sync.go:157-190`, `byName`), and registration lookup uses `cnpj` (`sync.go:144-154`).
  - The Atlas ref of a company is `atlas:<CC>:<rid>` (`crm/payload.go:20`).
- **CRM data model.**
  - `crm_accounts`: `owner_id` is not null; the table also has `country_code`, `tax_id`, generated `tax_id_norm`, `website` and `external_ref` (unique; Atlas companies use `atlas:CC:rid`).
  - `crm_contacts`: `last_name` is required and `full_name` is generated.
  - `crm_leads` has `source` and `raw_payload`.
  - Notes are `crm_activities.type='note'` with polymorphic `what_object` in `lead|account|contact|opportunity` and a `meta jsonb` column (`supabase/migrations/20261116000300_crm_objects.sql:177-431`).
  - Account RLS is owner-scoped (`crm_can_see(owner_id)`, `20261116000400_crm_rls.sql:80-94`), so **a seller cannot see duplicates owned outside their scope** with the user client.
- **Owner and notification primitives.**
  - `crm_user_can_own(uuid)` (`20261128000000_crm_automation.sql:787-799`).
  - `crm_notify(...)`, which is definer-only (`:835-858`).
  - The notification kinds check constraint is at `:219`, with the TS mirror in `src/lib/crm/notifications/kinds.ts`.
  - `crm_lead_assign_owner` shows the lead-notification pattern (`:1138-1172`).
- **Duplicate helpers.** `crm_atlas_similar_accounts` (pg_trgm, `20261207000000_crm_atlas_integration.sql:38-53`), `findMatches` (`src/lib/crm/atlas/service.ts:140-185`), and `normalizeName`/`normalizeRegistration`/`sameCity` (`src/lib/crm/atlas/normalize.ts`). `/duplicates` and `/campaigns` are planned placeholder pages only (`src/lib/crm/roadmap.ts:79-87,182-190`).
- **Lookups.** Users and entities are already loadable server-side (`src/lib/crm/repositories/lookups.ts:32-60`).
- **Security headers.** `Permissions-Policy: camera=()` is set (`next.config.ts:30-31`). It blocks `getUserMedia` but **not** the file input with `capture`, so the plan uses no `getUserMedia` and makes no header change. There is no `connect-src` CSP today.
- **Next.js.** The OCR library is loaded with a dynamic `import()` inside a client component (`node_modules/next/dist/docs/01-app/02-guides/lazy-loading.md`), so it never lands in the shared bundle.

## Design decisions
- **Events are a new object, not Campaigns.** Campaigns (planned) means marketing attribution, cost and ROI. An event here is a field-sales follow-up list, so it gets its own small module `events` and the `/campaigns` placeholder stays as it is.
  - Event visibility: every user with `events.view` sees all events, because colleagues attend the same fair.
  - Member visibility: an event's *members* (linked records) are visible only when the linked record is visible (`crm_can_see_record`).
- **Captures need definer RPCs.** The capture match and commit go through two `security definer` RPCs, called with the **user-scoped** client (rule 7, the same pattern as `crm_apply_assignment_rules`). They are needed because:
  - the duplicate check must see accounts and contacts outside the caller's scope (it returns only name, city and owner name for those, never the id or contact details);
  - nominating another user, or taking an ownerless account, writes rows that the caller's RLS would refuse.

  Each RPC re-checks the active user, the module permissions per object and the record visibility itself.
- **"Account without owner"** means the owner is not an active user who can write (`not crm_user_can_own(owner_id)`). Only those accounts, and new accounts, offer owner nomination.
- **Nominating another seller** never creates an account owned by them directly. It creates a **lead** owned by the nominee:
  - source `business_card` (or `event` when an event is chosen);
  - `raw_payload` holds `{captureKey, accountId?, atlasRef?, nominatedBy}`;
  - the event link is set when an event is chosen.

  The nominee gets a new notification kind `lead_nominated` and converts the lead with the existing convert flow. Nominating oneself on a new account means owner = caller. On an ownerless account it means `owner_id := caller`.
- **Atlas first, then CRM.**
  - When the selected country has Atlas configured, the review step searches Atlas. The seller picks a result, or "none of these" followed by "Add to Atlas", or "Skip". Skip is only allowed when Atlas is not configured or unavailable for that country, and it is recorded as no `atlasRef`.
  - The confirmed Atlas company (ref, registration, website) then feeds the CRM match.
  - A new account stores `external_ref = atlasRef` and `tax_id = registration`, so Atlas's periodic sync links it automatically.
- **Matching rules** (the same semantics as the Atlas integration):
  - **exact** = the same `atlas:` ref, or the same `tax_id_norm` in the same country, or the same website host (after stripping `www.`) in the same country. An exact match **blocks** creating a new account.
  - **similar** = a trigram name score of at least 0.3 plus `normalizeName` equality or a score of at least 0.8, and not a different city. A similar match needs a "this is a different company" confirmation.
  - **Contacts:** `lower(email)` exact, or phone/mobile digits (8 or more) equal, is exact. A full-name trigram match within the chosen account is similar.
- **Idempotency.** Every card gets a client-generated `captureKey` (uuid).
  - CRM: `crm_capture_commit` stores it in `crm_captures`, and a replay returns the first result.
  - Atlas: `POST companies` stores it in a new `crm_inbound_creates` table.
- **OCR** (decided by the user). It uses `tesseract.js`, lazy-loaded, with the language packs `eng+por+spa` by default; `chi_sim` is a toggle that is on by default when the UI locale is `zh-CN`, because it is the largest pack.
  - Images are downscaled in the browser to a long side of 2000 px or less, with EXIF orientation applied, before OCR.
  - A single shared worker processes the queue sequentially.
  - A "Prepare offline OCR" button pre-downloads the packs. tesseract.js caches them in IndexedDB, which matters for fairs with poor connectivity.
  - Worker, core and language data come from tesseract.js's default version-pinned CDN paths; only static model files are fetched, and no user data leaves the browser.
  - A "paste text" intake is the fallback, and e2e uses it.
- **Parsing (heuristic, pure TS, no new dependency).**
  - Email, URL and phone are found by regexes. A phone can carry a multilingual label (Tel/Fone/Cel/Mob/电话/手机), and its country comes from the prefix (+55, +27, +1, +86…).
  - Title comes from a multilingual keyword list.
  - Company comes from legal suffixes (Ltda, S.A., Pty, Ltd, Inc, GmbH, 有限公司…), falling back to the email domain.
  - Person name is a 2–4 word non-company line next to the title.
  - Address lines are found by street words, postal patterns (CEP, ZIP, 4-digit ZA) and the city line.
  - Country comes from the phone prefix, else a country-name dictionary in 4 languages, else the user's default.
  - Every field carries a confidence (`high|low`), and low-confidence fields are highlighted.
  - **Directory mode** splits the text into entries (blank-line or repeated email/phone boundaries) and makes one draft per entry.
  - **Logo mode** is the same parser, and usually yields only a company or website.
- **Mass mode.** Several files feed a queue with a per-item status (`pending, reading, review, ready, saving, saved, error`). A default event applies to the whole batch. Each item is reviewed in the same form. "Save all ready" commits the items sequentially, each with its own `captureKey`.
- **The CRM→Atlas client** is server-only and needs no service role. It is wired as follows:
  - **Env:** `ATLAS_API_URL_<CC>` (BR, ZA, US). The value is an origin: `https:`, or `http://localhost`/`127.0.0.1` outside production, with no path, query or credentials.
  - **Secret:** the existing `secretForCountry`. A country is "Atlas-enabled" only when both resolve.
  - **Fetch hardening (as in the products sync):**
    - `redirect:"error"`;
    - `cache:"no-store"`;
    - `AbortSignal.timeout(10_000)`;
    - a 1 MB response cap;
    - zod-validated responses;
    - an allowlisted error code, never echoing bodies, URLs or secrets.
  - The query string is built once, and the exact string is both signed and fetched.

## Atlas contract (new; implemented in task 1)
- **Common to all endpoints:**
  - base path `/api/v1/integrations/crm`; there is no session, and the signature above is verified with `cfg.CRM.Secret`;
  - the endpoints are on only when `[crm] enabled = true` **and** the new `[crm] inbound = true` (default `false`), otherwise 404 `crm_off`;
  - the country header must be the country this process serves (or `US` when this process holds `us_companies`), otherwise 403 `wrong_country`;
  - responses: 401 `unauthorized` for a bad or old signature (±300 s, `hmac.Equal`); 413 above 64 KiB; `Cache-Control: no-store`;
  - verification uses the **raw** `c.Request.URL.RequestURI()` (never a re-encoded query).
- **`GET /companies/search?name=&registration=&domain=&city=&limit=`**
  - Input: at least one of name (2 or more characters), registration or domain; `limit` is 10 by default, 25 at most.
  - Response 200: `{companies:[{atlasRef, id, name, tradeName, registration, website, phone, email, street, city, state, postalCode, activityCode, activityName, match:"exact"|"similar", reason:"registration"|"domain"|"name", score, atlasUrl}]}`.
  - Exact match: the registration variants as in `matcher.byReg`, or the website host from `establishments.website` / `company_extras.website`.
  - Similar match: FTS top 40, then `crm.NormalizeName` equality or prefix, plus `crm.SameCity`.
  - For US: the same shape from `us_companies` (name LIKE, website host).
  - Only active rows are returned.
- **`GET /options?city=&state=`**
  - Response 200: `{segments:[{id,name,bu}], activities:[{code,label}] (cnae_catalog, at most 500), places:[{code,name,state}] (at most 20 municipalities matching city/state)}`.
  - For US: `places:[]`, plus US segments.
- **`POST /companies`**
  - Body: `{captureKey:uuid, userEmail, company:{name, tradeName?, registration?, website?, phone?, email?, street?, district?, postalCode?, placeCode? (BR/ZA), city?/state? (US), segmentId, activityCode}}`.
  - Validation goes through `manualIn.clean` and the writes through `insertManual` in `a.db.Tx` (US: `usIn.clean` and `usWrite`).
  - Response 201: `{atlasRef, id, atlasUrl}`. A repeated `captureKey` returns 200 with the same body plus `replayed:true`.
  - Response 409: `{error:"exists", companies:[…search shape…]}` when the rid or registration already exists.
  - Response 400/422 with the existing codes: `name_required|bad_cnpj|bad_cnae|bad_municipality|bad_phone|bad_segment`.
  - Audit: `a.audit("crm:"+email, "crm_capture_create", …)`.
- **Proxy:** `countryProxy` forwards `/api/v1/integrations/crm/*` to the right worker **without** `a.authenticate` and without the user statement headers, while still deleting `Cookie`. The worker verifies the HMAC itself.

## Tasks
| # | Task | Agent | Files | parallel |
|---|------|-------|-------|----------|
| 0 | **Contracts and registration.**<br>• Add `CRM_MODULES += "events"` and the `BUILTIN_MATRIX` defaults.<br>• Write the zod schemas and types for match, commit and the Atlas proxy routes (`CaptureMatchRequest/Response`, `CaptureCommitRequest/Response`, `AtlasSearchResult`, `AtlasOptions`, `AtlasCreateRequest/Response`, error codes) and the events API contract.<br>• Create the skeletons of `messages/en/{capture,events}.json` and register them.<br>• Add an AGENTS.md Project-map row "Contact capture & events" (paths and owners as in this table). | builder-crm-data | `src/lib/crm/types.ts`, `src/lib/crm/permissions/defaults.ts`, `src/lib/crm/capture/contract.ts`, `src/lib/crm/events/api-contract.ts`, `messages/en/index.ts`, `messages/en/capture.json`, `messages/en/events.json`, `AGENTS.md` | no (first) |
| 1 | **Atlas side.**<br>• `crm.Verify(secret, header, method, rawURI, country, body, now)` with a ±300 s window and constant-time compare, plus tests that include a shared vector (see AC).<br>• `crm_inbound_creates` added to `EnsureSchema`.<br>• Search, options and create handlers (BR/ZA establishments and US `us_companies`).<br>• A route group without session auth.<br>• The `countryProxy` bypass and the US branch.<br>• The `[crm] inbound` config key with default false, in `DefaultTOML` too (`FillMissing` adds it to old files).<br>• Handler tests.<br>• README `[crm]` docs.<br>No Vue change is needed: created companies are ordinary `source='manual'` rows. | general-purpose | Atlas repo: `backend/internal/crm/verify.go`, `backend/internal/crm/verify_test.go`, `backend/internal/crm/store.go`, `backend/internal/crm/search.go` (new), `backend/internal/server/crm_inbound.go` (new), `backend/internal/server/crm_inbound_test.go` (new), `backend/internal/server/routes.go`, `backend/internal/server/countries.go`, `backend/internal/config/config.go`, `README.md`, `deploy/za/README.md` | yes (separate repo; only the contract above is shared) |
| 2 | **Migration `supabase/migrations/20261214000500_crm_events_capture.sql`** (idempotent, no begin/commit, `set local lock_timeout='5s'`):<br>1. **Permission `events`.** This is the **first** `$json$` in the file: super_admin full, sales_manager full, sales_rep `[view,create,edit]`, read_only `[view]`. It is followed by the assertion block copied from `20261128000000_crm_automation.sql:32-52`.<br>2. **`crm_events`.** Columns: name 1..200; `type` in `exhibition,networking,other`; `starts_on`, `ends_on` (ends ≥ starts); location ≤200; `country_code`; `entity_id` (fk, nullable); description ≤5000; the standard columns plus `updated_by`/`deleted_by`. RLS:<br>&nbsp;&nbsp;• select needs `events.view` and not deleted (or admin);<br>&nbsp;&nbsp;• insert needs `crm_can_write`, `events.create` and `owner_id = auth.uid()`;<br>&nbsp;&nbsp;• update needs `events.edit` and `crm_can_see(owner_id)`;<br>&nbsp;&nbsp;• soft delete needs `events.delete`;<br>&nbsp;&nbsp;• triggers: meta and audit.<br>3. **`crm_event_members`.** Columns: `event_id` fk; `object` in `lead,account,contact`; `record_id`; `capture_id` (nullable); the standard columns. A unique index on `(event_id, object, record_id) where deleted_at is null`, and an index on `(object, record_id)`. A parent-exists trigger like `crm_activity_rules`. RLS:<br>&nbsp;&nbsp;• select needs `events.view` and `crm_can_see_record(object, record_id)`;<br>&nbsp;&nbsp;• insert needs `events.create` and record visibility;<br>&nbsp;&nbsp;• update and soft unlink need `events.edit` and (owner or admin);<br>&nbsp;&nbsp;• triggers: audit.<br>4. **`crm_captures`** (a private log table: `capture_key uuid pk, user_id, event_id, account_id, contact_id, lead_id, note_id, atlas_ref, result jsonb, created_at`). RLS on; select own rows or admin; no client writes.<br>5. **`crm_notifications.kind`** check: add `lead_nominated`.<br>6. **Picklist `lead_source`:** `business_card`, `event`.<br>7. **`crm_capture_match(p_country text, p_company jsonb, p_contact jsonb) returns jsonb`** (definer; requires an active user and `events.create`; rate limit `crm_rate_limit_hit('capture.match', 120, 60)`; returns at most 10 accounts and 10 contacts, each with `visible`, `id` only when visible, `name`, `city`, `country`, `ownerName`, `unowned`, `match`, `reason`, `score`).<br>8. **`crm_capture_commit(p_payload jsonb) returns jsonb`** (definer, one transaction). It covers:<br>&nbsp;&nbsp;• `captureKey` replay;<br>&nbsp;&nbsp;• account `existing\|new\|none`, contact `existing\|new\|none`, `nominate none\|self\|user`;<br>&nbsp;&nbsp;• the per-object `crm_has_permission(...,'create')` and `crm_can_see_record` checks;<br>&nbsp;&nbsp;• an exact duplicate raises `exists` (re-checked inside, not trusted from the client);<br>&nbsp;&nbsp;• a nominee must pass `crm_user_can_own` and not be the caller (else `bad_nominee`);<br>&nbsp;&nbsp;• self-take of an account that has an owner who can own raises `owner_taken`;<br>&nbsp;&nbsp;• the note activity (`meta:{source:'capture', eventId}`) on contact, then account, then lead;<br>&nbsp;&nbsp;• event member rows;<br>&nbsp;&nbsp;• a `crm_notify(nominee,'lead_nominated',{name,by,event?},'lead',id, 'capture:'\|\|key)` call;<br>&nbsp;&nbsp;• result `{accountId?,contactId?,leadId?,noteId?,memberIds[],replayed}`.<br>9. **Grants** to authenticated only; revoke from public and anon.<br><br>**Tests:** a PGlite test (it applies twice, which the harness covers by re-running files `>= 20261128`); RLS tests; the permissions test; `setup.modules.events`. | builder-crm-data | `supabase/migrations/20261214000500_crm_events_capture.sql`, `src/lib/crm/server/__tests__/capture-events-db.test.ts`, `tests/rls/events-capture.test.ts`, `src/lib/crm/permissions/__tests__/permissions.test.ts`, `messages/en/setup.json` | no (after 0; same agent as 3, run 2 then 3) |
| 3 | **CRM→Atlas client and capture routes.**<br>• `env.server.ts`: `atlasTargets(env)` and `atlasTarget(env, cc)`, returning `{ok,baseUrl,secret}` or a reason (`missing_url\|invalid_url\|missing_secret`).<br>• `outbound-schema.ts`: the zod response schemas.<br>• `client.server.ts`: `searchAtlas`, `atlasOptions`, `createAtlasCompany`, signing with `atlasSignatureHeader`, with the hardening above.<br>• `POST /api/crm/capture/match`: `crmGuard('events','create')`, then zod, then the RPC, then a TS post-filter with `normalizeName`/`sameCity`.<br>• `POST /api/crm/capture/commit`: `crmGuard('events','create')`, then zod, then the RPC. Error map: 403 `forbidden`, 409 `exists`, 422 `bad_nominee\|owner_taken`, 429.<br>• `GET /api/crm/capture/atlas/{search,options}`: `crmGuard('events','create')`.<br>• `POST /api/crm/capture/atlas/companies`: `crmGuard('accounts','create')`. It passes the caller's email as `userEmail`.<br>• Atlas proxy routes use the rate limit `capture.atlas` 60/60 s and return 503 `not_configured` when the country has no target.<br>• `.env.example`: `ATLAS_API_URL_BR/_ZA/_US` (commented, no `NEXT_PUBLIC_`). **Append only**: the file has uncommitted Casdoor edits.<br>• Docs: a "CRM → Atlas" section in `docs/ATLAS-INTEGRATION.md`, and a new `docs/CONTACT-CAPTURE.md` (flow, env, privacy, error codes, runbook).<br>• vitest for the client, env and routes. | builder-crm-data | `src/lib/crm/atlas/{env.server,client.server,outbound-schema}.ts`, `src/lib/crm/atlas/__tests__/client.test.ts`, `src/app/api/crm/capture/match/route.ts`, `src/app/api/crm/capture/commit/route.ts`, `src/app/api/crm/capture/atlas/search/route.ts`, `src/app/api/crm/capture/atlas/options/route.ts`, `src/app/api/crm/capture/atlas/companies/route.ts`, `src/app/api/crm/capture/__tests__/routes.test.ts`, `.env.example`, `docs/ATLAS-INTEGRATION.md`, `docs/CONTACT-CAPTURE.md`, `docs/SUPABASE.md` (env table; append only, the file has uncommitted edits) | no (after 2, same agent) |
| 4 | **OCR and parsing (pure and client libs).**<br>• `ocr.client.ts`: lazy `import("tesseract.js")`, one shared worker, the language set, progress callback, `prepareOffline()` and `terminate()`.<br>• `image.client.ts`: `createImageBitmap(file,{imageOrientation:"from-image"})`, then a canvas downscale to 2000 px or less; it rejects non-images and files over 15 MB.<br>• `parse.ts`: `parseCard(text, {defaultCountry}) → CaptureDraft` with per-field confidence.<br>• `directory.ts`: `splitDirectoryEntries(text)`.<br>• `dictionaries.ts`: titles, legal suffixes, street words and country names in 4 languages, plus phone prefixes.<br>• vitest with OCR-text fixtures (BR, ZA, US, CN cards; a logo-only text; a 3-entry directory page).<br>• Add the dependency `tesseract.js` (reason: in-browser OCR so images never leave the device; supports eng/por/spa/chi_sim; Apache-2.0; lazy-loaded so it is not in the shared bundle). | builder-crm-objects | `src/lib/crm/capture/{ocr.client,image.client,parse,directory,dictionaries}.ts`, `src/lib/crm/capture/__tests__/{parse,directory}.test.ts`, `src/lib/crm/capture/__tests__/fixtures/*.txt`, `package.json`, `package-lock.json` | yes (after 0; no files shared with 2, 3, 5 or 7) |
| 5 | **Events module.**<br>• Query, repository and schema use the user client.<br>• `GET/POST /api/crm/events`, `GET/PATCH/DELETE /api/crm/events/[id]` (soft delete), `DELETE /api/crm/events/[id]/members/[memberId]` (soft unlink). Each calls `crmGuard('events', action)` and then zod.<br>• `/events`: list with search, type filter and period filter (upcoming, past, all); a card list below `md`.<br>• `/events/[id]`: overview; a members table with object, name, captured by, captured at and last activity (`crm_leads.last_activity_at` or the newest activity); a "no activity since the event" filter; a "Capture contacts for this event" button linking to `/capture?event=<id>`; unlink.<br>• Event form drawer.<br>• `RecordEventsCard` on the account, contact and lead detail pages (the events this record was captured at).<br>• vitest for query and schema. | builder-crm-objects | `src/lib/crm/events/{query,repository,schema}.ts`, `src/lib/crm/events/__tests__/query.test.ts`, `src/app/api/crm/events/route.ts`, `src/app/api/crm/events/[id]/route.ts`, `src/app/api/crm/events/[id]/members/[memberId]/route.ts`, `src/app/(crm)/events/page.tsx`, `src/app/(crm)/events/[id]/page.tsx`, `src/components/crm/events/{EventsListView,EventDetail,EventFormDrawer,EventMembersTable,RecordEventsCard}.tsx`, `src/app/(crm)/accounts/[id]/page.tsx`, `src/app/(crm)/contacts/[id]/page.tsx`, `src/app/(crm)/leads/[id]/page.tsx`, `messages/en/events.json` | yes (after 0; after 4 for `package.json` only if both touch it, which they do not) |
| 6 | **Capture page and wizard.**<br>• `/capture` calls `requireCrmAuth()` and requires `can('events','create')`, otherwise `<AccessDenied/>`. It loads server-side the active writer users, entities, the open and upcoming events, the Atlas-enabled country codes (codes only, from `atlasTargets`) and the user's default country, and reads `?event=` for preselection.<br>• Components:<br>&nbsp;&nbsp;• intake: camera input with `capture="environment"`, multi-file upload, paste text, modes single/batch/directory, a language toggle and "Prepare offline OCR";<br>&nbsp;&nbsp;• the queue;<br>&nbsp;&nbsp;• the review form, always editable;<br>&nbsp;&nbsp;• the Atlas panel: search results, select, "none of these", "Add to Atlas" sub-form (segment, activity and place selects from `/options`), skip only when not configured or unavailable;<br>&nbsp;&nbsp;• the CRM match panel: an exact match blocks "create", a similar match needs confirmation, a hidden record shows "exists, owned by X";<br>&nbsp;&nbsp;• owner nomination, shown only for a new or ownerless account;<br>&nbsp;&nbsp;• comment;<br>&nbsp;&nbsp;• event picker (stand-alone or event, with an inline quick-create through `POST /api/crm/events`);<br>&nbsp;&nbsp;• result links;<br>&nbsp;&nbsp;• "Save all ready".<br>• Responsive from 375 px, with brand tokens only. | builder-crm-objects | `src/app/(crm)/capture/page.tsx`, `src/components/crm/capture/{CaptureWorkspace,ImageIntake,CaptureQueue,CaptureReviewForm,AtlasMatchPanel,AtlasCreateForm,CrmMatchPanel,OwnerNomination,EventPicker,CaptureResult}.tsx`, `messages/en/capture.json` | no (after 3, 4 and 5; same agent) |
| 7 | **Shell, roadmap and notifications.**<br>• Sales nav: `capture` (`/capture`, icon `ScanLine`, module `events`) and `events` (`/events`, icon `CalendarDays`, module `events`).<br>• Roadmap: add the capability `erpConversion` to the `integrations` entry. This is the ERP note: "see which captured accounts and contacts became business, once the ERP link exists".<br>• Notification kind `lead_nominated` (icon `UserPlus`, href to the lead).<br>• Tests. | builder-crm-ui | `src/lib/crm/navigation.ts`, `src/lib/crm/roadmap.ts`, `src/lib/crm/notifications/kinds.ts`, `src/lib/crm/__tests__/navigation.test.ts`, `src/lib/crm/notifications/__tests__/notifications.test.ts`, `messages/en/{nav,roadmap,notifications}.json` | yes (after 0; no files shared with 1–6) |
| 8 | **e2e `e2e/capture-events.spec.ts`.**<br>• Lucas creates an event, then opens `/capture?event=<id>` and uses the paste-text intake with a fixture card (no Tesseract in CI). He sees "Atlas not configured" for the country and continues. The CRM match shows no duplicates. He creates the account and contact with self as owner and a comment, then sees the member on the event detail and the note on the contact.<br>• He repeats the paste and now sees the exact contact match (email), which offers "add note only".<br>• The same flow runs at 375 px with `expectNoHorizontalScroll`.<br>• Fixtures are upserted with fixed ids or names and never hard-deleted. | builder-crm-objects | `e2e/capture-events.spec.ts` | no (after 2–7) |
| 9 | **Apply and check.**<br>• Apply the migration to the test project (dry run first). Run `npm run test:rls`.<br>• Check against a staging Atlas with `[crm] inbound=true`: search, options and create for BR and ZA through the site proxy (the worker country), plus one replayed `captureKey`. | orchestrator | — | after 1–3 and security review |
| 10 | **Translations.** Mirror the `capture`, `events`, `nav`, `roadmap`, `notifications` and `setup` keys to pt-BR, es and zh-CN, and register `capture` and `events` in `messages/{pt-BR,es,zh-CN}/index.ts`. | i18n | `messages/{pt-BR,es,zh-CN}/*` | after 2–8 |
| 11 | **Review.** reviewer (CRM and Atlas diffs) plus security-reviewer (`supabase/`, `src/app/api/**`, `.env.example`, `src/lib/crm/atlas` client, Atlas session-less routes and the proxy bypass). At most 2 fix loops. | reviewer, security-reviewer | — | last |

Contract coordination: task 6 depends only on the contract types from task 0 (`src/lib/crm/capture/contract.ts`, `src/lib/crm/events/api-contract.ts`) and on the parser output type `CaptureDraft`, which task 4 exports from `parse.ts`. Task 0 also declares `CaptureDraft` in `contract.ts`, and `parse.ts` must return exactly that type.

## i18n
New or changed keys in `messages/en/`. `capture` and `events` are new namespaces.
- **`capture`:**
  - `capture.title`, `capture.description`
  - `capture.intake.{takePhoto,uploadImages,pasteText,pasteTextPlaceholder,modeSingle,modeBatch,modeDirectory,languages,languageChinese,prepareOffline,preparing,prepared,unsupportedFile,fileTooLarge,tooMany}`
  - `capture.ocr.{loading,recognizing,progress,failed,retry,noText}`
  - `capture.queue.{title,count,remove,saveAllReady,status.pending,status.reading,status.review,status.ready,status.saving,status.saved,status.error}`
  - `capture.fields.{firstName,lastName,title,company,email,phone,mobile,website,street,city,state,postalCode,country,registration,rawText,confidenceLow}`
  - `capture.atlas.{title,notConfigured,unavailable,searching,noResults,exact,similar,reason.registration,reason.domain,reason.name,select,selected,noneOfThese,openInAtlas,skip,create.title,create.segment,create.activity,create.place,create.submit,create.created,create.exists,error.name_required,error.bad_cnpj,error.bad_cnae,error.bad_municipality,error.bad_phone,error.bad_segment,error.unauthorized,error.invalid_response}`
  - `capture.crm.{title,searching,accountMatches,contactMatches,noMatches,useExisting,createNew,noContact,hiddenRecord,ownedBy,unowned,exactBlocks,confirmSimilar,addNoteOnly}`
  - `capture.owner.{title,self,other,pickUser,leadExplanation,notApplicable,currentOwner}`
  - `capture.comment.{label,placeholder,target.contact,target.account,target.lead}`
  - `capture.event.{label,standalone,choose,createNew,quickCreateTitle}`
  - `capture.commit.{save,saving,saved,openAccount,openContact,openLead,openEvent,nextCard,error.forbidden,error.exists,error.bad_nominee,error.owner_taken,error.rate_limited,error.validation,error.unavailable,error.not_configured}`
- **`events`:**
  - `events.title`, `events.singular`, `events.description`
  - `events.list.{searchPlaceholder,empty,emptyFiltered,count,new,filterType,filterPeriod,period.upcoming,period.past,period.all}`
  - `events.fields.{name,type,startsOn,endsOn,location,country,entity,description,owner,members,createdAt}`
  - `events.type.{exhibition,networking,other}`
  - `events.form.{createTitle,editTitle,save,cancel,saved,deleted,confirmDelete}`
  - `events.detail.{overview,members,captureMore,noMembers,capturedBy,capturedAt,lastActivity,noActivitySince,object.lead,object.account,object.contact,unlink,confirmUnlink}`
  - `events.recordCard.{title,empty}`
  - `events.errors.{notFound,forbidden,datesOrder}`
- **Other namespaces:**
  - `nav.capture`, `nav.events`
  - `roadmap.modules.integrations.capabilities.erpConversion`
  - `setup.modules.events`
  - `notifications.kinds.lead_nominated.{title,body}`, where the body uses the ICU params `{by}`, `{name}` and the optional `{event}` via `select`

## Acceptance criteria
- [ ] **Signature parity.** One vector is asserted identically in `backend/internal/crm/verify_test.go` and `src/lib/crm/atlas/__tests__/client.test.ts`: secret `"s"×32`, `t=1800000000`, `GET`, `/api/v1/integrations/crm/companies/search?name=Flores+Ltd&limit=10`, `ZA`, empty body. Atlas `Verify` accepts the CRM-signed header and rejects it when one byte of the path, query, country or body changes, or when `t` is 301 s off.
- [ ] **Atlas proxy.** A signed request for a worker country reaches the worker without a session cookie. Each of the following refuses it:
  - an unsigned request gives 401;
  - a country header for a country this process does not serve gives 403 `wrong_country`;
  - `[crm] inbound=false` gives 404 `crm_off`;
  - a body over 64 KiB gives 413.
- [ ] **Atlas create.**
  - It creates a searchable establishment (FTS hit by name).
  - A repeated `captureKey` gives 200 `replayed:true` and no second row.
  - An existing CNPJ or CIPC gives 409 `exists` with the company.
  - BR without a CNPJ gives `bad_cnpj`, and ZA without a number succeeds with a generated id.
  - US goes through `us_companies`.
- [ ] **Atlas search.** A registration with different punctuation gives `exact/registration`; `www.x.com` vs `https://x.com/` gives `exact/domain`; "Flores (Pty) Ltd" vs "Flores" in the same city gives `similar/name`.
- [ ] **CRM client.**
  - A missing URL or secret gives 503 `not_configured` and no fetch.
  - A redirect response fails, and so does a response over 1 MB.
  - A 401 from Atlas maps to `unauthorized`, with no body or secret in the logs.
  - The fetched URL string equals the signed path and query.
- [ ] **Match RPC (PGlite and RLS).** A sales_rep with scope `own`:
  - gets an exact match on a colleague's account with the same `tax_id_norm`, with `visible:false`, no `id`, and only name, city and owner name;
  - gets a visible match with an `id`;
  - is refused when the caller lacks `events.create`.
- [ ] **Commit RPC (PGlite and RLS).**
  - **New account and contact, nominate self:** the account and contact are owned by the caller, the note is on the contact, a member row is created when an event is given, and a `crm_captures` row is written.
  - **Exact duplicate:** `exists`, and nothing is written.
  - **Existing visible contact plus comment only:** only the note and the member are written.
  - **Existing invisible record:** `forbidden`.
  - **Nominate an active writer:** a lead is owned by the nominee with source `business_card` or `event`, a `lead_nominated` notification is sent to the nominee, and no account is created.
  - **Nominate an inactive or read-only user:** `bad_nominee`.
  - **Self-take of an account whose owner is inactive:** `owner_id` becomes the caller.
  - **Self-take of an owned account:** `owner_taken`.
  - **Replaying the same `captureKey`:** the identical result with `replayed:true` and no new rows.
  - The audit rows are attributed to the caller.
- [ ] **Events RLS.**
  - read_only sees events but cannot create.
  - A member row is hidden when its linked record is not visible.
  - A rep cannot edit another rep's event; a manager can.
  - Soft delete hides the event from non-admins.
  - The migration applies twice without error, and the permission assertion raises when the cell is missing.
- [ ] **Parser vitest.**
  - The BR, ZA, US and CN fixtures yield the expected name, title, company, email, phone, website, city and country, with the country inferred from the phone prefix.
  - The logo fixture yields a company or website only.
  - The 3-entry directory fixture yields 3 drafts.
  - Empty text yields an empty draft without throwing.
- [ ] **OCR loading.** `tesseract.js` is absent from the shared client chunks: it is imported only via dynamic `import()` in `ocr.client.ts`, which can be checked in the build output. `chi_sim` is requested only when toggled on.
- [ ] **Camera and upload.** At 375 px, "Take photo" is an `<input type="file" accept="image/*" capture="environment">`, and the upload input has `multiple`. No `getUserMedia` call exists, and `next.config.ts` is unchanged.
- [ ] **Review gate.** The review form is shown and editable for every card before any write. Nothing is saved without an explicit Save.
- [ ] **Navigation.** `/capture` and `/events` appear in the sales nav only with `events.view`, and `/capture` shows AccessDenied without `events.create`. The roadmap's integrations entry lists `erpConversion`, and `navigation.test.ts` passes.
- [ ] **e2e.** `e2e/capture-events.spec.ts` passes, including at 375 px.
- [ ] **Checks.** `npm run lint && npm run i18n:check && npm test && npm run build && npm run test:e2e && npm run test:rls` pass on the CRM side, and `go test ./...` passes in `oboyaatlasrepo/backend`.

## Risks / notes
- **Security review required.** The changes touch:
  - **Supabase:** a new migration, two `security definer` RPCs that write across RLS (owner reassignment, leads for other users, notifications), and RLS on 3 new tables.
  - **API routes:** new routes under `src/app/api/crm/capture/**` and `src/app/api/crm/events/**`.
  - **Secrets:** server secrets and a new env in `.env.example`.
  - **Atlas:** new **session-less** Atlas endpoints plus a bypass in Atlas's `countryProxy`. That bypass must not open any other path, so a test should prove that `/api/v1/companies` with a signature header still needs a session.
  - **Review focus:**
    - the definer RPCs re-check `crm_has_permission`, `crm_can_see_record` and `crm_user_can_own`, and never trust client-supplied ids or owners;
    - check whether `crm_is_privileged_session()` returns true inside these definer functions, so that `crm_lead_assign_owner` or other "privileged" branches do not misfire;
    - `owner_id` is always set explicitly;
    - the match RPC leaks only name, city and owner name for invisible rows; this is a deliberate cross-scope disclosure, like the Atlas `accounts` endpoint, so document it in `docs/CONTACT-CAPTURE.md` under Privacy;
    - the rate limits.
- **One secret, both directions.** CRM→Atlas reuses the Atlas→CRM secret. Replay across directions is prevented because the signed message includes method, path and country and the path prefixes differ (`/api/inbound/atlas/` vs `/api/v1/integrations/crm/`). If the security review wants separate secrets, add `ATLAS_OUTBOUND_SECRET_<CC>` on the CRM and `[crm] inbound_secret` on Atlas; this is a small change confined to tasks 1 and 3.
- **Query-string canonicalisation.** Both sides must sign the exact raw path and query. The CRM builds it once with `URLSearchParams` (spaces as `+`) and fetches that exact string. Atlas verifies `RequestURI()` and never `url.Values.Encode()`. Atlas's proxy deletes the `country` query parameter, so the CRM must never send `country` as a query parameter.
- **Atlas create needs Atlas-specific data:** segment, activity code and a municipality code for BR/ZA, plus a CNPJ for BR. The "Add to Atlas" sub-form collects these through `/options`. A BR card without a CNPJ cannot be added to Atlas; the seller can skip Atlas for that card only by choosing "none of these" and "skip", and the account then has no `atlasRef`.
- **OCR quality.** Tesseract on phone photos of glossy cards, logos and Chinese text is imperfect, so the review form is mandatory. Logos are only OCR of their text, with no image recognition. The language packs (`chi_sim` especially) are large on first use; "Prepare offline OCR" and the IndexedDB cache mitigate this. If a `connect-src` CSP is added later, the CDN paths must be allowed, or the worker, core and traineddata must be self-hosted under `public/`.
- **Privacy.** Images are processed only in the browser and never uploaded or stored. The raw OCR text is not persisted; only the fields the user confirms are saved.
- **Nominee flow.** Nominating another seller creates a lead, not an account. When the nominee converts the lead, they should link it to the existing account when `raw_payload.accountId` is set. The existing convert dialog lets the user choose an existing account, so no change is planned, but the reviewer should verify this.
- **Working-tree overlap.** `.env.example` and `docs/SUPABASE.md` have uncommitted Casdoor edits, so task 3 appends only and must not reformat them.
- **AGENTS.md.** Task 0 adds the new Project-map row. Until then, the Area rules for `src/app/api/crm/{capture,events}` and `src/lib/crm/{capture,events}` follow this plan's table.
- **ERP conversion** is a roadmap note only (`erpConversion` capability). `crm_captures` and `crm_event_members` keep the capture-to-record link, so it can be reported once the ERP link exists.

## Implementation notes (Atlas side done, binding for task 3)
- Shared signature vector: secret `"s"`×32, `t=1800000000`, `GET`, `/api/v1/integrations/crm/companies/search?name=Flores+Ltd&limit=10`, country `ZA`, empty body → `t=1800000000,v1=982b3e9a302578fa456ba98279a6f204556829271fa7234c797504a8c63b0c57`. The CRM client test must assert this.
- Responses are plain JSON (not Atlas's `{ok,data}` wrapper); errors `{"error":"code"}`. 422 = form validation codes; 400 = bad `captureKey` (lowercase uuid) or email; 413 `too_large`; 503 `country_starting`; 409 `capture_key_reused` (key reused for another country) and 409 duplicate on US (same website host, or same name+state+city).
- Search scores: exact = 1, similar 0.8–0.99. US refs `atlas:US:<uuid>`. `atlasUrl` = `<base_url>/<br|za|us>?company=<id>` (Atlas UI doesn't deep-link yet).
- Atlas does no rate limiting on these endpoints — the CRM routes must rate-limit (60/60 s per user).
- Atlas enables these endpoints only with `[crm] inbound = true` in its config.toml.

## Implementation notes (events module done)
- Events repository relies on `crm_event_members.deleted_by`, `crm_events.updated_by/deleted_by`, FK `crm_event_members.event_id → crm_events`, and lead `full_name`/`company`. Migration must match or the repository must be adjusted.
- `RecordPage`/`RecordView` got an `asideSlot` prop.
