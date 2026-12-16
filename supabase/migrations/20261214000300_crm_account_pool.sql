-- Account inactivity pool: last-activity tracking per account, a shared pool
-- (owner_id null + pooled_at), a reclaim lock for the former owner, a reclaim
-- request flow decided by management, and a daily runner that warns and releases.
--
-- Attribution: the release runs between crm_automation_begin/end (audit actor
-- 'Automation'); claim, assign and decide run as the calling user.
-- Lock lifting always happens before the owner change in the same transaction,
-- so no GUC override exists: crm_accounts_reclaim_guard has no bypass.
--
-- Idempotent; no begin/commit. Shared trigger bodies (20261128000000) are not
-- redefined. Order: permissions, schema, tables, policies, helpers, triggers, RPCs, runner.

set local lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- Module permission (assertion raises when a system role lacks the cell)
-- ---------------------------------------------------------------------------
update public.crm_access_control
set matrix = public.crm_add_module_permissions(matrix, 'account_pool', $json$
{
  "super_admin": "full",
  "sales_manager": ["view", "create", "edit"],
  "sales_rep": ["view", "create"],
  "read_only": ["view"]
}
$json$::jsonb)
where id;

do $$
begin
  if not exists (select 1 from public.crm_access_control where id) then
    raise exception 'crm_access_control has no matrix row; account_pool permission not applied';
  end if;
  if exists (
    select 1
    from public.crm_roles r
    cross join public.crm_access_control ac
    where ac.id and r.system
      and r.id in ('super_admin', 'sales_manager', 'sales_rep', 'read_only')
      and (ac.matrix ? r.id or r.id = 'super_admin')
      and not coalesce((ac.matrix -> r.id) ? 'account_pool', false)
  ) then
    raise exception 'account_pool permission missing for a system role';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Accounts: nullable owner (the pool) and pool columns
-- ---------------------------------------------------------------------------
alter table public.crm_accounts alter column owner_id drop not null;
alter table public.crm_accounts add column if not exists pooled_at timestamptz;
alter table public.crm_accounts add column if not exists pool_former_owner_id uuid
  references public.crm_users (id) on delete set null;
alter table public.crm_accounts add column if not exists pool_reason text;
alter table public.crm_accounts add column if not exists pool_last_activity_at timestamptz;

do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.crm_accounts'::regclass
                 and conname = 'crm_accounts_pool_reason_check') then
    alter table public.crm_accounts add constraint crm_accounts_pool_reason_check
      check (pool_reason is null or pool_reason in ('inactivity', 'manual'));
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.crm_accounts'::regclass
                 and conname = 'crm_accounts_pool_owner_check') then
    alter table public.crm_accounts add constraint crm_accounts_pool_owner_check
      check ((owner_id is null) = (pooled_at is not null));
  end if;
end;
$$;

create index if not exists crm_accounts_pooled_idx
  on public.crm_accounts (pooled_at desc) where pooled_at is not null and deleted_at is null;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
-- Tracking only: no meta/audit triggers (no audit noise on every activity).
create table if not exists public.crm_account_inactivity (
  account_id uuid primary key references public.crm_accounts (id) on delete cascade,
  last_activity_at timestamptz not null,
  owner_since timestamptz not null,
  warned_at timestamptz,
  warned_owner_id uuid references public.crm_users (id) on delete set null
);
alter table public.crm_account_inactivity enable row level security;

-- System table (no standard columns), like crm_assignment_cursors.
create table if not exists public.crm_account_reclaim_locks (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.crm_accounts (id) on delete cascade,
  user_id uuid not null references public.crm_users (id) on delete cascade,
  released_at timestamptz not null default now(),
  locked_until timestamptz not null,
  lifted_at timestamptz,
  lifted_by uuid references public.crm_users (id) on delete set null,
  request_id uuid
);
alter table public.crm_account_reclaim_locks enable row level security;
create index if not exists crm_account_reclaim_locks_active_idx
  on public.crm_account_reclaim_locks (account_id, user_id) where lifted_at is null;

create table if not exists public.crm_account_claim_requests (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.crm_accounts (id) on delete cascade,
  lock_id uuid references public.crm_account_reclaim_locks (id) on delete set null,
  reason text not null check (length(trim(reason)) between 1 and 1000),
  status text not null default 'pending'
    check (status in ('pending', 'approved', 'rejected', 'cancelled', 'expired')),
  decided_by uuid references public.crm_users (id) on delete set null,
  decided_at timestamptz,
  decision_note text check (decision_note is null or length(decision_note) <= 1000),
  owner_id uuid not null default auth.uid() references public.crm_users (id) on delete cascade,
  created_by uuid references public.crm_users (id) on delete set null,
  updated_by uuid references public.crm_users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  deleted_by uuid references public.crm_users (id) on delete set null
);
alter table public.crm_account_claim_requests enable row level security;
create unique index if not exists crm_account_claim_requests_pending_uq
  on public.crm_account_claim_requests (account_id, owner_id) where status = 'pending';
create index if not exists crm_account_claim_requests_status_idx
  on public.crm_account_claim_requests (status, created_at desc);

do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.crm_account_reclaim_locks'::regclass
                 and conname = 'crm_account_reclaim_locks_request_fk') then
    alter table public.crm_account_reclaim_locks add constraint crm_account_reclaim_locks_request_fk
      foreign key (request_id) references public.crm_account_claim_requests (id) on delete set null;
  end if;
end;
$$;

-- Single row. Disabled by default; active_since floors the clock so enabling the
-- policy never releases historical dormant accounts on day one.
create table if not exists public.crm_account_pool_settings (
  id boolean primary key default true check (id),
  enabled boolean not null default false,
  warn_after_months integer not null default 5 check (warn_after_months between 1 and 35),
  release_after_months integer not null default 6 check (release_after_months between 2 and 36),
  lock_months integer not null default 6 check (lock_months between 0 and 36),
  notify_manager_on_release boolean not null default false,
  active_since timestamptz,
  owner_id uuid default auth.uid() references public.crm_users (id) on delete set null,
  created_by uuid references public.crm_users (id) on delete set null,
  updated_by uuid references public.crm_users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  deleted_by uuid references public.crm_users (id) on delete set null,
  constraint crm_account_pool_settings_order check (warn_after_months < release_after_months)
);
alter table public.crm_account_pool_settings enable row level security;
insert into public.crm_account_pool_settings (id) values (true) on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- Notification kinds: keep whatever the CHECK already allows (other modules
-- add kinds too) and add ours.
-- ---------------------------------------------------------------------------
do $$
declare
  v_name text;
  v_def text;
  v_kinds text[] := array['sla_escalation', 'stalled_deal', 'overdue_task', 'task_assigned', 'lead_assigned'];
  v_all text[];
  v_parsed text[];
begin
  for v_name, v_def in
    select c.conname, pg_get_constraintdef(c.oid)
    from pg_constraint c
    where c.conrelid = 'public.crm_notifications'::regclass and c.contype = 'c'
      and pg_get_constraintdef(c.oid) like '%kind%' and pg_get_constraintdef(c.oid) like '%task_assigned%'
  loop
    -- The definition is either kind IN ('a'::text, ...), ARRAY[...] or = ANY ('{a,b}'::text[]):
    -- take every identifier-like token and drop the SQL words.
    v_parsed := coalesce((
      select array_agg(distinct m[1]) from regexp_matches(v_def, '([a-z][a-z_]*)', 'g') m
      where m[1] not in ('check', 'kind', 'in', 'any', 'array', 'text')), '{}');
    if cardinality(v_parsed) < 5 then
      raise exception 'crm_notifications kind check could not be parsed: %', v_def;
    end if;
    v_kinds := v_kinds || v_parsed;
    execute format('alter table public.crm_notifications drop constraint %I', v_name);
  end loop;
  select array_agg(distinct k order by k) into v_all
  from unnest(v_kinds || array['account_inactivity_warning', 'account_released',
                               'account_reclaim_requested', 'account_reclaim_decided']) k;
  execute format(
    'alter table public.crm_notifications add constraint crm_notifications_kind_check check (kind = any (%L::text[]))',
    v_all);
  -- Nothing may be dropped: every kind we collected must be in the rebuilt constraint.
  select pg_get_constraintdef(c.oid) into v_def
  from pg_constraint c
  where c.conrelid = 'public.crm_notifications'::regclass and c.conname = 'crm_notifications_kind_check';
  if exists (select 1 from unnest(v_all) k where position(k in v_def) = 0) then
    raise exception 'crm_notifications_kind_check lost kinds: %', v_def;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants and RLS
-- ---------------------------------------------------------------------------
revoke all on public.crm_account_inactivity, public.crm_account_reclaim_locks,
  public.crm_account_claim_requests, public.crm_account_pool_settings from anon, authenticated;
grant select on public.crm_account_inactivity, public.crm_account_reclaim_locks,
  public.crm_account_claim_requests, public.crm_account_pool_settings to authenticated;
grant update (enabled, warn_after_months, release_after_months, lock_months,
  notify_manager_on_release, active_since) on public.crm_account_pool_settings to authenticated;
grant all on public.crm_account_inactivity, public.crm_account_reclaim_locks,
  public.crm_account_claim_requests, public.crm_account_pool_settings to service_role;

drop policy if exists crm_account_inactivity_select on public.crm_account_inactivity;
create policy crm_account_inactivity_select on public.crm_account_inactivity
  for select to authenticated
  using (public.crm_can_see_record('account', account_id));

drop policy if exists crm_account_reclaim_locks_select on public.crm_account_reclaim_locks;
create policy crm_account_reclaim_locks_select on public.crm_account_reclaim_locks
  for select to authenticated
  using (
    user_id = (select auth.uid())
    or ((select public.crm_has_permission('account_pool', 'edit')) and public.crm_can_see(user_id))
  );

drop policy if exists crm_account_claim_requests_select on public.crm_account_claim_requests;
create policy crm_account_claim_requests_select on public.crm_account_claim_requests
  for select to authenticated
  using (
    deleted_at is null
    and (
      owner_id = (select auth.uid())
      or ((select public.crm_has_permission('account_pool', 'edit')) and public.crm_can_see(owner_id))
    )
  );

drop policy if exists crm_account_pool_settings_select on public.crm_account_pool_settings;
create policy crm_account_pool_settings_select on public.crm_account_pool_settings
  for select to authenticated
  using (
    (select public.crm_has_permission('automation', 'view'))
    or (select public.crm_has_permission('account_pool', 'view'))
  );
drop policy if exists crm_account_pool_settings_update on public.crm_account_pool_settings;
create policy crm_account_pool_settings_update on public.crm_account_pool_settings
  for update to authenticated
  using ((select public.crm_has_permission('automation', 'edit')) and (select public.crm_can_write()))
  with check ((select public.crm_has_permission('automation', 'edit')) and (select public.crm_can_write()));

-- Copy of 20261116000400 with the pooled branch. Insert/update/delete unchanged.
drop policy if exists crm_accounts_select on public.crm_accounts;
create policy crm_accounts_select on public.crm_accounts
  for select to authenticated
  using (
    (public.crm_can_see(owner_id) and (deleted_at is null or (select public.crm_is_admin())))
    or (owner_id is null and pooled_at is not null and deleted_at is null
        and (select public.crm_has_permission('account_pool', 'view')))
  );

-- Copy of 20261214000200 (itself a copy of 20261128000000) with two extra branches.
drop policy if exists crm_audit_logs_select on public.crm_audit_logs;
create policy crm_audit_logs_select on public.crm_audit_logs
  for select to authenticated
  using (
    (select public.crm_is_admin())
    or (
      (select public.crm_has_permission('audit_logs', 'view'))
      and case object
        when 'setup_stage' then (select public.crm_has_permission('setup_pipeline', 'view'))
        when 'picklist' then (select public.crm_has_permission('setup_picklists', 'view'))
        when 'entity' then (select public.crm_has_permission('setup_companies', 'view'))
        when 'role' then (select public.crm_has_permission('setup_roles', 'view'))
        when 'team' then (select public.crm_has_permission('setup_roles', 'view'))
        when 'user' then (select public.crm_has_permission('setup_users', 'view'))
        when 'access_control' then (select public.crm_has_permission('setup_access', 'view'))
        when 'settings' then (select public.crm_has_permission('setup_lead_assignment', 'view'))
        when 'assignment_rule' then (select public.crm_has_permission('automation', 'view'))
        when 'stage_task' then (select public.crm_has_permission('automation', 'view'))
        when 'alert_rule' then (select public.crm_has_permission('automation', 'view'))
        when 'campaign' then (select public.crm_has_permission('campaigns', 'view'))
        when 'email_suppression' then (select public.crm_has_permission('campaigns', 'view'))
        when 'account_claim_request' then owner_id = (select auth.uid())
          or ((select public.crm_has_permission('account_pool', 'edit')) and public.crm_can_see(owner_id))
        when 'account_pool_settings' then (select public.crm_has_permission('automation', 'view'))
        when 'activity' then record_id is not null and exists (
          select 1 from public.crm_activities a where a.id = crm_audit_logs.record_id
        )
        else record_id is not null and public.crm_can_see_record(object, record_id)
      end
    )
  );

-- ---------------------------------------------------------------------------
-- Meta + audit triggers on the new standard-column tables
-- ---------------------------------------------------------------------------
drop trigger if exists trg_crm_account_claim_requests_meta on public.crm_account_claim_requests;
create trigger trg_crm_account_claim_requests_meta
before insert or update on public.crm_account_claim_requests
for each row execute function public.crm_set_record_meta();
drop trigger if exists trg_crm_account_claim_requests_audit on public.crm_account_claim_requests;
create trigger trg_crm_account_claim_requests_audit
after insert or update or delete on public.crm_account_claim_requests
for each row execute function public.crm_audit_trigger('account_claim_request');

drop trigger if exists trg_crm_account_pool_settings_meta on public.crm_account_pool_settings;
create trigger trg_crm_account_pool_settings_meta
before insert or update on public.crm_account_pool_settings
for each row execute function public.crm_set_record_meta();
drop trigger if exists trg_crm_account_pool_settings_audit on public.crm_account_pool_settings;
create trigger trg_crm_account_pool_settings_audit
after insert or update or delete on public.crm_account_pool_settings
for each row execute function public.crm_audit_trigger('account_pool_settings');

-- Enabling the policy stamps active_since (the go-live floor of the clock).
create or replace function public.crm_account_pool_settings_active()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if NEW.enabled and NEW.active_since is null then
    NEW.active_since := now();
  end if;
  return NEW;
end;
$$;
revoke all on function public.crm_account_pool_settings_active() from public, anon, authenticated;
drop trigger if exists trg_crm_account_pool_settings_active on public.crm_account_pool_settings;
create trigger trg_crm_account_pool_settings_active
before insert or update on public.crm_account_pool_settings
for each row execute function public.crm_account_pool_settings_active();

-- ---------------------------------------------------------------------------
-- Activity helpers (mirrored by src/lib/crm/account-pool/clock.ts)
-- ---------------------------------------------------------------------------
-- A non-automated, non-inbound activity counts when it is logged as anything
-- but a task, or when it is done (any type).
create or replace function public.crm_activity_counts(p_type text, p_status text, p_meta jsonb)
returns boolean
language sql
immutable
set search_path = public, pg_temp
as $$
  select not coalesce(p_meta ? 'automation', false)
     and not (p_type = 'email' and coalesce(p_meta ->> 'direction', 'outbound') = 'inbound')
     and (p_status = 'done' or p_type <> 'task');
$$;

-- Accounts an activity belongs to: the account itself, a contact's or an
-- opportunity's account, and the related contact's account.
create or replace function public.crm_activity_accounts(p_what_object text, p_what_id uuid, p_who uuid)
returns setof uuid
language sql
stable
set search_path = public, pg_temp
as $$
  select distinct t.a from (
    select case when p_what_object = 'account' then p_what_id end as a
    union all
    select c.account_id from public.crm_contacts c where p_what_object = 'contact' and c.id = p_what_id
    union all
    select o.account_id from public.crm_opportunities o where p_what_object = 'opportunity' and o.id = p_what_id
    union all
    select c.account_id from public.crm_contacts c where c.id = p_who
  ) t where t.a is not null;
$$;
revoke all on function public.crm_activity_counts(text, text, jsonb) from public, anon, authenticated;
revoke all on function public.crm_activity_accounts(text, uuid, uuid) from public, anon, authenticated;

-- Moves last_activity_at forward only, on live non-pooled accounts.
create or replace function public.crm_account_touch(p_account uuid, p_at timestamptz)
returns void
language sql
volatile
security definer
set search_path = public, pg_temp
as $$
  update public.crm_account_inactivity i
  set last_activity_at = least(p_at, now())
  from public.crm_accounts a
  where i.account_id = p_account and a.id = i.account_id
    and a.pooled_at is null and a.deleted_at is null
    and i.last_activity_at < least(p_at, now());
$$;
revoke all on function public.crm_account_touch(uuid, timestamptz) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Backfill (once per account): activity sources of the design plus created_at;
-- owner_since from the last owner_change audit row.
-- ---------------------------------------------------------------------------
insert into public.crm_account_inactivity (account_id, last_activity_at, owner_since)
select a.id,
  greatest(a.created_at,
    coalesce(act.ts, a.created_at), coalesce(opp.ts, a.created_at), coalesce(con.ts, a.created_at)),
  coalesce((select max(l.created_at) from public.crm_audit_logs l
            where l.object = 'account' and l.record_id = a.id and l.action = 'owner_change'),
           a.created_at)
from public.crm_accounts a
left join (
  select s.account_id, max(s.ts) as ts from (
    select acc as account_id, least(coalesce(x.completed_at, x.created_at), now()) as ts
    from public.crm_activities x
    cross join lateral public.crm_activity_accounts(x.what_object, x.what_id, x.who_contact_id) acc
    where x.deleted_at is null and public.crm_activity_counts(x.type, x.status, x.meta)
  ) s group by s.account_id
) act on act.account_id = a.id
left join (
  select s.account_id, max(s.ts) as ts from (
    select o.account_id, o.created_at as ts from public.crm_opportunities o
    where o.deleted_at is null and o.account_id is not null
    union all
    select o.account_id, l.created_at
    from public.crm_audit_logs l
    join public.crm_opportunities o on o.id = l.record_id
    where l.object = 'opportunity' and l.action in ('stage_change', 'update')
      and l.actor_name <> 'Automation' and o.account_id is not null
      and l.diff ?| array['stage_id', 'amount', 'close_date', 'next_step']
  ) s group by s.account_id
) opp on opp.account_id = a.id
left join (
  select c.account_id, max(c.created_at) as ts from public.crm_contacts c
  where c.deleted_at is null and c.account_id is not null group by c.account_id
) con on con.account_id = a.id
where a.pooled_at is null
on conflict (account_id) do nothing;

-- ---------------------------------------------------------------------------
-- Triggers on accounts
-- ---------------------------------------------------------------------------
create or replace function public.crm_account_inactivity_init()
returns trigger
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
begin
  insert into public.crm_account_inactivity (account_id, last_activity_at, owner_since)
  values (NEW.id, least(NEW.created_at, now()), now())
  on conflict (account_id) do nothing;
  return null;
end;
$$;
revoke all on function public.crm_account_inactivity_init() from public, anon, authenticated;
drop trigger if exists trg_crm_accounts_inactivity_init on public.crm_accounts;
create trigger trg_crm_accounts_inactivity_init
after insert on public.crm_accounts
for each row execute function public.crm_account_inactivity_init();

-- A new owner always gets a full period (and a fresh warning).
create or replace function public.crm_account_owner_changed()
returns trigger
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
begin
  insert into public.crm_account_inactivity (account_id, last_activity_at, owner_since)
  values (NEW.id, least(NEW.created_at, now()), now())
  on conflict (account_id) do update
  set owner_since = now(), warned_at = null, warned_owner_id = null;
  return null;
end;
$$;
revoke all on function public.crm_account_owner_changed() from public, anon, authenticated;
drop trigger if exists trg_crm_accounts_owner_changed on public.crm_accounts;
create trigger trg_crm_accounts_owner_changed
after update of owner_id on public.crm_accounts
for each row
when (NEW.owner_id is not null and NEW.owner_id is distinct from OLD.owner_id)
execute function public.crm_account_owner_changed();

-- The former owner cannot receive the account during the lock. Definer: it must
-- read locks the acting user cannot see. No bypass; the RPCs lift the lock first.
create or replace function public.crm_accounts_reclaim_guard()
returns trigger
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if exists (
    select 1 from public.crm_account_reclaim_locks l
    where l.account_id = NEW.id and l.user_id = NEW.owner_id
      and l.lifted_at is null and l.locked_until > now()
  ) then
    raise exception 'reclaim_locked' using errcode = 'P0001';
  end if;
  return NEW;
end;
$$;
revoke all on function public.crm_accounts_reclaim_guard() from public, anon, authenticated;
drop trigger if exists trg_crm_accounts_reclaim_guard on public.crm_accounts;
create trigger trg_crm_accounts_reclaim_guard
before update of owner_id on public.crm_accounts
for each row
when (NEW.owner_id is not null and NEW.owner_id is distinct from OLD.owner_id)
execute function public.crm_accounts_reclaim_guard();

-- Pool columns are written only by the definer RPCs, the runner and the service role.
create or replace function public.crm_accounts_pool_guard()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if current_user = 'authenticated' then
    if TG_OP = 'INSERT' then
      NEW.pooled_at := null;
      NEW.pool_former_owner_id := null;
      NEW.pool_reason := null;
      NEW.pool_last_activity_at := null;
    else
      NEW.pooled_at := OLD.pooled_at;
      NEW.pool_former_owner_id := OLD.pool_former_owner_id;
      NEW.pool_reason := OLD.pool_reason;
      NEW.pool_last_activity_at := OLD.pool_last_activity_at;
    end if;
  end if;
  return NEW;
end;
$$;
revoke all on function public.crm_accounts_pool_guard() from public, anon, authenticated;
drop trigger if exists trg_crm_accounts_pool_guard on public.crm_accounts;
create trigger trg_crm_accounts_pool_guard
before insert or update on public.crm_accounts
for each row execute function public.crm_accounts_pool_guard();

-- ---------------------------------------------------------------------------
-- Activity stamping triggers
-- ---------------------------------------------------------------------------
create or replace function public.crm_activity_account_touch()
returns trigger
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_acc uuid;
begin
  if NEW.deleted_at is not null or not public.crm_activity_counts(NEW.type, NEW.status, NEW.meta) then
    return null;
  end if;
  if TG_OP = 'UPDATE'
     and not (NEW.status is distinct from OLD.status
              or NEW.what_id is distinct from OLD.what_id
              or NEW.what_object is distinct from OLD.what_object
              or NEW.who_contact_id is distinct from OLD.who_contact_id) then
    return null;
  end if;
  for v_acc in select * from public.crm_activity_accounts(NEW.what_object, NEW.what_id, NEW.who_contact_id) loop
    perform public.crm_account_touch(v_acc, coalesce(NEW.completed_at, NEW.created_at));
  end loop;
  return null;
end;
$$;
revoke all on function public.crm_activity_account_touch() from public, anon, authenticated;
drop trigger if exists trg_crm_activities_account_touch on public.crm_activities;
create trigger trg_crm_activities_account_touch
after insert or update of status, what_id, what_object, who_contact_id on public.crm_activities
for each row execute function public.crm_activity_account_touch();

create or replace function public.crm_opportunity_account_touch()
returns trigger
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
begin
  if NEW.account_id is null or NEW.deleted_at is not null
     or coalesce(current_setting('crm.actor', true), '') = 'automation' then
    return null;
  end if;
  if TG_OP = 'UPDATE'
     and not (NEW.stage_id is distinct from OLD.stage_id
              or NEW.amount is distinct from OLD.amount
              or NEW.close_date is distinct from OLD.close_date
              or NEW.next_step is distinct from OLD.next_step) then
    return null;
  end if;
  perform public.crm_account_touch(NEW.account_id, now());
  return null;
end;
$$;
revoke all on function public.crm_opportunity_account_touch() from public, anon, authenticated;
drop trigger if exists trg_crm_opportunities_account_touch on public.crm_opportunities;
create trigger trg_crm_opportunities_account_touch
after insert or update of stage_id, amount, close_date, next_step on public.crm_opportunities
for each row execute function public.crm_opportunity_account_touch();

create or replace function public.crm_contact_account_touch()
returns trigger
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
begin
  if NEW.account_id is not null and NEW.deleted_at is null
     and coalesce(current_setting('crm.actor', true), '') <> 'automation' then
    perform public.crm_account_touch(NEW.account_id, now());
  end if;
  return null;
end;
$$;
revoke all on function public.crm_contact_account_touch() from public, anon, authenticated;
drop trigger if exists trg_crm_contacts_account_touch on public.crm_contacts;
create trigger trg_crm_contacts_account_touch
after insert on public.crm_contacts
for each row execute function public.crm_contact_account_touch();

-- ---------------------------------------------------------------------------
-- Assignment core (internal). Moves the account out of the pool, hands the
-- former owner's contacts and open opportunities to the new owner, expires the
-- other pending requests. Attribution: the calling user.
-- ---------------------------------------------------------------------------
create or replace function public.crm_account_pool_assign_internal(p_account uuid, p_user uuid)
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_acc public.crm_accounts%rowtype;
  r record;
begin
  select * into v_acc from public.crm_accounts where id = p_account for update;
  if not found or v_acc.pooled_at is null or v_acc.deleted_at is not null then
    raise exception 'not_in_pool' using errcode = 'P0001';
  end if;

  update public.crm_accounts
  set owner_id = p_user, pooled_at = null, pool_former_owner_id = null,
      pool_reason = null, pool_last_activity_at = null
  where id = p_account;

  if v_acc.pool_former_owner_id is not null and v_acc.pool_former_owner_id <> p_user then
    update public.crm_contacts set owner_id = p_user
    where account_id = p_account and owner_id = v_acc.pool_former_owner_id and deleted_at is null;
    update public.crm_opportunities set owner_id = p_user
    where account_id = p_account and owner_id = v_acc.pool_former_owner_id
      and closed_at is null and deleted_at is null;
  end if;

  for r in
    update public.crm_account_claim_requests
    set status = 'expired', decided_at = now()
    where account_id = p_account and status = 'pending'
    returning id, owner_id
  loop
    perform public.crm_notify(r.owner_id, 'account_reclaim_decided',
      jsonb_build_object('name', v_acc.name, 'decision', 'expired'),
      'account', p_account, 'pool_exp:' || r.id::text);
  end loop;
end;
$$;
revoke all on function public.crm_account_pool_assign_internal(uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- RPCs (definer; each re-checks identity, activity, write role and permission)
-- ---------------------------------------------------------------------------
create or replace function public.crm_account_pool_claim(p_account uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_acc public.crm_accounts%rowtype;
  v_until timestamptz;
begin
  if v_uid is null or not public.crm_is_active_user() or not public.crm_can_write()
     or not public.crm_has_permission('account_pool', 'view')
     or not public.crm_has_permission('account_pool', 'create')
     or not public.crm_has_permission('accounts', 'edit') then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  if not public.crm_rate_limit_hit('account_pool.claim', 30, 60) then
    raise exception 'rate_limited' using errcode = '54000';
  end if;

  select * into v_acc from public.crm_accounts where id = p_account and deleted_at is null for update;
  if not found then
    raise exception 'record_not_found' using errcode = 'P0002';
  end if;
  if v_acc.pooled_at is null then
    raise exception 'not_in_pool' using errcode = 'P0001';
  end if;

  select max(l.locked_until) into v_until
  from public.crm_account_reclaim_locks l
  where l.account_id = p_account and l.user_id = v_uid and l.lifted_at is null and l.locked_until > now();
  if v_until is not null then
    raise exception 'reclaim_locked' using errcode = 'P0001',
      detail = to_char(v_until at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"');
  end if;

  perform public.crm_account_pool_assign_internal(p_account, v_uid);
  return jsonb_build_object('account_id', p_account, 'owner_id', v_uid);
end;
$$;

create or replace function public.crm_account_pool_assign(p_account uuid, p_user uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_acc public.crm_accounts%rowtype;
  r record;
begin
  if v_uid is null or not public.crm_is_active_user() or not public.crm_can_write()
     or not public.crm_has_permission('account_pool', 'edit')
     or not public.crm_has_permission('accounts', 'edit') then
    raise exception 'Not allowed' using errcode = '42501';
  end if;

  select * into v_acc from public.crm_accounts where id = p_account and deleted_at is null for update;
  if not found then
    raise exception 'record_not_found' using errcode = 'P0002';
  end if;
  if v_acc.pooled_at is null then
    raise exception 'not_in_pool' using errcode = 'P0001';
  end if;
  if p_user is null or not public.crm_user_can_own(p_user) or not public.crm_can_see(p_user) then
    raise exception 'invalid_owner' using errcode = 'P0001';
  end if;

  -- A manager cannot approve themselves: self-assign respects their own reclaim lock
  -- (only an admin may override it).
  if p_user = v_uid and not public.crm_is_admin() and exists (
    select 1 from public.crm_account_reclaim_locks l
    where l.account_id = p_account and l.user_id = v_uid and l.lifted_at is null and l.locked_until > now()
  ) then
    raise exception 'reclaim_locked' using errcode = 'P0001';
  end if;

  -- Assigning to a locked former owner is the approval: lift the lock first
  -- (never for the caller's own lock/request).
  if p_user <> v_uid or public.crm_is_admin() then
    update public.crm_account_reclaim_locks
    set lifted_at = now(), lifted_by = v_uid
    where account_id = p_account and user_id = p_user and lifted_at is null and locked_until > now();
  end if;

  for r in
    update public.crm_account_claim_requests
    set status = 'approved', decided_by = v_uid, decided_at = now()
    where account_id = p_account and owner_id = p_user and status = 'pending' and p_user <> v_uid
    returning id
  loop
    perform public.crm_notify(p_user, 'account_reclaim_decided',
      jsonb_build_object('name', v_acc.name, 'decision', 'approve'),
      'account', p_account, 'pool_dec:' || r.id::text);
  end loop;

  perform public.crm_account_pool_assign_internal(p_account, p_user);
  return jsonb_build_object('account_id', p_account, 'owner_id', p_user);
end;
$$;

create or replace function public.crm_account_pool_request_reclaim(p_account uuid, p_reason text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_acc public.crm_accounts%rowtype;
  v_lock uuid;
  v_req uuid;
  v_target uuid;
  v_reason text := btrim(coalesce(p_reason, ''));
begin
  if v_uid is null or not public.crm_is_active_user() or not public.crm_can_write()
     or not public.crm_has_permission('account_pool', 'view')
     or not public.crm_has_permission('account_pool', 'create') then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  if length(v_reason) not between 1 and 1000 then
    raise exception 'invalid_reason' using errcode = '22023';
  end if;
  if not public.crm_rate_limit_hit('account_pool.request', 10, 60) then
    raise exception 'rate_limited' using errcode = '54000';
  end if;

  select * into v_acc from public.crm_accounts where id = p_account and deleted_at is null for update;
  if not found then
    raise exception 'record_not_found' using errcode = 'P0002';
  end if;
  if v_acc.pooled_at is null then
    raise exception 'not_in_pool' using errcode = 'P0001';
  end if;

  select l.id into v_lock
  from public.crm_account_reclaim_locks l
  where l.account_id = p_account and l.user_id = v_uid and l.lifted_at is null and l.locked_until > now()
  order by l.locked_until desc limit 1;
  if v_lock is null then
    raise exception 'not_locked' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.crm_account_claim_requests
             where account_id = p_account and owner_id = v_uid and status = 'pending') then
    raise exception 'request_pending' using errcode = 'P0001';
  end if;

  insert into public.crm_account_claim_requests (account_id, lock_id, reason, owner_id)
  values (p_account, v_lock, v_reason, v_uid)
  returning id into v_req;

  v_target := public.crm_escalation_target(v_uid);
  if v_target is not null and v_target <> v_uid then
    perform public.crm_notify(v_target, 'account_reclaim_requested',
      jsonb_build_object('name', v_acc.name,
        'requester', coalesce((select nullif(trim(u.full_name), '') from public.crm_users u where u.id = v_uid),
                              (select u.email from public.crm_users u where u.id = v_uid))),
      'account', p_account, 'pool_req:' || v_req::text);
  end if;
  return jsonb_build_object('id', v_req);
end;
$$;

create or replace function public.crm_account_pool_decide(p_request uuid, p_decision text, p_note text default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_req public.crm_account_claim_requests%rowtype;
  v_acc public.crm_accounts%rowtype;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if v_uid is null or not public.crm_is_active_user() or not public.crm_can_write()
     or not public.crm_has_permission('account_pool', 'edit') then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  if p_decision is null or p_decision not in ('approve', 'reject')
     or (v_note is not null and length(v_note) > 1000) then
    raise exception 'invalid_decision' using errcode = '22023';
  end if;
  if p_decision = 'approve' and not public.crm_has_permission('accounts', 'edit') then
    raise exception 'Not allowed' using errcode = '42501';
  end if;

  select * into v_req from public.crm_account_claim_requests
  where id = p_request and deleted_at is null for update;
  if not found or not public.crm_can_see(v_req.owner_id) then
    raise exception 'record_not_found' using errcode = 'P0002';
  end if;
  if v_req.owner_id = v_uid then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  if v_req.status <> 'pending' then
    raise exception 'request_not_pending' using errcode = 'P0001';
  end if;

  if p_decision = 'approve' then
    select * into v_acc from public.crm_accounts where id = v_req.account_id and deleted_at is null for update;
    if not found or v_acc.pooled_at is null then
      raise exception 'not_in_pool' using errcode = 'P0001';
    end if;
    if not public.crm_user_can_own(v_req.owner_id) then
      raise exception 'invalid_owner' using errcode = 'P0001';
    end if;
    update public.crm_account_reclaim_locks
    set lifted_at = now(), lifted_by = v_uid, request_id = v_req.id
    where account_id = v_req.account_id and user_id = v_req.owner_id and lifted_at is null;
    update public.crm_account_claim_requests
    set status = 'approved', decided_by = v_uid, decided_at = now(), decision_note = v_note
    where id = v_req.id;
    perform public.crm_account_pool_assign_internal(v_req.account_id, v_req.owner_id);
  else
    update public.crm_account_claim_requests
    set status = 'rejected', decided_by = v_uid, decided_at = now(), decision_note = v_note
    where id = v_req.id;
  end if;

  select * into v_acc from public.crm_accounts where id = v_req.account_id;
  perform public.crm_notify(v_req.owner_id, 'account_reclaim_decided',
    jsonb_build_object('name', v_acc.name, 'decision', p_decision),
    'account', v_req.account_id, 'pool_dec:' || v_req.id::text);
  return jsonb_build_object('id', v_req.id,
    'status', case when p_decision = 'approve' then 'approved' else 'rejected' end);
end;
$$;

create or replace function public.crm_account_pool_cancel_request(p_request uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_req public.crm_account_claim_requests%rowtype;
begin
  if v_uid is null or not public.crm_is_active_user() or not public.crm_can_write()
     or not public.crm_has_permission('account_pool', 'create') then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  select * into v_req from public.crm_account_claim_requests
  where id = p_request and owner_id = v_uid and deleted_at is null for update;
  if not found then
    raise exception 'record_not_found' using errcode = 'P0002';
  end if;
  if v_req.status <> 'pending' then
    raise exception 'request_not_pending' using errcode = 'P0001';
  end if;
  update public.crm_account_claim_requests
  set status = 'cancelled', decided_at = now()
  where id = v_req.id;
  return jsonb_build_object('id', v_req.id, 'status', 'cancelled');
end;
$$;

revoke all on function public.crm_account_pool_claim(uuid) from public, anon;
revoke all on function public.crm_account_pool_assign(uuid, uuid) from public, anon;
revoke all on function public.crm_account_pool_request_reclaim(uuid, text) from public, anon;
revoke all on function public.crm_account_pool_decide(uuid, text, text) from public, anon;
revoke all on function public.crm_account_pool_cancel_request(uuid) from public, anon;
grant execute on function public.crm_account_pool_claim(uuid) to authenticated, service_role;
grant execute on function public.crm_account_pool_assign(uuid, uuid) to authenticated, service_role;
grant execute on function public.crm_account_pool_request_reclaim(uuid, text) to authenticated, service_role;
grant execute on function public.crm_account_pool_decide(uuid, text, text) to authenticated, service_role;
grant execute on function public.crm_account_pool_cancel_request(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Runner (service role / pg_cron only): warn, release, expire requests.
-- Own advisory lock; each section in its own exception block; <= 500 per section.
-- Clock = greatest(last_activity_at, owner_since, active_since); due dates use
-- clock + make_interval(months => n) (mirrored in clock.ts).
-- ---------------------------------------------------------------------------
create or replace function public.crm_run_account_pool(
  p_now timestamptz default now(),
  p_trigger text default 'manual',
  p_actor uuid default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_started timestamptz := clock_timestamp();
  v_errors jsonb := '[]'::jsonb;
  v_failed integer := 0;
  v_warned integer := 0;
  v_released integer := 0;
  v_expired integer := 0;
  v_rows integer;
  v_status text;
  v_run public.crm_automation_runs%rowtype;
  v_set public.crm_account_pool_settings%rowtype;
  v_warn_iv interval;
  v_rel_iv interval;
  v_lock_iv interval;
  v_prev jsonb;
  v_mgr uuid;
  v_epoch text;
  v_by text := coalesce(p_actor::text, p_trigger);
  r record;
begin
  if p_trigger not in ('pg_cron', 'vercel_cron', 'manual') then
    raise exception 'invalid trigger' using errcode = '22023';
  end if;
  if not pg_try_advisory_xact_lock(hashtextextended('crm_run_account_pool', 0)) then
    insert into public.crm_automation_runs (trigger, status, started_at, finished_at, triggered_by)
    values (p_trigger, 'skipped', v_started, clock_timestamp(), p_actor)
    returning * into v_run;
    return to_jsonb(v_run);
  end if;

  select * into v_set from public.crm_account_pool_settings where id;
  if not found or not v_set.enabled then
    insert into public.crm_automation_runs (trigger, status, started_at, finished_at, counts, triggered_by)
    values (p_trigger, 'skipped', v_started, clock_timestamp(),
      jsonb_build_object('poolWarned', 0, 'poolReleased', 0, 'poolRequestsExpired', 0), p_actor)
    returning * into v_run;
    return to_jsonb(v_run);
  end if;
  v_warn_iv := make_interval(months => v_set.warn_after_months);
  v_rel_iv := make_interval(months => v_set.release_after_months);
  v_lock_iv := make_interval(months => v_set.lock_months);

  -- 1. Warn
  begin
    for r in
      select a.id, a.name, a.owner_id, c.clock
      from public.crm_accounts a
      join public.crm_account_inactivity i on i.account_id = a.id
      cross join lateral (
        select greatest(i.last_activity_at, i.owner_since, coalesce(v_set.active_since, '-infinity'::timestamptz)) as clock
      ) c
      where a.deleted_at is null and a.pooled_at is null and a.owner_id is not null
        and c.clock + v_warn_iv <= p_now and c.clock + v_rel_iv > p_now
        and (i.warned_at is null or i.warned_at < c.clock)
      order by c.clock
      limit 500
    loop
      v_epoch := floor(extract(epoch from r.clock))::bigint::text;
      perform public.crm_notify(r.owner_id, 'account_inactivity_warning',
        jsonb_build_object('name', r.name, 'date', ((r.clock + v_rel_iv) at time zone 'UTC')::date::text),
        'account', r.id, 'pool_warn:' || r.id::text || ':' || r.owner_id::text || ':' || v_epoch);
      update public.crm_account_inactivity
      set warned_at = now(), warned_owner_id = r.owner_id
      where account_id = r.id;
      v_warned := v_warned + 1;
    end loop;
  exception when others then
    v_failed := v_failed + 1;
    raise warning 'crm_run_account_pool section warn failed (%): %', sqlstate, sqlerrm;
    v_errors := v_errors || jsonb_build_array(jsonb_build_object('section', 'warn', 'message', 'SQLSTATE ' || sqlstate));
  end;

  -- 2. Release
  begin
    for r in
      select a.id, a.name, a.owner_id, c.clock
      from public.crm_accounts a
      join public.crm_account_inactivity i on i.account_id = a.id
      cross join lateral (
        select greatest(i.last_activity_at, i.owner_since, coalesce(v_set.active_since, '-infinity'::timestamptz)) as clock
      ) c
      where a.deleted_at is null and a.pooled_at is null and a.owner_id is not null
        and c.clock + v_rel_iv <= p_now
      order by c.clock
      limit 500
    loop
      v_prev := public.crm_automation_begin(jsonb_build_object(
        'kind', 'account_pool_release', 'months', v_set.release_after_months, 'triggered_by', v_by));
      update public.crm_accounts
      set owner_id = null, pooled_at = p_now, pool_former_owner_id = r.owner_id,
          pool_reason = 'inactivity', pool_last_activity_at = r.clock
      where id = r.id and owner_id = r.owner_id and pooled_at is null and deleted_at is null;
      get diagnostics v_rows = row_count;
      perform public.crm_automation_end(v_prev);
      continue when v_rows = 0;

      if v_set.lock_months > 0 then
        insert into public.crm_account_reclaim_locks (account_id, user_id, released_at, locked_until)
        values (r.id, r.owner_id, p_now, p_now + v_lock_iv);
      end if;
      v_epoch := floor(extract(epoch from p_now))::bigint::text;
      perform public.crm_notify(r.owner_id, 'account_released',
        jsonb_build_object('name', r.name, 'months', v_set.release_after_months),
        'account', r.id, 'pool_rel:' || r.id::text || ':' || v_epoch);
      if v_set.notify_manager_on_release then
        v_mgr := public.crm_user_manager(r.owner_id);
        if v_mgr is not null and v_mgr <> r.owner_id then
          perform public.crm_notify(v_mgr, 'account_released',
            jsonb_build_object('name', r.name, 'months', v_set.release_after_months),
            'account', r.id, 'pool_rel:' || r.id::text || ':' || v_mgr::text || ':' || v_epoch);
        end if;
      end if;
      v_released := v_released + 1;
    end loop;
  exception when others then
    v_failed := v_failed + 1;
    raise warning 'crm_run_account_pool section release failed (%): %', sqlstate, sqlerrm;
    v_errors := v_errors || jsonb_build_array(jsonb_build_object('section', 'release', 'message', 'SQLSTATE ' || sqlstate));
  end;

  -- 3. Expire requests whose lock ended or whose account left the pool
  begin
    v_prev := public.crm_automation_begin(jsonb_build_object('kind', 'account_pool_expire', 'triggered_by', v_by));
    for r in
      update public.crm_account_claim_requests q
      set status = 'expired', decided_at = p_now
      where q.status = 'pending' and (
        not exists (select 1 from public.crm_accounts a
                    where a.id = q.account_id and a.pooled_at is not null and a.deleted_at is null)
        or exists (select 1 from public.crm_account_reclaim_locks l
                   where l.id = q.lock_id and (l.lifted_at is not null or l.locked_until <= p_now))
      )
      returning q.id, q.owner_id, q.account_id
    loop
      v_expired := v_expired + 1;
      perform public.crm_notify(r.owner_id, 'account_reclaim_decided',
        jsonb_build_object('name', (select a.name from public.crm_accounts a where a.id = r.account_id), 'decision', 'expired'),
        'account', r.account_id, 'pool_exp:' || r.id::text);
    end loop;
    perform public.crm_automation_end(v_prev);
  exception when others then
    v_failed := v_failed + 1;
    raise warning 'crm_run_account_pool section expire failed (%): %', sqlstate, sqlerrm;
    v_errors := v_errors || jsonb_build_array(jsonb_build_object('section', 'expire', 'message', 'SQLSTATE ' || sqlstate));
  end;

  v_status := case when v_failed = 0 then 'ok' when v_failed >= 3 then 'failed' else 'partial' end;
  insert into public.crm_automation_runs (trigger, status, started_at, finished_at, counts, errors, triggered_by)
  values (p_trigger, v_status, v_started, clock_timestamp(),
    jsonb_build_object('poolWarned', v_warned, 'poolReleased', v_released, 'poolRequestsExpired', v_expired),
    v_errors, p_actor)
  returning * into v_run;
  return to_jsonb(v_run);
end;
$$;
revoke all on function public.crm_run_account_pool(timestamptz, text, uuid) from public, anon, authenticated;
grant execute on function public.crm_run_account_pool(timestamptz, text, uuid) to service_role;
