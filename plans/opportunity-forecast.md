# Opportunity forecast (12-month revenue by close month, drill-down, product categories) + 2 roadmap entries

- status: done (code, 2026-12-14) — migrations to apply, RLS + e2e to run on test project
- requested: 2026-12-14 · by: Oboya sales users

## Goal
Replace the planned `/forecasting` page (`src/app/(crm)/forecasting/page.tsx:1-7`, currently `PlannedModulePage`) with a working **Forecast** page, listed in the sidebar **under Home (the dashboard)**. The page shows:
- **The chart.** A bar ("staple") chart of the expected amount of **open** opportunities by **close month** for the current month and the next 11 months. Each month shows **total amount** and **probability-weighted amount**, converted to the FX base currency.
- **Filters.** Owner, team, group company (country), pipeline and **product category**.
- **Drill-down.** Clicking a bar (or a month button) opens the list of opportunities that make up that month.
- **Category view.** A "Group by product category" view stacks each month by category (pots, buckets, machines, sleeves…).

All numbers come from the **user-scoped client**, so RLS decides which opportunities count.

Two roadmap-only entries are also added. They are planned modules with no implementation:
- **Sales management (ERP):** sales per sales person, country and product, plus budget achievement per person, country and total.
- **WhatsApp campaigns.**

The request also mentioned "Once products are linked…". Today there is **no opportunity↔product link**:
- `crm_opportunities` has no product column (`supabase/migrations/20261116000300_crm_objects.sql:316-342`);
- there is no line-item table (products plan, "Out of scope": `plans/products-catalog.md:10`);
- `roadmap.ts:57` still lists `lineItems` as planned.

This plan therefore adds the minimal link described in the next section.

## Design decisions
- **Product-category linkage: one picklist column on the opportunity, not line items.**
  - The change: add `crm_opportunities.product_category text`. Its values come from a new admin-managed picklist `product_category` in `crm_picklist_values`. The seed values are pots, buckets, trays, sleeves, machines and other, and admins edit them in Setup → Picklists.
  - **Why it fits:**
    1. Line items need price books, quantity and price UX, and amount recalculation. All three are still planned (`roadmap.ts:57`), so they are far larger than this request.
    2. The synced catalog has category **ids only**, with no names (`plans/products-catalog.md:37`, Divergence 1), so the website taxonomy cannot label "pots" or "buckets" yet.
    3. Users asked for **categories, not items**.
    4. A single value per opportunity keeps the stacked bars additive, with no double counting and no amount-splitting rules.
    5. It reuses the existing pieces:
       - the picklist field type (`{kind:"picklist"}`, `src/lib/crm/objects/types.ts:40`);
       - the Setup UI (`PICKLISTS`, `src/lib/crm/setup/picklists.ts:1`);
       - list filters;
       - the reports engine, so the field becomes groupable in reports at no extra cost.
  - **Forward path.** When line items land, the opportunity's category can be derived from its dominant line, for example by mapping website `category_id`s to these values through `crm_picklist_values.meta`. This is not built now.
  - **Limitation.** A deal that spans several categories carries one value. Reps pick the dominant one, or "other".
- **Placement: "dashboard submenu".**
  - The route stays `/forecasting`, which keeps the roadmap id, href and links stable.
  - `RoadmapModule` gains an optional `navParent?: "home"`. `navigation.ts`:
    - renders roadmap entries that have `navParent:"home"` as `children` of the Home item;
    - excludes them from `roadmapItems(group)`, so the item is not duplicated under Insights.
  - Breadcrumbs for `/forecasting` must be `home › forecasting`, with no duplicated Home crumb (`getBreadcrumbs`, `src/lib/crm/navigation.ts:204-234`, currently prepends Home and would push it again from the trail).
- **Permission: no new module.**
  - The roadmap entry becomes `status:"live"` with `module:"opportunities"`. The page and the API need `opportunities.view`, and RLS on `crm_opportunities` (`supabase/migrations/20261116000400_crm_rls.sql:139-142`) scopes the rows.
  - This avoids a matrix migration.
  - Side effect: because the nav item hangs under Home, a user who has `opportunities.view` but not `home.view` will not see it in the sidebar. The URL still works. This is accepted and noted.
- **Data rules:**
  - **Open only.** Only stages with `kind='open'` count, from all pipelines, or from the selected pipeline (`crm_pipeline_stages.kind`, `supabase/migrations/20261116000200_crm_picklists.sql:108`). Inactive open stages are included, as in `src/lib/crm/dashboard/queries.ts:114`. Rows must have `deleted_at is null`.
  - **Window.**
    - The first month is the current month in the viewer's timezone: the browser sends `tz`, the server applies `safeTimeZone` and `dayKey` (`src/lib/crm/dashboard/time.ts:21`).
    - The window covers 12 months: `close_date` from the first day of month 1 to the last day of month 12.
    - `close_date` is a `date`, so the filter compares strings directly and does not convert to UTC instants.
  - **Outside the window.** Open opportunities with `close_date` **before** the current month are reported as an "Overdue" summary (count and amount), not as a bar. Open opportunities with a **null** `close_date` are reported as an "Undated" count. Months after month 12 are ignored.
  - **Weighted amount** = `amount × coalesce(opportunity.probability, stage.probability) / 100`.
  - **Currency.**
    - Amounts are summed per currency, then converted with `crm_settings.fx_rates`, reusing `sumByCurrency`, `parseFxTable` and `convertTotals` from `src/lib/crm/dashboard/aggregate.ts:32-76`.
    - Currencies without a rate are left out of the totals and listed as `missing`, and a notice is shown.
    - Without an FX table, amounts are `null`. The chart then falls back to **count**, with the same notice behaviour as `PipelineChart` (`src/components/crm/dashboard/PipelineChart.tsx:20`).
  - **Scan cap.** Rows are read in chunks of 1000 (as in `queries.ts:54-77`), capped at 20,000 rows, with `truncated:true` past the cap.
- **Filters:**
  - `owner`: up to 50 user ids. "Mine" is a shortcut.
  - `team`: resolved to the team members' ids through `crm_users.team_id`, read with the user client. An empty team gives an empty result.
  - `entity`: a group company. It is labelled `name (country_code)` and serves as the "country" filter (`crm_entities.country_code`, `20261116000200_crm_picklists.sql:234`).
  - `pipeline`.
  - `category`: a picklist value, or `none` for uncategorised.

  Every filter only **narrows** what RLS already returns.
- **API (one GET route, two modes).** `GET /api/crm/opportunities/forecast` runs `crmGuard("opportunities","view")`, then zod, then the query, and sends `cache-control: no-store`, following `src/app/api/crm/dashboard/route.ts:19-38`.
  - Without `month`, it returns the series.
  - With `month=YYYY-MM` (which must lie inside the window, otherwise 400), it returns the drill-down rows:
    - at most 200 rows, ordered by amount descending (nulls last), plus the exact total count;
    - account and owner labels come from `attachDisplay` (`src/lib/crm/repositories/object-repository.ts:69`), so an account the viewer cannot see shows as restricted.
  - The static segment `forecast` takes precedence over the existing `opportunities/[id]` route (`node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/dynamic-routes.md`; route handler conventions in `.../route.md`).
- **Chart (reuse, brand tokens only).**
  - A new `ForecastChart` uses the `ChartCard` `chart` slot (`src/components/crm/dashboard/ChartCard.tsx:64`), the recharts `BarChart` already used by `ReportChart`, `REPORT_CHART_COLORS` (`src/components/crm/dashboard/ReportChart.tsx:26-35`), `Legend` and `FilterTabs`.
  - **Default view:** grouped bars, with Total in `--oboya-blue` and Weighted in `--oboya-green`.
  - **"By category" view:** a metric toggle (Total or Weighted) and stacked bars in palette order. "Other" collects series beyond 8, as `ReportChart` does. "Uncategorised" is always the last series.
  - **Clicks:**
    - a bar or month button selects the month;
    - a stacked segment selects the month and its category.
  - **Accessibility:** a visible, horizontally scrollable row of 12 month buttons sits under the chart, with each month's total. It gives keyboard and touch access and works at 375 px. There is also an sr-only data table.
- **URL state.** The filters, `group`, `metric` and the selected `month` live in `searchParams` and are updated with `router.replace`, so a view can be shared. The page server component only authenticates and loads the filter options.
- **"Open in list" link from the drill-down:**
  - It goes to `/opportunities?view=all&close_date=<first>..<last>&stage_kind=open`, plus `owner_id`, `entity_id` and `product_category` when those filters are set. These are the existing list filters; the date range format is in `src/lib/crm/objects/query.ts:53-86`.
  - Pipeline, team and `category=none` have no list equivalent, so the link is hidden when any of them is set.

## Contract (`src/lib/crm/opportunities/forecast-contract.ts`, written first in task 1, client-safe)
- **`ForecastQuerySchema` (zod):**
  - `tz` (string, at most 64 characters);
  - `owner` (guid[], at most 50);
  - `team?` (guid), `entity?` (guid), `pipeline?` (guid);
  - `category?` (`^[a-z0-9][a-z0-9_-]{0,39}$` or `"none"`);
  - `group` (`none` | `category`, default `none`);
  - `month?` (`^\d{4}-(0[1-9]|1[0-2])$`).
- **`ForecastSeries`:**
  ```
  { window:{from:"YYYY-MM-DD", to:"YYYY-MM-DD"}, base:string|null, missing:string[], truncated:boolean,
    months:{ key:"YYYY-MM", count:number, total:number|null, weighted:number|null,
             byCategory?:Record<string,{count:number,total:number|null,weighted:number|null}> }[],
    categories:{ value:string, label:string }[],
    overdue:{count:number,total:number|null,weighted:number|null}, undated:{count:number} }
  ```
  - `byCategory` and `categories` are present only when `group=category`.
  - The key `"__none__"` means uncategorised.
- **`ForecastDrilldown`:**
  ```
  { month:"YYYY-MM", total:number, truncated:boolean,
    rows:{ id, name, accountLabel:string|null, ownerLabel:string|null, stageLabel, probability:number,
           amount:number|null, currency, converted:number|null, weighted:number|null,
           closeDate:"YYYY-MM-DD", productCategory:string|null }[] }
  ```
- **`ForecastFilterOptions`:** `{ users, teams, entities:{value,label,country}[], pipelines, categories }`.

## Tasks
| # | Task | Agent | Files | parallel |
|---|------|-------|-------|----------|
| 0 | **Migration and picklist registration.** The migration adds `product_category` with a guarded `add column if not exists` and a check that the value is null or matches `^[a-z0-9][a-z0-9_-]{0,39}$`. It adds the partial index `crm_opportunities_category_idx on (product_category) where deleted_at is null`. It seeds the `product_category` picklist (pots 10, buckets 20, trays 30, sleeves 40, machines 50, other 90) with `on conflict (picklist,value) do nothing`. The file has no `begin/commit`, starts with `set local lock_timeout='5s'`, and is strictly idempotent, because the PGlite harness re-runs migrations `>= 20261128`. There are no policy changes, and the existing audit and meta triggers cover the column. `PICKLISTS += "product_category"`, the label is added to the setup messages, and a picklists vitest case is added if one exists. | builder-crm-data | `supabase/migrations/20261214000000_crm_opportunity_product_category.sql`, `src/lib/crm/setup/picklists.ts`, `messages/en/setup.json` (`setup.picklists.names.product_category`) | yes (no shared files with 1 and 2) |
| 1 | **Forecast domain, API, opportunity field and tests.** (a) Write `forecast-contract.ts` **first**, because task 2 imports it. (b) Pure `forecast.ts`: `forecastWindow(todayKey)` returns the 12 month keys plus from/to; `weightedAmount(amount, oppProb, stageProb)`; `buildForecast(rows, stageProbById, fx, {window, group, categoryLabels})` returns a `ForecastSeries`, reusing the FX helpers. (c) Server-only `forecast-query.ts`: `loadForecastSeries(client, query, now)`, `loadForecastDrilldown(client, query, now)` and `loadForecastFilterOptions(client)`, all with the user client, chunked and capped at 20k; the team is resolved through `crm_users`; overdue and undated use `head:true` counts plus amount tuples. (d) Route: `GET`, `crmGuard("opportunities","view")`, zod, `jsonError`/`invalid`, 500 `{code:"unavailable"}` on failure. (e) Add `product_category` to `opportunityConfig` (`type:"picklist"`, `picklist:{kind:"picklist",picklist:"product_category"}`, `filterable:true`, placed after `close_date`; not in `listColumns`). (f) Vitest for the window, weighting, FX/missing, category stacking, `__none__`, overdue/undated and the zod schema. (g) RLS test. | builder-crm-objects | `src/lib/crm/opportunities/{forecast-contract,forecast,forecast-query}.ts`, `src/lib/crm/opportunities/__tests__/{forecast,forecast-contract}.test.ts`, `src/app/api/crm/opportunities/forecast/route.ts`, `src/lib/crm/objects/opportunity.ts`, `messages/en/opportunities.json` (`opportunities.fields.productCategory`), `tests/rls/forecast.test.ts` | yes, with 0. RLS test after 0 is applied |
| 2 | **Page, chart, navigation and roadmap.** (a) `/forecasting/page.tsx`: `requireCrmAuth()`, then `can("opportunities")`, otherwise `<AccessDenied/>`; `CrmPageHeader`; `loadForecastFilterOptions`; render `ForecastView`. (b) `ForecastView` (client): filter bar (FilterSelect pattern), "Mine" shortcut, Group by and Metric tabs, summary chips (12-month total, weighted, count, overdue, undated, truncated, missing FX), fetches `/api/crm/opportunities/forecast?tz=…` with `AbortController`, URL-state sync, loading, error and retry states. (c) `ForecastChart` as described in Design. (d) `ForecastDrilldown`: DataTable at `md` and up, cards below `md`; columns name (link to `/opportunities/[id]`), account, owner, stage, probability, amount (original currency), converted, weighted, close date, category; restricted labels; "Open in list" link; empty state. (e) Roadmap: forecasting becomes `live`, `module:"opportunities"`, `navParent:"home"`, capabilities `["monthly","weighted","drillDown","productCategories","currencyRollup","quotas","categories"]`, `plannedCapabilityKeys:["quotas","categories"]`, dependencies `["reports","fxRates"]` (unchanged). Add the **planned** `sales-management` entry (group `insights`, icon `Gauge`, href `/sales-management`, capabilities `["salesByRep","salesByCountry","salesByProduct","budgets","attainment"]`, dependencies `["erpIntegration","products","forecasting"]`) and the **planned** `whatsapp-campaigns` entry (group `marketing`, icon `MessageCircle`, href `/whatsapp-campaigns`, capabilities `["audiences","templates","optIn","scheduling","replies","metrics"]`, dependencies `["campaigns","integrations"]`). (f) `navigation.ts`: `navParent` handling and breadcrumb de-duplication. (g) Planned route pages for the 2 new entries. (h) Tests and e2e. | builder-crm-ui | `src/app/(crm)/forecasting/page.tsx`, `src/components/crm/dashboard/{ForecastView,ForecastChart,ForecastDrilldown}.tsx`, `src/lib/crm/roadmap.ts`, `src/lib/crm/navigation.ts`, `src/lib/crm/__tests__/navigation.test.ts`, `src/app/(crm)/sales-management/page.tsx`, `src/app/(crm)/whatsapp-campaigns/page.tsx`, `messages/en/forecasting.json` (new), `messages/en/index.ts`, `messages/en/roadmap.json`, `messages/en/nav.json`, `e2e/forecasting.spec.ts` | yes, after `forecast-contract.ts` from task 1 exists (imports only; no shared files). e2e after 0 and 1 |
| 3 | Apply the migration via the pooler, dry run first. Confirm `\d crm_opportunities` shows the column and check, and `select * from crm_picklist_values where picklist='product_category'` returns 6 rows. | orchestrator | — | after 0 and the security review |
| 4 | Mirror the `forecasting`, `roadmap`, `nav`, `setup` and `opportunities` keys to pt-BR, es and zh-CN, and register `forecasting` in `messages/{pt-BR,es,zh-CN}/index.ts`. | i18n | `messages/{pt-BR,es,zh-CN}/*` | after 0–2 |
| 5 | reviewer, plus security-reviewer (the diff touches `supabase/` and `src/app/api/**`). At most 2 fix loops. | reviewer, security-reviewer | — | last |

## i18n
New/changed keys in `messages/en/`.

**`forecasting` namespace (new file `messages/en/forecasting.json`, registered in `index.ts`):**
- `forecasting.{title,description}`
- `forecasting.filters.{owner,allOwners,mine,team,allTeams,entity,allEntities,pipeline,allPipelines,category,allCategories,uncategorized,reset}`
- `forecasting.view.{groupBy,groupNone,groupCategory,metric,total,weighted}`
- `forecasting.summary.{total,weighted,count,overdue,overdueHint,undated,undatedHint,truncated,missingRates,noFx}`
- `forecasting.chart.{title,amountIn,countTitle,total,weighted,opportunities,month,other,uncategorized,empty,tableCaption,selectMonth,monthsNav}`
- `forecasting.drilldown.{title,close,count,empty,openInList,restricted,truncated}`
- `forecasting.drilldown.fields.{name,account,owner,stage,probability,amount,converted,weighted,closeDate,category}`
- `forecasting.errors.{load,retry}`

**`opportunities` namespace:** `opportunities.fields.productCategory` ("Product category")

**`setup` namespace:** `setup.picklists.names.product_category` ("Product category")

**`nav` namespace:** `nav.sales-management` ("Sales management") and `nav.whatsapp-campaigns` ("WhatsApp campaigns"). `nav.forecasting` already exists; it can be renamed to "Forecast" or kept.

**`roadmap` namespace:**
- `roadmap.modules.forecasting.summary` and `roadmap.modules.forecasting.description` are reworded for live.
- `roadmap.modules.forecasting.capabilities.{monthly,weighted,drillDown,productCategories,currencyRollup,quotas,categories}`: `hierarchy` is removed; `monthly`, `drillDown` and `productCategories` are new; the others are kept or reworded.
- `roadmap.modules.sales-management.{title,summary,description,capabilities.{salesByRep,salesByCountry,salesByProduct,budgets,attainment},dependencies.{erpIntegration,products,forecasting}}`
- `roadmap.modules.whatsapp-campaigns.{title,summary,description,capabilities.{audiences,templates,optIn,scheduling,replies,metrics},dependencies.{campaigns,integrations}}`
- Each new `description` must be over 100 characters, which `navigation.test.ts:27` checks.

## Acceptance criteria
- [ ] **Migration.** It applies to a fresh DB and a second time without error. The PGlite harness re-runs `>= 20261128` files and the existing harness test passes.
  - The column is nullable.
  - Updating `product_category='Pots!'` fails the check, and `'pots'` succeeds.
  - Exactly 6 `product_category` picklist rows exist after two runs.
  - No policy on `crm_opportunities` changed (diff review).
- [ ] **Opportunity field.**
  - The create and edit forms show "Product category" with the active picklist values, and saving one persists it.
  - `/opportunities?product_category=pots` filters the list.
  - The audit log records the change through the existing trigger.
  - Setup → Picklists shows a "Product category" tab where an admin can add, rename and deactivate values.
- [ ] **`forecast.test.ts`:**
  - **Window.** `forecastWindow("2026-12-14")` gives `2026-12` … `2027-11`, with `from=2026-12-01` and `to=2027-11-30`. A viewer in `Asia/Shanghai` at `2026-11-30T17:00Z` gets a window that starts at `2026-12` (route-level helper test).
  - **Weighting.** An opportunity with probability 40 uses 40; one with probability null uses the stage probability (for example 25).
  - **FX.** BRL and USD amounts with rates convert into the base. A CNY amount without a rate goes into `missing` and is excluded. With no FX table, `total` and `weighted` are null while `count` is still correct.
  - **Grouping.** With `group=category`, the sums over `byCategory` equal the month totals, and a row without a category lands in `__none__`.
  - **Outside the window.** Rows dated before the window count in `overdue` and not in any month. Null dates count in `undated`. Rows dated after month 12 are ignored.
- [ ] **`forecast-contract.test.ts`:** invalid `month`, `category`, `tz` and an `owner` list of more than 50 are rejected; `category=none` is accepted.
- [ ] **Route:**
  - without `opportunities.view` it returns 403;
  - a bad query returns 400;
  - `month` outside the window returns 400;
  - every response has `cache-control: no-store`;
  - drill-down returns at most 200 rows and an exact `total`.
- [ ] **`npm run test:rls` (`tests/rls/forecast.test.ts`).**
  - Fixture: open opportunities owned by Lucas (rep) and Pieter (other team), created by the service role with fixed names `rls-forecast-*`, never deleted.
  - `loadForecastSeries` with each user's client returns different totals: Lucas sees only his own, Ricardo (manager) sees his team, and admin sees all.
  - A team filter for a team the viewer cannot see returns no rows (it never widens).
  - The drill-down never returns rows the viewer could not select directly from `crm_opportunities`.
  - Anon gets 401 from the route.
- [ ] **Page.**
  - `/forecasting` renders the chart for the current month plus 11 months, with month labels in the user's locale.
  - The Total (blue) and Weighted (green) bars and the legend are visible.
  - Clicking a bar or a month button opens the drill-down for that month, and its row count equals the bar's `count`.
  - Changing a filter updates the chart and the URL, and reloading the URL restores the same view.
  - "Group by product category" shows stacked bars with "Uncategorised" last, and clicking a segment opens that month filtered to that category.
  - The overdue and undated chips show counts.
  - A missing-FX notice appears when a rate is missing.
  - No hex colours: only `var(--oboya-*)` and `oboya-*` classes (grep check in review).
- [ ] **Navigation.**
  - The sidebar shows "Forecasting" under Home and **not** under Insights.
  - It is hidden without `opportunities.view`.
  - `getBreadcrumbs("/forecasting")` label keys equal `["home","forecasting"]`.
  - `navigation.test.ts` passes, updated to 16 roadmap modules.
  - Forecasting is live with `module:"opportunities"` and `plannedCapabilityKeys` `["quotas","categories"]`.
  - `/sales-management` and `/whatsapp-campaigns` render `PlannedModulePage` with a "Soon" badge, under Insights and Marketing respectively.
- [ ] **`e2e/forecasting.spec.ts`:**
  - **Setup.** The service role upserts 2 open opportunities for Lucas with close dates in the current month and the next month (one categorised `pots`), keyed by fixed names and never deleted.
  - **Flow.** Lucas opens `/forecasting`, sees non-zero bars, clicks the current month, sees the fixture row in the drill-down, switches to "by category" and sees the Pots series.
  - **375 px.** The flow is repeated at 375 px with `expectNoHorizontalScroll` (pattern in `e2e/automation.spec.ts:37-40`); only the month-button row may scroll internally.
- [ ] `npm run lint && npm run i18n:check && npm test && npm run build && npm run test:e2e && npm run test:rls` pass.

## Risks / notes
- **Security review is needed.** The diff adds a new migration on an RLS table and a new `src/app/api/crm/opportunities/forecast` route.
  - **Data access.** There is no service role anywhere in the feature. Aggregation uses only the user client. Filters can only narrow the result set. The drill-down labels come from `attachDisplay`, so a hidden account shows as restricted and never leaks its name.
  - **What to check:**
    - zod bounds (owner list ≤50, regex on category and month);
    - the 20k scan cap as a denial-of-service guard;
    - no error text in responses (`code` only);
    - the team resolution reads `crm_users` with the user client.
- **There are no auth, secrets or `.env` changes.** The working tree already has uncommitted edits to `.env.example`, `docs/SUPABASE.md` and the Casdoor files from other work. Builders must not touch or commit them.
- **The category is not referentially enforced.** Like `lead_source`, `product_category` is checked for format only. A deactivated picklist value stays on old records and is shown by its raw value. Imported opportunities (XBB, Atlas) start "Uncategorised"; a bulk-categorise action is a possible follow-up.
- **One category per opportunity.** Mixed deals are approximate until line items exist. This is documented in the field help (follow-up).
- **FX.** The static `crm_settings.fx_rates` table applies the same rate to every month. The roadmap still lists "Conversion rates per period" (`fxRates` dependency) as future work.
- **Probability.** The weighted amount trusts `opportunity.probability`, which the stage service sets (`src/lib/crm/opportunities/stage-service.ts`). Values that reps edit by hand are used as entered.
- **Navigation.** The "Home" parent makes the item depend on `home.view` for sidebar visibility (see Design). `navParent` is a new optional roadmap field; keep it typed as `"home"` only.
- **Performance.** There is no RPC; the TypeScript aggregation reads at most 20k rows, as the reports engine does. If volumes grow, a security-invoker SQL function grouped by month and category can replace `forecast-query.ts` without changing the contract.
- **Out of scope:** quotas and forecast categories (commit, best case); the Home widget version of the chart (a possible follow-up as a built-in widget in `src/lib/crm/home/widgets.ts`); line items; and all of Sales management and WhatsApp campaigns, which are roadmap-only.
