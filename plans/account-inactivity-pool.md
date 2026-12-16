# Account inactivity pool

- status: done (code, 2026-12-14) — migrations to apply, RLS + e2e to run on test project
- requested: 2026-12-14 · by: Oboya sales users

## Goal
User requirement (verbatim): "If no activity on an account for 6 months, account should automatically be returned to the account pool. The former account owner can't reclaim the account within 6 months without management approval. Account owner receives a warning of this after 5 months without activity."

What we build:
- the CRM tracks the last sales activity on every account;
- a daily job warns the owner after **5 months** and returns the account to a shared **account pool** after **6 months** (both configurable);
- any rep can claim a pooled account;
- the former owner is locked out of reclaiming it for **6 months** (configurable) unless management approves a reclaim request.

Everything is audited by the existing DB triggers and attributed to "Automation" through the `crm_automation_begin/end` GUC.

## Context (what exists today)
- **Accounts.** `crm_accounts.owner_id` is `not null` (`20261116000300:198`).
  - `crm_can_see(null)` is false (`20261116000100:350`).
  - The select/update policies use `crm_can_see(owner_id)` (`20261116000400:79-95`).
  - `crm_can_see_record('account', …)` returns false for a null owner (latest body `20261119010000:93`).
  - Accounts use the generic `/api/crm/objects/[object]` routes and `ObjectListView`/`RecordPage`. `src/app/api/crm/accounts/` does not exist yet.
- **Automation.**
  - `crm_run_automation` runs every 15 min (pg_cron `crm-automation-run`) plus a daily Vercel fallback at `/api/crm/automation/cron` → `src/lib/crm/server/admin-only/automation-run.ts`.
  - Helpers available: `crm_notify` (dedupe key), `crm_user_manager`, `crm_escalation_target`, `crm_user_can_own`, `crm_rate_limit_hit`, `crm_automation_begin/end`.
  - Run history lives in `crm_automation_runs`.
  - `crm_notifications.kind` has a CHECK list (`20261128000000:219`).
  - Latest shared trigger bodies are in `20261128000000`. This plan does **not** redefine them.
- **Notifications.** Bell only (automation decision 1). `src/lib/crm/notifications/kinds.ts` maps each kind to i18n, icon and href. There is no system/transactional mailer: SMTP in `src/lib/crm/email` is per-user mailboxes.
- **`/approvals`** is a **planned-module page** (`PlannedModulePage`, roadmap `status:"planned"`, depends on `quotes`). We do not build the generic approvals engine here. Reclaim requests get a narrow, purpose-built flow, and `/approvals` stays planned. A later generic engine can absorb `crm_account_claim_requests`.
- **Roles.** The system roles are `super_admin`, `sales_manager`, `sales_rep` and `read_only`. Team managers are `crm_teams.manager_id`. `crm_can_see(user)` is true for self, for `all` scope, and for a team manager over team members.

## Design decisions (confirm before build)
1. **What counts as "activity"** (stamps `last_activity_at` on the account):
   - **Activity rows.** Any non-automated activity (`meta ? 'automation'` false) whose subject is:
     - the account itself (`what_object='account'`);
     - one of its contacts (`what_object='contact'`, or `who_contact_id`, where `contact.account_id` = account);
     - one of its opportunities (`what_object='opportunity'`, `opp.account_id` = account).

     The activity counts when it is **inserted** as a call, meeting, note, or outbound email (`coalesce(meta->>'direction','outbound') <> 'inbound'`), or when **any type is moved to `status='done'`**. Open/future tasks do not count until completed, which blocks gaming via far-future tasks. Inbound emails do not count, because the requirement is about owner effort.
   - **Opportunities.** An opportunity on the account is created, or a user changes its `stage_id`, `amount`, `close_date` or `next_step`. Changes made under the automation GUC are excluded.
   - **Contacts.** A contact is created on the account.
   - **Not counted:**
     - edits to the account's own fields (trivial-edit gaming);
     - cases;
     - automated tasks or notifications;
     - activity on a pooled account.
   - **Timestamp.** `least(coalesce(completed_at, created_at), now())` for activities and `now()` for the others. The stored value is only ever moved forward (`greatest`).
2. **Inactivity clock** = `greatest(last_activity_at, owner_since, settings.active_since)`.
   - `owner_since` resets on any owner change (claim, assign, change owner), so a new owner always gets a full period.
   - `active_since` defaults to the moment the policy is enabled. Historical dormant accounts get a warning 5 months after go-live, not a mass release on day one. An admin can backdate it to apply the policy immediately.
3. **Pool representation**: `owner_id = null` plus `pooled_at`. We do not use a fake system user, because `crm_users` is tied to auth.
   - Constraint: `(owner_id is null) = (pooled_at is not null)`.
   - Pooled rows are readable by anyone with `account_pool.view`.
   - Pooled rows are writable by nobody through normal updates (the update policy stays `crm_can_see(owner_id)` → false). Every pool transition goes through definer RPCs.
4. **Release.** The account goes to the pool. Contacts and opportunities keep their owners while the account is pooled, so the former owner keeps their history. On **claim/assign**, the former owner's contacts and *open* opportunities on that account are transferred to the new owner in the same transaction. Closed opportunities stay with the former owner as history.
5. **Reclaim lock.** At release, a lock row `(account, former_owner, locked_until = now + lock_months)` is created. While it is active, the former owner:
   - cannot claim;
   - cannot receive the account through a plain owner change, which is enforced by a BEFORE UPDATE OF `owner_id` trigger on `crm_accounts` that raises `reclaim_locked` unless the change comes from the approve/assign RPC.
6. **"Management"** = a user with `account_pool.edit` who `crm_can_see(requester)`, meaning the requester's team manager or an `all`-scope role such as super_admin, and who is not the requester.
   - Reclaim request notifications go to `crm_escalation_target(requester)`: the manager, then the default owner, then the oldest super_admin.
   - Management can also assign a pooled account directly to any eligible user they can see. Assigning to a locked former owner counts as the approval and lifts the lock.
7. **New permission module `account_pool`:**

   | Role | Level |
   |---|---|
   | super_admin | full |
   | sales_manager | `["view","create","edit"]` |
   | sales_rep | `["view","create"]` |
   | read_only | `["view"]` |

   - `view` = see the pool.
   - `create` = claim or request a reclaim (the RPCs also need `accounts.edit` and `can_write`).
   - `edit` = approve/reject and assign.
   - Policy **settings** follow `automation.view`/`automation.edit` and live in a new `/automation` tab.
8. **Scheduling.** A separate function `crm_run_account_pool(now, trigger, actor)` with its own advisory lock. It is not merged into `crm_run_automation`, so that function's body is not touched.
   - pg_cron job `crm-account-pool-run` runs daily at `15 2 * * *`.
   - The existing daily Vercel cron and the "Run now" route also call it. No new `vercel.json` entry.
   - Each run writes a `crm_automation_runs` row with counts `{poolWarned, poolReleased, poolRequestsExpired}`.
9. **Email warning: deferred.** There is no system mailer. V1 is in-app bell plus record banner only, and the settings table carries no email flag. This is listed as a follow-up under Risks.
10. **Approvals UI** lives in `/accounts/pool?tab=requests`, with a nav badge for pending requests. `/approvals` is unchanged.

## Database (builder-crm-data)
Migration `supabase/migrations/20261214000300_crm_account_pool.sql` (idempotent, no begin/commit, `set local lock_timeout`):

**Permissions**
- `crm_add_module_permissions(matrix,'account_pool', $json$…$json$)` with the matrix above.
- The `do $$` assertion pattern from `20261128000000:32-52`.

**Accounts**
- `crm_accounts.owner_id drop not null`.
- New columns: `pooled_at timestamptz`, `pool_former_owner_id uuid references crm_users on delete set null`, `pool_reason text check in ('inactivity','manual')`, `pool_last_activity_at timestamptz`.
- `check ((owner_id is null) = (pooled_at is not null))`.
- Partial index on `(pooled_at desc) where pooled_at is not null and deleted_at is null`.

**`crm_account_inactivity`** (tracking, no meta/audit triggers, so there is no audit noise on every activity)
- Columns: `account_id pk references crm_accounts on delete cascade`, `last_activity_at not null`, `owner_since not null`, `warned_at`, `warned_owner_id`.
- RLS on. Select: `crm_can_see_record('account', account_id)`. No client writes.
- Backfill per account:
  - `last_activity_at` = greatest of the counted sources from decision 1, plus account `created_at`;
  - `owner_since` = the last `owner_change` audit row, else `created_at`.
- Triggers:
  - AFTER INSERT on accounts creates the row;
  - AFTER UPDATE OF `owner_id` (new owner not null) sets `owner_since=now()` and `warned_at=null`.

**Activity stamping**
- A definer helper `crm_account_touch(account_id, at)` updates only non-pooled, non-deleted accounts.
- AFTER triggers call it:
  - on `crm_activities` (insert, and update of `status`/`what_id`/`who_contact_id`);
  - on `crm_opportunities` (insert, and update of `stage_id, amount, close_date, next_step`), skipped when `crm.actor='automation'`;
  - on `crm_contacts` (insert).

**`crm_account_reclaim_locks`** (system table, no standard columns, like `crm_assignment_cursors`)
- Columns: `id`, `account_id`, `user_id`, `released_at`, `locked_until`, `lifted_at`, `lifted_by`, `request_id`.
- Index on `(account_id, user_id) where lifted_at is null`.
- RLS select: `user_id = auth.uid()` or (`account_pool.edit` and `crm_can_see(user_id)`). No client writes.

**`crm_account_claim_requests`**
- Standard columns, with `owner_id` = requester.
- Columns: `account_id`, `lock_id`, `reason text 1..1000`, `status check in ('pending','approved','rejected','cancelled','expired')`, `decided_by`, `decided_at`, `decision_note ≤1000`.
- Unique `(account_id, owner_id) where status='pending'`.
- Meta trigger, plus audit trigger with object `'account_claim_request'`.
- RLS select: `owner_id = auth.uid()` or (`account_pool.edit` and `crm_can_see(owner_id)`). **No insert/update/delete grants**: RPCs only.

**`crm_account_pool_settings`** (single row, `id boolean pk default true check (id)`)
- Columns: `enabled` (default **false**), `warn_after_months` (5, 1..35), `release_after_months` (6, 2..36), `lock_months` (6, 0..36), `notify_manager_on_release` (false), `active_since timestamptz`, plus standard columns.
- Check: `warn_after_months < release_after_months`.
- Meta trigger, plus audit trigger with object `'account_pool_settings'`.
- RLS: select `automation.view`; update `automation.edit` and `can_write`. Insert and delete are seed only.
- Turning `enabled` from false to true sets `active_since = now()` when it is null.

**Policies**
- `crm_accounts_select`: copy from `20261116000400:80`, adding `or (owner_id is null and pooled_at is not null and deleted_at is null and (select crm_has_permission('account_pool','view')))`. Insert, update and delete policies stay unchanged.
- `crm_audit_logs_select`: copy **verbatim** from `20261128000000:62`, adding:
  - `when 'account_claim_request' then owner_id = auth.uid() or crm_can_see(owner_id)`;
  - `when 'account_pool_settings' then crm_has_permission('automation','view')`.
- Pooled-account audit rows (owner_id null) stay visible through `crm_can_see_record`, which is false. Admins see them through `crm_is_admin()`. This is accepted and documented.

**Notifications**
- Drop and re-add the `crm_notifications.kind` CHECK with these kinds added: `account_inactivity_warning`, `account_released`, `account_reclaim_requested`, `account_reclaim_decided`.

**Owner-change lock guard**
- A BEFORE UPDATE OF `owner_id` trigger on `crm_accounts` raises `reclaim_locked` (P0001) when the new owner has an active lock (`lifted_at is null and locked_until > now()`) on that account.
- It is bypassed only when the transaction-local GUC `crm.pool_override = request:<id>|assign` is set. Only the definer RPCs set it, and it is reset afterwards like `crm_automation_begin/end`.

**RPCs** (security definer, pinned `search_path`; all re-check `auth.uid()`, `crm_is_active_user()`, `crm_can_write()` and the permission; invisible and missing records are indistinguishable, P0002; rate-limit buckets use `.` not `:`)
- `crm_account_pool_claim(p_account uuid)`:
  - needs `account_pool.create` and `accounts.edit`; rate bucket `account_pool.claim` 30/60;
  - locks the row `FOR UPDATE`, which must be pooled and not deleted;
  - an active lock for the caller raises `reclaim_locked` with `locked_until` in the detail;
  - then calls the internal assign helper.
- `crm_account_pool_assign(p_account, p_user)`:
  - needs `account_pool.edit`;
  - the target must pass `crm_user_can_own` and `crm_can_see(p_user)`;
  - lifts any active lock for `p_user` (`lifted_by` = caller).
- Internal `crm_account_pool_assign_internal(account, user, ctx)`, revoked from clients:
  - sets `owner_id`, clears the `pool_*` columns and `pooled_at`;
  - transfers the former owner's contacts and open opportunities on the account (`closed_at is null`), attributed to the caller with context `{kind:'account_pool_claim'|'account_pool_assign'}`;
  - expires other pending requests for the account and notifies their requesters;
  - resets the inactivity row.
- `crm_account_pool_request_reclaim(p_account, p_reason)`:
  - needs `account_pool.create`; the caller must hold an active lock on the pooled account and have no pending request; rate bucket `account_pool.request` 10/60;
  - inserts the request and notifies `crm_escalation_target(caller)` with `account_reclaim_requested`, dedupe `pool_req:<request>`.
- `crm_account_pool_decide(p_request, p_decision 'approve'|'reject', p_note)`:
  - needs `account_pool.edit`, `crm_can_see(requester)` and decider ≠ requester; the request must be pending (`FOR UPDATE`);
  - approve with the account still pooled: assign through the helper under `crm.pool_override`, lift the lock, set status `approved`;
  - approve when the account is no longer pooled: set `expired` and raise `not_in_pool`;
  - reject: set `rejected`;
  - notify the requester with `account_reclaim_decided`, params `{name, decision}`.
- `crm_account_pool_cancel_request(p_request)`: requester only, pending only.

**Runner `crm_run_account_pool(p_now, p_trigger, p_actor)`**
- Service role only, with its own advisory lock (`hashtextextended('crm_run_account_pool',0)`). A busy lock records `skipped`; `enabled=false` returns a `skipped` run.
- Each section sits in an `exception` block and is capped at 500 items:
  1. **Warn.** Owned, non-deleted accounts where `clock <= now - warn` and `clock > now - release`, and `warned_at` is null or `< clock`.
     - `crm_notify(owner,'account_inactivity_warning',{name, date: release date}, 'account', id, 'pool_warn:<acct>:<owner>:<epoch(clock)>')`.
     - Set `warned_at` and `warned_owner_id`.
  2. **Release.** `clock <= now - release`. Inside `crm_automation_begin({kind:'account_pool_release', months, triggered_by})`:
     - set `owner_id=null`, `pooled_at=p_now`, `pool_former_owner_id`, `pool_reason='inactivity'`, `pool_last_activity_at=clock`;
     - insert the lock (skipped when `lock_months=0`);
     - notify the former owner with `account_released` (dedupe `pool_rel:<acct>:<epoch(pooled_at)>`), plus the manager when `notify_manager_on_release`.
     - The audit row is `owner_change` by "Automation" with context.
  3. **Expire requests.** Pending requests whose lock has expired or been lifted, or whose account is no longer pooled, become `expired`.
- Grants: `revoke all … from public, anon, authenticated` and `grant execute … to service_role`.

Migration `supabase/migrations/20261214000400_crm_account_pool_cron.sql`:
- the pg_cron schedule `crm-account-pool-run` at `'15 2 * * *'`;
- the same guarded pattern as `20261128000100`.

## Tasks
| # | Task | Agent | Files | parallel |
|---|------|-------|-------|----------|
| 0 | **Contracts first**: <br>• `account_pool` module in `CRM_MODULES`, `BUILTIN_MATRIX` and the permissions test (assert against the new migration's `$json$`) <br>• new notification kinds plus the kinds map <br>• zod schemas and types for settings, claim, assign, request, decide and cancel <br>• the error-code map (`not_in_pool`, `reclaim_locked`, `request_pending`, `rate_limited`) <br>• `en` notification keys <br>• AGENTS.md Project-map row "Account pool" | builder-crm-data | `src/lib/crm/types.ts`, `src/lib/crm/permissions/defaults.ts`, `src/lib/crm/permissions/__tests__/permissions.test.ts`, `src/lib/crm/notifications/kinds.ts`, `src/lib/crm/notifications/__tests__/notifications.test.ts`, `src/lib/crm/account-pool/{schemas,types,errors}.ts` (new), `messages/en/notifications.json`, `AGENTS.md` | no (first) |
| 1 | **Database and server**: <br>• both migrations <br>• PGlite engine test (all migrations, applied twice) <br>• settings API <br>• service runner plus wiring into the cron and "Run now" routes <br>• `nav-counts.poolRequestsPending` (pending requests the caller can decide) <br>• RLS tests <br>• `docs/SUPABASE.md` (new job, "Automation" release actor, the `active_since` go-live note) | builder-crm-data | `supabase/migrations/20261214000300_crm_account_pool.sql`, `supabase/migrations/20261214000400_crm_account_pool_cron.sql`, `src/lib/crm/server/admin-only/account-pool-run.ts` (new), `src/app/api/crm/automation/cron/route.ts`, `src/app/api/crm/automation/run/route.ts`, `src/app/api/crm/automation/account-pool/route.ts` (new, GET `automation.view` / PATCH `automation.edit`), `src/app/api/crm/nav-counts/route.ts`, `src/lib/crm/server/__tests__/account-pool-engine.test.ts` (new), `tests/rls/account-pool.test.ts` (new), `docs/SUPABASE.md` | no (after 0) |
| 2 | **Pool object work**: <br>• pure `clock.ts` mirroring the SQL clock and dates, with vitest <br>• pool repository (user-scoped client) <br>• routes: GET pool list `account_pool.view`; POST claim `account_pool.create`; POST assign `account_pool.edit`; GET/POST requests `account_pool.view`/`create`; POST decide `account_pool.edit`; POST cancel `account_pool.create` <br>• each route: `crmGuard` → zod → RPC → `dbErrorResponse` <br>• `/accounts/pool` page with `?tab=available\|requests` (DataTable, responsive from 375px, claim confirm, request drawer with reason, approve/reject dialog with note, assign user picker) <br>• account record: "Last activity" and "Returns to pool on" (virtual, read from `crm_account_inactivity`) <br>• banners for warning, pooled and locked states; Claim / Request reclaim actions on pooled records <br>• main `/accounts` list excludes pooled rows (`pooled_at is null`) <br>• owner display shows "Account pool" when the owner is null | builder-crm-objects | `src/lib/crm/account-pool/{clock,repository}.ts` (new), `src/lib/crm/account-pool/__tests__/clock.test.ts` (new), `src/lib/crm/objects/account.ts`, `src/lib/crm/repositories/{object-repository,virtual-fields}.ts`, `src/app/api/crm/accounts/pool/route.ts`, `src/app/api/crm/accounts/pool/requests/route.ts`, `src/app/api/crm/accounts/pool/requests/[id]/{decide,cancel}/route.ts`, `src/app/api/crm/accounts/[id]/{claim,assign}/route.ts` (all new), `src/app/(crm)/accounts/pool/page.tsx` (new), `src/app/(crm)/accounts/[id]/page.tsx`, `src/components/crm/account-pool/*` (new: `AccountPoolPage`, `PoolTable`, `RequestsTable`, `ClaimDialog`, `ReclaimRequestDrawer`, `DecideDialog`, `AssignDialog`, `AccountPoolBanner`), `src/components/crm/record/RecordView.tsx` (owner fallback only), `messages/en/accountPool.json` (new), `messages/en/index.ts` | yes (with 3, after 0) |
| 3 | **Shell and settings UI**: <br>• `/automation` "Account pool" tab: enable toggle, warn/release/lock months with validation warn < release, `active_since` date with hint, notify-manager toggle, read-only "what counts as activity" text <br>• Runs tab shows the three new counts <br>• nav child "Account pool" under Accounts (`module:'account_pool'`, `badge:'poolRequestsPending'`) and the `NavBadgeKey` addition <br>• Setup access-matrix label for `account_pool` <br>• e2e smoke | builder-crm-ui | `src/components/crm/automation/AutomationPage.tsx`, `src/components/crm/automation/AccountPoolTab.tsx` (new), `src/components/crm/automation/RunsTab.tsx`, `src/app/(crm)/automation/page.tsx`, `src/lib/crm/navigation.ts`, `messages/en/{automation,nav,setup}.json`, `e2e/account-pool.spec.ts` (new) | yes (with 2, after 0; e2e after 1 and 2) |
| 4 | Mirror the new and changed keys into pt-BR, es and zh-CN, and register the `accountPool` namespace in the other locales' `index.ts` | i18n | `messages/{pt-BR,es,zh-CN}/*.json`, `messages/{pt-BR,es,zh-CN}/index.ts` | no (after 1–3) |
| 5 | Review plus **security review**, which is mandatory because the work touches `supabase/`, `src/app/api/**`, RLS and definer RPCs. Max 2 fix loops. | reviewer, security-reviewer | — | no (last) |

Notes on ownership:
- Task 2 touches `src/app/api/crm/accounts/**` and `src/app/(crm)/accounts/**`, which the map gives to builder-crm-objects. It uses `src/lib/crm/account-pool/{clock,repository}.ts` and data owns the rest of that folder; the AGENTS.md row added in task 0 records this split.
- `src/lib/crm/types.ts` and `kinds.ts` follow the automation precedent: data owns the contracts.
- If the ESLint/area check objects to task 2 editing `messages/en/index.ts`, the orchestrator pre-registers the namespace before tasks 2 and 3 start.

## i18n
New or changed keys in `messages/en/`:
- **New namespace `accountPool`:**
  - `accountPool.title`, `accountPool.description`
  - `accountPool.tabs.available`, `accountPool.tabs.requests`
  - `accountPool.columns.name`, `accountPool.columns.country`, `accountPool.columns.entities`, `accountPool.columns.segment`, `accountPool.columns.formerOwner`, `accountPool.columns.pooledAt`, `accountPool.columns.lastActivity`, `accountPool.columns.requester`, `accountPool.columns.reason`, `accountPool.columns.status`, `accountPool.columns.requestedAt`
  - `accountPool.empty.available`, `accountPool.empty.requests`
  - `accountPool.actions.claim`, `accountPool.actions.requestReclaim`, `accountPool.actions.assign`, `accountPool.actions.approve`, `accountPool.actions.reject`, `accountPool.actions.cancelRequest`
  - `accountPool.claim.confirmTitle`, `accountPool.claim.confirmBody` (`{name}`), `accountPool.claim.transferNote`, `accountPool.claim.success` (`{name}`)
  - `accountPool.request.title`, `accountPool.request.reasonLabel`, `accountPool.request.reasonPlaceholder`, `accountPool.request.submitted`
  - `accountPool.request.status.pending`, `accountPool.request.status.approved`, `accountPool.request.status.rejected`, `accountPool.request.status.cancelled`, `accountPool.request.status.expired`
  - `accountPool.decide.title`, `accountPool.decide.noteLabel`, `accountPool.decide.approved` (`{name}`), `accountPool.decide.rejected` (`{name}`)
  - `accountPool.assign.title`, `accountPool.assign.userLabel`, `accountPool.assign.success` (`{name}`, `{user}`)
  - `accountPool.banner.warning` (`{date}`), `accountPool.banner.pooled` (`{date}`), `accountPool.banner.locked` (`{date}`)
  - `accountPool.record.lastActivity`, `accountPool.record.releaseOn`, `accountPool.record.poolOwner`
  - `accountPool.errors.notInPool`, `accountPool.errors.reclaimLocked` (`{date}`), `accountPool.errors.requestPending`, `accountPool.errors.notAllowed`, `accountPool.errors.rateLimited`
- **`automation`:**
  - `automation.tabs.accountPool`
  - `automation.accountPool.title`, `automation.accountPool.description`, `automation.accountPool.enabled`, `automation.accountPool.warnAfterMonths`, `automation.accountPool.releaseAfterMonths`, `automation.accountPool.lockMonths`, `automation.accountPool.activeSince`, `automation.accountPool.activeSinceHint`, `automation.accountPool.notifyManager`, `automation.accountPool.activityDefinition`, `automation.accountPool.validation.warnBeforeRelease`, `automation.accountPool.saved`
  - `automation.runs.counts.poolWarned`, `automation.runs.counts.poolReleased`, `automation.runs.counts.poolRequestsExpired` (match the existing counts key path in `automation.json`)
- **`notifications`:**
  - `notifications.kinds.account_inactivity_warning.title`, `notifications.kinds.account_inactivity_warning.body` (`{name}`, `{date}`)
  - `notifications.kinds.account_released.title`, `notifications.kinds.account_released.body` (`{name}`, `{months}`)
  - `notifications.kinds.account_reclaim_requested.title`, `notifications.kinds.account_reclaim_requested.body` (`{name}`, `{requester}`)
  - `notifications.kinds.account_reclaim_decided.title`, `notifications.kinds.account_reclaim_decided.body` (`{name}`, ICU `select` on `{decision}`)
- **`nav`:** `nav.accountPool`
- **`setup`:** the access-matrix module label for `account_pool`, at the existing module-label path in `setup.json`, e.g. `setup.access.modules.account_pool`.

## Acceptance criteria
- [ ] **Permissions:** the migration adds `account_pool` for all four system roles, and the assertion raises if a cell is missing. `BUILTIN_MATRIX` equals the `$json$` block (vitest).
- [ ] **Activity stamping (PGlite):**
  - a done call on a contact of account A moves `A.last_activity_at` forward;
  - an outbound email on an opportunity of A moves it forward;
  - an inbound email, an open task, an automated task, and an edit to A's own fields do **not**;
  - a backdated activity never moves it backwards.
- [ ] **Clock:** `clock.ts` and the SQL agree on `greatest(last_activity_at, owner_since, active_since)` and on the warn/release dates for month-end edge cases, e.g. a 31 Jan clock plus 1 month (vitest plus PGlite with the same fixtures).
- [ ] **Warning (PGlite):** with `enabled=true`, warn=5 and release=6, an account whose clock is 5 months + 1 day old gets exactly one `account_inactivity_warning` for its owner. A second run creates none. New activity followed by another 5 months re-arms the warning.
- [ ] **Release (PGlite):** at 6 months + 1 day:
  - `owner_id` is null and `pooled_at` is set;
  - one lock row exists with `locked_until = pooled_at + 6 months`;
  - the former owner gets `account_released`;
  - the audit row is `owner_change` by actor_name `'Automation'` with null actor_id and context kind `account_pool_release`;
  - running again changes nothing;
  - `enabled=false` releases nothing and records a `skipped` run.
- [ ] **Go-live safety:** enabling the policy on a DB with 2-year-old dormant accounts releases nothing in the first run (`active_since = now`).
- [ ] **Pool visibility (RLS):**
  - a rep (own scope) with `account_pool.view` sees pooled accounts but cannot update them directly (0 rows / 42501);
  - read_only can view but cannot claim;
  - a user without `account_pool.view` does not see pooled accounts;
  - the main `/accounts` list excludes pooled rows.
- [ ] **Claim:**
  - rep B claims a pooled account and becomes owner;
  - the former owner's contacts and open opportunities on it move to B, closed opportunities stay;
  - `owner_since` resets;
  - a concurrent second claim gets `not_in_pool`.
- [ ] **Lock:**
  - the former owner's claim fails with `reclaim_locked` while `locked_until > now`;
  - B cannot transfer the account back to the former owner through change-owner during the lock (trigger raises);
  - after `locked_until` the former owner can claim normally.
- [ ] **Approval flow:**
  - the former owner submits a reclaim request with a reason, and their team manager gets `account_reclaim_requested`;
  - a duplicate pending request fails;
  - the manager approves: the account goes to the requester, the lock is lifted, and the requester gets `account_reclaim_decided`;
  - reject leaves it pooled;
  - a rep cannot decide, a manager of another team (team scope) cannot decide, and the requester cannot decide their own request;
  - a request on an account claimed meanwhile becomes `expired`.
- [ ] **Management assign:** a manager assigns a pooled account to any visible eligible user, including a locked former owner, which lifts the lock. Assigning to an inactive or non-writing user fails.
- [ ] **Security of definer functions:** `crm_run_account_pool`, `crm_account_pool_assign_internal` and `crm_account_touch` are not executable by `authenticated`. `crm.pool_override` cannot be set by a client to bypass the lock: the test sets the GUC through `set_config` in a client session and the guard still raises.
- [ ] **API:** every new route calls `crmGuard` with the module/action from Task 2 and validates with zod (400 on bad input). Errors map to `accountPool.errors.*`.
- [ ] **UI:**
  - `/accounts/pool` lists pooled accounts and supports claim, request, approve/reject and assign at 1280px and 375px;
  - the account record shows Last activity, "Returns to pool on", and the warning, pooled and locked banners;
  - the nav badge shows pending decidable requests;
  - the `/automation` Account pool tab saves settings and rejects warn ≥ release.
- [ ] **e2e:** an admin enables the policy; a seeded pooled account (via service role) is claimed by a rep; the former owner sees the locked banner and submits a request; a manager approves it from `/accounts/pool?tab=requests`; the bell shows the decision; the flow is repeated at 375px.
- [ ] **Run history:** `crm_automation_runs` shows `poolWarned`, `poolReleased` and `poolRequestsExpired` in the Runs tab.
- [ ] lint + i18n:check + test + build + test:e2e + test:rls pass.

## Risks / notes
- **Auth, RLS and secrets (security-reviewer mandatory):**
  - `crm_accounts.owner_id` becomes nullable and the account SELECT policy gains a pooled branch;
  - five new definer RPCs and a runner; a new GUC bypass (`crm.pool_override`);
  - an owner-change guard trigger and a redefined `crm_audit_logs_select` (copy verbatim, add only the new branches);
  - new `/api/crm/accounts/**` and `/api/crm/automation/account-pool` routes;
  - the runner uses the service role only in `src/lib/crm/server/admin-only/account-pool-run.ts`;
  - the cron route keeps `CRON_SECRET` via `isCronAuthorized`;
  - no new env vars.
- **Null-owner blast radius.** Code that assumes `owner_id` is non-null must handle the pooled case. Builders must grep `owner_id` in their area. Known spots:
  - `RecordView` owner display;
  - list owner column and filters;
  - reports grouping by owner (label "Account pool");
  - search results;
  - XBB import and Atlas account upserts (service role: must not overwrite `pooled_at`; builder-crm-data checks both paths);
  - `crm_can_see_record('account', pooled)` stays false, so no new contacts, opportunities or activities can be attached to a pooled account until it is claimed. This is intended.
- **Pooled accounts cannot be soft-deleted or edited** through the normal paths, not even by admins, because the update policy requires `crm_can_see(owner)`. Admins assign first. This is documented.
- **Contact and opportunity transfer on claim** writes rows the claimer cannot see beforehand, inside a definer function. It is limited to the former owner's rows on that account and to open opportunities, and it is audited.
- **Mass release on go-live** is prevented by `enabled=false` by default and the `active_since` floor. The admin decides when to switch the policy on. Confirm this with the requesters (decision 2).
- **Gaming.** Logging trivial notes keeps an account. Accepted for v1. Possible follow-up: count only calls, meetings and emails.
- **"Month" semantics.** Calendar months via `make_interval(months => n)`, mirrored in `clock.ts`. Month-end dates are covered by tests.
- **Email warning is not in v1:** there is no system mailer, consistent with automation decision 1. Follow-up: a system SMTP sender in `admin-only`, gated by a settings flag.
- **`/approvals` stays a planned module.** The reclaim flow is purpose-built. When the generic approvals engine ships, migrate `crm_account_claim_requests` into it.
- **Notification volume** is bounded by dedupe keys (one warning per owner per inactivity episode) and the 500-per-section cap. With more than 500 eligible accounts, the backlog drains over several daily runs.
- Next.js: no new framework APIs. Builders still check `node_modules/next/dist/docs/` for route handler and `searchParams` conventions before writing `/accounts/pool`.
