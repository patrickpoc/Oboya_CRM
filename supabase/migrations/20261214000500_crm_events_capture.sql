-- Events and contact capture.
--
--   * `events` permission module (events.create is also the capture permission).
--   * crm_events (field-sales follow-up lists), crm_event_members (records captured at an
--     event; visible only when the linked record is visible), crm_captures (idempotency +
--     result log, written only by the RPCs below).
--   * crm_capture_match / crm_capture_commit: security definer RPCs called with the
--     user-scoped client. They re-check the active user, module permissions per object and
--     record visibility themselves, never trust client ids or owners, and write with
--     explicit owner_id. Inside them auth.uid() and crm_is_privileged_session() keep their
--     caller values (privileged = false), so the shared triggers attribute rows to the caller.
--   * The match RPC deliberately discloses, for records the caller cannot see, only name,
--     city, country, owner name (never the email) and match reason/score (cross-scope duplicate
--     warning, see docs/CONTACT-CAPTURE.md). `id` is returned only for visible records.
--   * Self-take of an existing account is allowed only when the caller can see it and its owner
--     is not an active user (status <> 'active'; active read_only users still own). Anything
--     else, and every pooled account (pooled_at read dynamically so this file does not depend
--     on the pool migration), raises owner_taken; pooled accounts are claimed through the pool.
--   * The 'atlas:' external_ref prefix is reserved to the Atlas integration (crm_atlas_ref_guard)
--     and the client-supplied atlasRef is not verified here, so a new account does NOT get it as
--     external_ref: the ref is kept in crm_captures.atlas_ref and the account carries tax_id
--     (Atlas links it by registration number). atlasRef still counts for the duplicate check.
--   * A lead nominated to another seller cannot be annotated through crm_activities (the
--     activity guard checks the caller can see the parent), so its comment is stored in
--     crm_leads.message.
--
-- Idempotent; no begin/commit (applied as one implicit transaction).

set local lock_timeout = '5s';
set local search_path = public, extensions;

-- ---------------------------------------------------------------------------
-- Module permission
-- ---------------------------------------------------------------------------
update public.crm_access_control
set matrix = public.crm_add_module_permissions(matrix, 'events', $json$
{
  "super_admin": "full",
  "sales_manager": "full",
  "sales_rep": ["view", "create", "edit"],
  "read_only": ["view"]
}
$json$::jsonb)
where id;

do $$
begin
  if not exists (select 1 from public.crm_access_control where id) then
    raise exception 'crm_access_control has no matrix row; events permission not applied';
  end if;
  if exists (
    select 1
    from public.crm_roles r
    cross join public.crm_access_control ac
    where ac.id and r.system
      and r.id in ('super_admin', 'sales_manager', 'sales_rep', 'read_only')
      -- A system role an admin removed from the matrix on purpose stays removed;
      -- super_admin must always be present.
      and (ac.matrix ? r.id or r.id = 'super_admin')
      and not coalesce((ac.matrix -> r.id) ? 'events', false)
  ) then
    raise exception 'events permission missing for a system role';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Picklist values and notification kind
-- ---------------------------------------------------------------------------
insert into public.crm_picklist_values (picklist, value, label, sort_order)
values ('lead_source', 'business_card', 'Business card', 75),
       ('lead_source', 'event', 'Event', 76)
on conflict (picklist, value) do nothing;

-- Add 'lead_nominated' to the kind check, keeping whatever kinds it already lists
-- (other migrations may have added theirs).
do $$
declare
  v_def text;
  v_kinds text[];
begin
  select pg_get_constraintdef(c.oid) into v_def
  from pg_constraint c
  where c.conrelid = 'public.crm_notifications'::regclass and c.conname = 'crm_notifications_kind_check';
  if v_def is null then
    raise exception 'crm_notifications_kind_check not found';
  end if;
  -- The definition is either kind IN ('a'::text, ...) or kind = ANY ('{a,b}'::text[]):
  -- take every identifier-like token and drop the SQL words.
  select array_agg(distinct m[1]) into v_kinds
  from regexp_matches(v_def, '([a-z][a-z_]*)', 'g') as m
  where m[1] not in ('check', 'kind', 'in', 'any', 'array', 'text');
  if coalesce(cardinality(v_kinds), 0) < 5 then
    raise exception 'crm_notifications_kind_check could not be parsed: %', v_def;
  end if;
  if not ('lead_nominated' = any (v_kinds)) then
    alter table public.crm_notifications drop constraint crm_notifications_kind_check;
    execute format(
      'alter table public.crm_notifications add constraint crm_notifications_kind_check check (kind in (%s))',
      (select string_agg(quote_literal(k), ', ' order by k) from unnest(v_kinds || 'lead_nominated'::text) k)
    );
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
create table if not exists public.crm_events (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) between 1 and 200),
  type text not null check (type in ('exhibition', 'networking', 'other')),
  starts_on date,
  ends_on date,
  location text check (location is null or length(location) <= 200),
  country_code char(2) check (country_code is null or country_code ~ '^[A-Z]{2}$'),
  entity_id uuid references public.crm_entities (id) on delete set null,
  description text check (description is null or length(description) <= 5000),
  owner_id uuid not null default auth.uid() references public.crm_users (id),
  created_by uuid references public.crm_users (id) on delete set null,
  updated_by uuid references public.crm_users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  deleted_by uuid references public.crm_users (id) on delete set null,
  constraint crm_events_dates_ordered check (starts_on is null or ends_on is null or ends_on >= starts_on)
);
alter table public.crm_events enable row level security;
create index if not exists crm_events_starts_idx on public.crm_events (starts_on desc, id) where deleted_at is null;
create index if not exists crm_events_owner_idx on public.crm_events (owner_id) where deleted_at is null;
create index if not exists crm_events_name_trgm on public.crm_events using gin (name gin_trgm_ops);

-- Private log + idempotency. Written only by crm_capture_commit.
create table if not exists public.crm_captures (
  capture_key uuid primary key,
  user_id uuid not null references public.crm_users (id) on delete cascade,
  event_id uuid references public.crm_events (id) on delete set null,
  account_id uuid references public.crm_accounts (id) on delete set null,
  contact_id uuid references public.crm_contacts (id) on delete set null,
  lead_id uuid references public.crm_leads (id) on delete set null,
  note_id uuid references public.crm_activities (id) on delete set null,
  atlas_ref text,
  result jsonb not null default '{}'::jsonb check (jsonb_typeof(result) = 'object'),
  created_at timestamptz not null default now()
);
alter table public.crm_captures enable row level security;
create index if not exists crm_captures_user_idx on public.crm_captures (user_id, created_at desc);

create table if not exists public.crm_event_members (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.crm_events (id) on delete cascade,
  object text not null check (object in ('lead', 'account', 'contact')),
  record_id uuid not null,
  capture_id uuid references public.crm_captures (capture_key) on delete set null,
  owner_id uuid not null default auth.uid() references public.crm_users (id),
  created_by uuid references public.crm_users (id) on delete set null,
  updated_by uuid references public.crm_users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  deleted_by uuid references public.crm_users (id) on delete set null
);
alter table public.crm_event_members enable row level security;
create unique index if not exists crm_event_members_live_uq
  on public.crm_event_members (event_id, object, record_id) where deleted_at is null;
create index if not exists crm_event_members_record_idx on public.crm_event_members (object, record_id);

-- The linked record must exist (polymorphic, like crm_activity_rules).
create or replace function public.crm_event_member_rules()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_exists boolean;
begin
  if TG_OP = 'INSERT' or NEW.record_id is distinct from OLD.record_id or NEW.object is distinct from OLD.object then
    v_exists := case NEW.object
      when 'lead' then exists (select 1 from public.crm_leads where id = NEW.record_id)
      when 'account' then exists (select 1 from public.crm_accounts where id = NEW.record_id)
      when 'contact' then exists (select 1 from public.crm_contacts where id = NEW.record_id)
      else false
    end;
    if not v_exists then
      raise exception 'Related record not found' using errcode = '23503';
    end if;
  end if;
  return NEW;
end;
$$;
revoke all on function public.crm_event_member_rules() from public, anon, authenticated;

drop trigger if exists trg_crm_events_guard on public.crm_events;
create trigger trg_crm_events_guard
before insert or update on public.crm_events
for each row execute function public.crm_record_guard('event');
drop trigger if exists trg_crm_events_meta on public.crm_events;
create trigger trg_crm_events_meta
before insert or update on public.crm_events
for each row execute function public.crm_set_record_meta();
drop trigger if exists trg_crm_events_audit on public.crm_events;
create trigger trg_crm_events_audit
after insert or update or delete on public.crm_events
for each row execute function public.crm_audit_trigger('event');

drop trigger if exists trg_crm_event_members_meta on public.crm_event_members;
create trigger trg_crm_event_members_meta
before insert or update on public.crm_event_members
for each row execute function public.crm_set_record_meta();
drop trigger if exists trg_crm_event_members_zrules on public.crm_event_members;
create trigger trg_crm_event_members_zrules
before insert or update on public.crm_event_members
for each row execute function public.crm_event_member_rules();
drop trigger if exists trg_crm_event_members_audit on public.crm_event_members;
create trigger trg_crm_event_members_audit
after insert or update or delete on public.crm_event_members
for each row execute function public.crm_audit_trigger('event_member');

-- ---------------------------------------------------------------------------
-- Grants and RLS (soft delete only: no DELETE grant)
-- ---------------------------------------------------------------------------
revoke all on public.crm_events, public.crm_event_members, public.crm_captures from anon, authenticated;
grant select, insert, update on public.crm_events, public.crm_event_members to authenticated;
grant select on public.crm_captures to authenticated;
grant all on public.crm_events, public.crm_event_members, public.crm_captures to service_role;

drop policy if exists crm_events_select on public.crm_events;
create policy crm_events_select on public.crm_events
  for select to authenticated
  using (
    (select public.crm_has_permission('events', 'view'))
    and (deleted_at is null or (select public.crm_is_admin()))
  );

drop policy if exists crm_events_insert on public.crm_events;
create policy crm_events_insert on public.crm_events
  for insert to authenticated
  with check (
    (select public.crm_can_write()) and (select public.crm_has_permission('events', 'create'))
    and owner_id = (select auth.uid()) and deleted_at is null
  );

drop policy if exists crm_events_update on public.crm_events;
create policy crm_events_update on public.crm_events
  for update to authenticated
  using (
    public.crm_can_see(owner_id) and (deleted_at is null or (select public.crm_is_admin()))
  )
  with check (
    (select public.crm_can_write()) and public.crm_can_see(owner_id)
    and (
      (deleted_at is null and (select public.crm_has_permission('events', 'edit')))
      or (deleted_at is not null and (select public.crm_has_permission('events', 'delete')))
    )
  );

drop policy if exists crm_event_members_select on public.crm_event_members;
create policy crm_event_members_select on public.crm_event_members
  for select to authenticated
  using (
    (select public.crm_has_permission('events', 'view'))
    and (deleted_at is null or (select public.crm_is_admin()))
    and public.crm_can_see_record(object, record_id)
  );

drop policy if exists crm_event_members_insert on public.crm_event_members;
create policy crm_event_members_insert on public.crm_event_members
  for insert to authenticated
  with check (
    (select public.crm_can_write()) and (select public.crm_has_permission('events', 'create'))
    and owner_id = (select auth.uid()) and deleted_at is null
    and public.crm_can_see_record(object, record_id)
    and exists (select 1 from public.crm_events e where e.id = event_id and e.deleted_at is null)
  );

drop policy if exists crm_event_members_update on public.crm_event_members;
create policy crm_event_members_update on public.crm_event_members
  for update to authenticated
  using (
    (owner_id = (select auth.uid()) or (select public.crm_is_admin()))
    and (deleted_at is null or (select public.crm_is_admin()))
  )
  with check (
    (select public.crm_can_write()) and (select public.crm_has_permission('events', 'edit'))
    and (owner_id = (select auth.uid()) or (select public.crm_is_admin()))
    and public.crm_can_see_record(object, record_id)
  );

drop policy if exists crm_captures_select on public.crm_captures;
create policy crm_captures_select on public.crm_captures
  for select to authenticated
  using (user_id = (select auth.uid()) or (select public.crm_is_admin()));

-- ---------------------------------------------------------------------------
-- Audit log select policy: copy of 20261214000300 with the event and event_member branches.
-- ---------------------------------------------------------------------------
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
        when 'event' then (select public.crm_has_permission('events', 'view'))
        when 'event_member' then (select public.crm_has_permission('events', 'view'))
          and exists (
            select 1 from public.crm_event_members m
            where m.id = crm_audit_logs.record_id and public.crm_can_see_record(m.object, m.record_id)
          )
        when 'activity' then record_id is not null and exists (
          select 1 from public.crm_activities a where a.id = crm_audit_logs.record_id
        )
        else record_id is not null and public.crm_can_see_record(object, record_id)
      end
    )
  );

-- ---------------------------------------------------------------------------
-- Helpers (internal; not callable by clients)
-- ---------------------------------------------------------------------------
-- Website host without scheme, www, port, path, query.
create or replace function public.crm_capture_host(p text)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select lower(split_part(split_part(split_part(
    regexp_replace(regexp_replace(trim(coalesce(p, '')), '^[A-Za-z][A-Za-z0-9+.-]*://', ''), '^www\.', '', 'i'),
    '/', 1), '?', 1), ':', 1));
$$;

-- Mirror of normalizeName() in src/lib/crm/atlas/normalize.ts.
create or replace function public.crm_capture_norm_name(p text)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select coalesce(string_agg(w, ' ' order by n), '')
  from regexp_split_to_table(
    trim(regexp_replace(
      regexp_replace(
        translate(lower(replace(coalesce(p, ''), '&', ' and ')),
          'áàâãäåéèêëíìîïóòôõöúùûüçñ', 'aaaaaaeeeeiiiiooooouuuucn'),
        '(\m[a-z])\.(?=[a-z]\M)', '\1', 'g'),
      '[^a-z0-9]+', ' ', 'g')),
    ' ') with ordinality as t(w, n)
  where w <> ''
    and w not in ('pty', 'ltd', 'limited', 'proprietary', 'ltda', 'sa', 'cc', 'inc', 'npc', 'me',
                  'epp', 'eireli', 'llc', 'gmbh', 'bv', 'co', 'the');
$$;

revoke all on function public.crm_capture_host(text) from public, anon, authenticated;
revoke all on function public.crm_capture_norm_name(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- crm_capture_match: duplicate check across ALL accounts and contacts.
-- Returns {accounts:[...], contacts:[...]}; `id` only when the caller can see the record.
-- ---------------------------------------------------------------------------
create or replace function public.crm_capture_match(p_country text, p_company jsonb, p_contact jsonb default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_cc text := upper(trim(coalesce(p_country, '')));
  v_name text := left(trim(coalesce(p_company ->> 'name', '')), 200);
  v_city text := left(trim(coalesce(p_company ->> 'city', '')), 120);
  v_host text := public.crm_capture_host(p_company ->> 'website');
  v_reg text := upper(regexp_replace(coalesce(p_company ->> 'registration', ''), '[^A-Za-z0-9]', '', 'g'));
  v_ref text := trim(coalesce(p_company ->> 'atlasRef', ''));
  v_nname text;
  v_ncity text;
  v_email text := '';
  v_phones text[] := '{}'::text[];
  v_full text := '';
  v_accounts jsonb;
  v_contacts jsonb := '[]'::jsonb;
  v_ids uuid[];
begin
  if auth.uid() is null or not public.crm_is_active_user()
     or not public.crm_has_permission('events', 'create') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if v_cc !~ '^[A-Z]{2}$' or v_name = '' or p_company is null or jsonb_typeof(p_company) <> 'object' then
    raise exception 'validation' using errcode = '22023';
  end if;
  if not public.crm_rate_limit_hit('capture.match', 120, 60) then
    raise exception 'rate_limited' using errcode = '54000';
  end if;
  v_nname := public.crm_capture_norm_name(v_name);
  v_ncity := public.crm_capture_norm_name(v_city);

  with cand as (
    select a.id, a.name, a.billing_city as city, a.country_code::text as country, a.owner_id,
      (to_jsonb(a) ->> 'pooled_at') is not null as pooled,
      similarity(a.name, v_name)::numeric as sim,
      case
        when v_ref <> '' and a.external_ref = v_ref then 'atlas_ref'
        when v_reg <> '' and a.tax_id_norm = v_reg and a.country_code::text = v_cc then 'tax_id'
        when v_host <> '' and a.country_code::text = v_cc and public.crm_capture_host(a.website) = v_host then 'website'
      end as ex
    from public.crm_accounts a
    where a.deleted_at is null
      and (
        (v_ref <> '' and a.external_ref = v_ref)
        or (v_reg <> '' and a.tax_id_norm = v_reg and a.country_code::text = v_cc)
        or (v_host <> '' and a.country_code::text = v_cc and public.crm_capture_host(a.website) = v_host)
        or a.name % v_name
      )
  ), pick as (
    select c.*, case when c.ex is not null then 'exact' else 'similar' end as kind
    from cand c
    where c.ex is not null
       or (c.sim >= 0.3
           and (public.crm_capture_norm_name(c.name) = v_nname or c.sim >= 0.8)
           and (v_ncity = '' or c.city is null or public.crm_capture_norm_name(c.city) = v_ncity)
           and (c.country is null or c.country = v_cc))
    order by (c.ex is null), c.sim desc, c.name
    limit 10
  ), shaped as (
    select p.id, p.kind, p.sim,
      jsonb_build_object(
        'visible', vis.v,
        'name', p.name,
        'city', p.city,
        'country', p.country,
        'ownerName', (select nullif(trim(u.full_name), '') from public.crm_users u where u.id = p.owner_id),
        'unowned', un.v and not p.pooled,
        'match', p.kind,
        'reason', coalesce(p.ex, 'name'),
        'score', round(case when p.kind = 'exact' then 1 else p.sim end, 2)
      ) || case when vis.v then jsonb_build_object('id', p.id) else '{}'::jsonb end as j,
      row_number() over (order by (p.ex is null), p.sim desc, p.name) as ord
    from pick p
    cross join lateral (select public.crm_can_see_record('account', p.id) as v) vis
    cross join lateral (select not exists (select 1 from public.crm_users u where u.id = p.owner_id and u.status = 'active') as v) un
  )
  select coalesce(jsonb_agg(j order by ord), '[]'::jsonb), coalesce(array_agg(id), '{}'::uuid[])
  into v_accounts, v_ids
  from shaped;

  if p_contact is not null and jsonb_typeof(p_contact) = 'object' then
    v_email := lower(trim(coalesce(p_contact ->> 'email', '')));
    v_phones := array(
      select d from unnest(array[
        regexp_replace(coalesce(p_contact ->> 'phone', ''), '\D', '', 'g'),
        regexp_replace(coalesce(p_contact ->> 'mobile', ''), '\D', '', 'g')
      ]) d where length(d) >= 8
    );
    v_full := left(trim(coalesce(p_contact ->> 'firstName', '') || ' ' || coalesce(p_contact ->> 'lastName', '')), 200);

    with cand as (
      select c.id, c.full_name, c.country_code::text as country, c.owner_id, c.account_id,
        ac.billing_city as city,
        similarity(c.full_name, v_full)::numeric as sim,
        case
          when v_email <> '' and lower(c.email) = v_email then 'email'
          when cardinality(v_phones) > 0
               and (regexp_replace(coalesce(c.phone, ''), '\D', '', 'g') = any (v_phones)
                    or regexp_replace(coalesce(c.mobile, ''), '\D', '', 'g') = any (v_phones)) then 'phone'
        end as ex
      from public.crm_contacts c
      left join public.crm_accounts ac on ac.id = c.account_id
      where c.deleted_at is null
        and (
          (v_email <> '' and lower(c.email) = v_email)
          or (cardinality(v_phones) > 0
              and (regexp_replace(coalesce(c.phone, ''), '\D', '', 'g') = any (v_phones)
                   or regexp_replace(coalesce(c.mobile, ''), '\D', '', 'g') = any (v_phones)))
          or (v_full <> '' and c.account_id = any (v_ids) and similarity(c.full_name, v_full) >= 0.5)
        )
      order by (case when v_email <> '' and lower(c.email) = v_email then 0 else 1 end), c.full_name, c.id
      limit 10
    ), shaped as (
      select
        jsonb_build_object(
          'visible', vis.v,
          'name', c.full_name,
          'city', c.city,
          'country', c.country,
          'ownerName', (select nullif(trim(u.full_name), '') from public.crm_users u where u.id = c.owner_id),
          'unowned', not public.crm_user_can_own(c.owner_id),
          'match', case when c.ex is not null then 'exact' else 'similar' end,
          'reason', coalesce(c.ex, 'name'),
          'score', round(case when c.ex is not null then 1 else c.sim end, 2)
        )
        || case when vis.v then jsonb_build_object('id', c.id) else '{}'::jsonb end
        || case when vis.v and c.account_id is not null and public.crm_can_see_record('account', c.account_id)
                then jsonb_build_object('accountId', c.account_id) else '{}'::jsonb end as j,
        row_number() over (order by (c.ex is null), c.sim desc, c.full_name) as ord
      from cand c
      cross join lateral (select public.crm_can_see_record('contact', c.id) as v) vis
    )
    select coalesce(jsonb_agg(j order by ord), '[]'::jsonb) into v_contacts from shaped;
  end if;

  return jsonb_build_object('accounts', v_accounts, 'contacts', v_contacts);
end;
$$;

-- ---------------------------------------------------------------------------
-- crm_capture_commit
-- Errors (message = code): forbidden 42501, exists 23505, validation 22023,
-- rate_limited 54000, bad_nominee / owner_taken P0001.
-- ---------------------------------------------------------------------------
create or replace function public.crm_capture_commit(p_payload jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_re constant text := '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
  v_key uuid;
  v_prev record;
  v_acc jsonb;
  v_con jsonb;
  v_nom jsonb;
  v_acc_mode text;
  v_con_mode text;
  v_nom_mode text;
  v_comment text;
  v_event uuid;
  v_event_name text;
  v_event_entity uuid;
  v_nominee uuid;
  v_account uuid;
  v_contact uuid;
  v_lead uuid;
  v_note uuid;
  v_members uuid[] := '{}'::uuid[];
  v_member uuid;
  v_a_owner uuid;
  v_a_name text;
  v_a_country text;
  v_a_pooled boolean := false;
  v_rows integer;
  v_c record;
  v_name text;
  v_cc text;
  v_ref text;
  v_reg text;
  v_host text;
  v_email text;
  v_phones text[];
  v_first text;
  v_last text;
  v_company text;
  v_title text;
  v_phone text;
  v_website text;
  v_result jsonb;
  v_who text;
  v_target text;
  v_target_id uuid;
begin
  if v_uid is null or not public.crm_is_active_user() or not public.crm_can_write()
     or not public.crm_has_permission('events', 'create') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_payload is null or jsonb_typeof(p_payload) <> 'object'
     or coalesce(p_payload ->> 'captureKey', '') !~ v_re then
    raise exception 'validation' using errcode = '22023';
  end if;
  v_key := (p_payload ->> 'captureKey')::uuid;

  -- Same key from concurrent calls serialises; a replay returns the first result.
  perform pg_advisory_xact_lock(hashtextextended(v_key::text, 0));
  select * into v_prev from public.crm_captures where capture_key = v_key;
  if found then
    if v_prev.user_id <> v_uid then
      raise exception 'forbidden' using errcode = '42501';
    end if;
    return v_prev.result || jsonb_build_object('replayed', true);
  end if;

  if not public.crm_rate_limit_hit('capture.commit', 120, 60) then
    raise exception 'rate_limited' using errcode = '54000';
  end if;

  v_acc := coalesce(p_payload -> 'account', '{"mode":"none"}'::jsonb);
  v_con := coalesce(p_payload -> 'contact', '{"mode":"none"}'::jsonb);
  v_nom := coalesce(p_payload -> 'nominate', '{"mode":"none"}'::jsonb);
  if jsonb_typeof(v_acc) <> 'object' or jsonb_typeof(v_con) <> 'object' or jsonb_typeof(v_nom) <> 'object' then
    raise exception 'validation' using errcode = '22023';
  end if;
  v_acc_mode := coalesce(v_acc ->> 'mode', 'none');
  v_con_mode := coalesce(v_con ->> 'mode', 'none');
  v_nom_mode := coalesce(v_nom ->> 'mode', 'none');
  if v_acc_mode not in ('new', 'existing', 'none') or v_con_mode not in ('new', 'existing', 'none')
     or v_nom_mode not in ('none', 'self', 'user') then
    raise exception 'validation' using errcode = '22023';
  end if;

  v_comment := nullif(trim(coalesce(p_payload ->> 'comment', '')), '');
  if length(coalesce(v_comment, '')) > 5000 then
    raise exception 'validation' using errcode = '22023';
  end if;

  if jsonb_typeof(p_payload -> 'eventId') = 'string' then
    if (p_payload ->> 'eventId') !~ v_re or not public.crm_has_permission('events', 'view') then
      raise exception 'validation' using errcode = '22023';
    end if;
    v_event := (p_payload ->> 'eventId')::uuid;
    select e.name, e.entity_id into v_event_name, v_event_entity
    from public.crm_events e where e.id = v_event and e.deleted_at is null;
    if not found then
      raise exception 'validation' using errcode = '22023';
    end if;
  end if;

  if v_nom_mode = 'user' then
    if coalesce(v_nom ->> 'userId', '') !~ v_re then
      raise exception 'validation' using errcode = '22023';
    end if;
    v_nominee := (v_nom ->> 'userId')::uuid;
    if v_nominee = v_uid or not public.crm_user_can_own(v_nominee) then
      raise exception 'bad_nominee' using errcode = 'P0001';
    end if;
    if not public.crm_has_permission('leads', 'create') then
      raise exception 'forbidden' using errcode = '42501';
    end if;
  end if;

  if v_acc_mode = 'none' and v_con_mode = 'none' and v_nom_mode <> 'user' and v_comment is null then
    raise exception 'validation' using errcode = '22023';
  end if;

  v_ref := nullif(trim(coalesce(v_acc ->> 'atlasRef', '')), '');
  if v_ref is not null and v_ref !~ '^atlas:[A-Z]{2}:[A-Za-z0-9._:-]{1,120}$' then
    raise exception 'validation' using errcode = '22023';
  end if;
  insert into public.crm_captures (capture_key, user_id, event_id, atlas_ref)
  values (v_key, v_uid, v_event, v_ref);

  -- ----- account ---------------------------------------------------------
  if v_acc_mode = 'existing' then
    if coalesce(v_acc ->> 'id', '') !~ v_re then
      raise exception 'validation' using errcode = '22023';
    end if;
    v_account := (v_acc ->> 'id')::uuid;
    select a.owner_id, a.name, a.country_code::text, (to_jsonb(a) ->> 'pooled_at') is not null
    into v_a_owner, v_a_name, v_a_country, v_a_pooled
    from public.crm_accounts a where a.id = v_account and a.deleted_at is null;
    if not found then
      raise exception 'forbidden' using errcode = '42501';
    end if;
    if v_nom_mode = 'self' then
      -- Take only a visible account whose owner is no longer an active user (active read_only
      -- users still count as owners). Lock the row so a concurrent reassignment is seen.
      select a.owner_id, (to_jsonb(a) ->> 'pooled_at') is not null
      into v_a_owner, v_a_pooled
      from public.crm_accounts a where a.id = v_account and a.deleted_at is null for update;
      if v_a_owner is not distinct from v_uid then
        null; -- already mine
      elsif v_a_owner is not null and not v_a_pooled
            and not exists (select 1 from public.crm_users u where u.id = v_a_owner and u.status = 'active')
            and public.crm_can_see_record('account', v_account) then
        if not public.crm_has_permission('accounts', 'edit') then
          raise exception 'forbidden' using errcode = '42501';
        end if;
        begin
          update public.crm_accounts a set owner_id = v_uid
          where a.id = v_account and a.owner_id is not distinct from v_a_owner
            and (to_jsonb(a) ->> 'pooled_at') is null;
          get diagnostics v_rows = row_count;
        exception when sqlstate 'P0001' then
          -- The pool's reclaim lock (former owner) has no bypass: report it as not takable.
          if sqlerrm = 'reclaim_locked' then
            raise exception 'owner_taken' using errcode = 'P0001';
          end if;
          raise;
        end;
        if v_rows = 0 then
          raise exception 'owner_taken' using errcode = 'P0001';
        end if;
      else
        -- Owned by an active user, not visible to the caller, or in the account pool (claim it there).
        raise exception 'owner_taken' using errcode = 'P0001';
      end if;
    elsif not public.crm_can_see_record('account', v_account) then
      raise exception 'forbidden' using errcode = '42501';
    end if;
  elsif v_acc_mode = 'new' then
    if not public.crm_has_permission('accounts', 'create') then
      raise exception 'forbidden' using errcode = '42501';
    end if;
    v_name := trim(coalesce(v_acc ->> 'name', ''));
    v_cc := upper(trim(coalesce(v_acc ->> 'country', '')));
    v_reg := upper(regexp_replace(coalesce(v_acc ->> 'taxId', ''), '[^A-Za-z0-9]', '', 'g'));
    v_host := public.crm_capture_host(v_acc ->> 'website');
    if v_name = '' or length(v_name) > 200 or v_cc !~ '^[A-Z]{2}$' then
      raise exception 'validation' using errcode = '22023';
    end if;
    if exists (
      select 1 from public.crm_accounts a
      where a.deleted_at is null
        and ((v_ref is not null and a.external_ref = v_ref)
             or (v_reg <> '' and a.tax_id_norm = v_reg and a.country_code::text = v_cc)
             or (v_host <> '' and a.country_code::text = v_cc and public.crm_capture_host(a.website) = v_host))
    ) then
      raise exception 'exists' using errcode = '23505';
    end if;
    if v_nom_mode <> 'user' then
      insert into public.crm_accounts (name, type, country_code, billing_country_code, billing_city, billing_state,
                                       billing_street, billing_postal_code, website, phone, tax_id, owner_id)
      values (v_name, 'prospect', v_cc, v_cc,
              nullif(trim(coalesce(v_acc ->> 'city', '')), ''), nullif(trim(coalesce(v_acc ->> 'state', '')), ''),
              nullif(trim(coalesce(v_acc ->> 'street', '')), ''), nullif(trim(coalesce(v_acc ->> 'postalCode', '')), ''),
              nullif(trim(coalesce(v_acc ->> 'website', '')), ''), nullif(trim(coalesce(v_acc ->> 'phone', '')), ''),
              nullif(trim(coalesce(v_acc ->> 'taxId', '')), ''), v_uid)
      returning id into v_account;
    end if;
  end if;

  -- ----- contact ---------------------------------------------------------
  if v_con_mode = 'existing' then
    if coalesce(v_con ->> 'id', '') !~ v_re then
      raise exception 'validation' using errcode = '22023';
    end if;
    v_contact := (v_con ->> 'id')::uuid;
    if not public.crm_can_see_record('contact', v_contact) then
      raise exception 'forbidden' using errcode = '42501';
    end if;
  elsif v_con_mode = 'new' then
    v_first := nullif(trim(coalesce(v_con ->> 'firstName', '')), '');
    v_last := trim(coalesce(v_con ->> 'lastName', ''));
    v_email := lower(trim(coalesce(v_con ->> 'email', '')));
    v_phones := array(
      select d from unnest(array[
        regexp_replace(coalesce(v_con ->> 'phone', ''), '\D', '', 'g'),
        regexp_replace(coalesce(v_con ->> 'mobile', ''), '\D', '', 'g')
      ]) d where length(d) >= 8
    );
    if v_last = '' or length(v_last) > 120 then
      raise exception 'validation' using errcode = '22023';
    end if;
    if exists (
      select 1 from public.crm_contacts c
      where c.deleted_at is null
        and ((v_email <> '' and lower(c.email) = v_email)
             or (cardinality(v_phones) > 0
                 and (regexp_replace(coalesce(c.phone, ''), '\D', '', 'g') = any (v_phones)
                      or regexp_replace(coalesce(c.mobile, ''), '\D', '', 'g') = any (v_phones))))
    ) then
      raise exception 'exists' using errcode = '23505';
    end if;
    if v_nom_mode <> 'user' then
      if not public.crm_has_permission('contacts', 'create') then
        raise exception 'forbidden' using errcode = '42501';
      end if;
      insert into public.crm_contacts (account_id, first_name, last_name, email, phone, mobile, title, country_code,
                                       lead_source, owner_id)
      values (v_account, v_first, v_last, nullif(v_email, ''),
              nullif(trim(coalesce(v_con ->> 'phone', '')), ''), nullif(trim(coalesce(v_con ->> 'mobile', '')), ''),
              nullif(trim(coalesce(v_con ->> 'title', '')), ''),
              case when v_acc_mode = 'new' then upper(trim(v_acc ->> 'country')) else v_a_country end,
              case when v_event is null then 'business_card' else 'event' end, v_uid)
      returning id into v_contact;
    end if;
  end if;

  -- ----- nominated lead (the nominee owns it; no account is created) ------
  if v_nom_mode = 'user' then
    v_company := case when v_acc_mode = 'new' then trim(v_acc ->> 'name')
                      when v_acc_mode = 'existing' then v_a_name end;
    v_website := nullif(trim(coalesce(v_acc ->> 'website', '')), '');
    v_phone := nullif(trim(coalesce(v_con ->> 'phone', v_con ->> 'mobile', v_acc ->> 'phone', '')), '');
    if v_con_mode = 'new' then
      v_title := nullif(trim(coalesce(v_con ->> 'title', '')), '');
    elsif v_con_mode = 'existing' then
      select c.first_name, c.last_name, c.title, c.email, c.phone into v_c from public.crm_contacts c where c.id = v_contact;
      v_first := v_c.first_name;
      v_last := v_c.last_name;
      v_title := v_c.title;
      v_email := lower(coalesce(v_c.email, ''));
      v_phone := coalesce(v_c.phone, v_phone);
    else
      v_first := null;
      v_last := '';
      v_email := '';
    end if;
    if nullif(v_company, '') is null and v_con_mode = 'none' then
      raise exception 'validation' using errcode = '22023';
    end if;
    -- crm_leads has a unique live email: keep the address only when it is free.
    if v_email <> '' and exists (
      select 1 from public.crm_leads l where lower(l.email) = v_email and l.deleted_at is null
    ) then
      v_email := '';
    end if;
    insert into public.crm_leads (first_name, last_name, company, title, email, phone, website, country_code, status,
                                  source, entity_id, message, raw_payload, owner_id)
    values (v_first, coalesce(v_last, ''), nullif(v_company, ''), v_title, nullif(v_email, ''), v_phone, v_website,
            case when v_acc_mode = 'new' then upper(trim(v_acc ->> 'country')) else v_a_country end,
            'new', case when v_event is null then 'business_card' else 'event' end, v_event_entity, v_comment,
            jsonb_strip_nulls(jsonb_build_object(
              'captureKey', v_key, 'accountId', v_account, 'contactId', v_contact,
              'atlasRef', v_ref, 'nominatedBy', v_uid)),
            v_nominee)
    returning id into v_lead;

    select coalesce(nullif(trim(u.full_name), ''), u.email) into v_who from public.crm_users u where u.id = v_uid;
    perform public.crm_notify(
      v_nominee, 'lead_nominated',
      jsonb_strip_nulls(jsonb_build_object(
        'name', public.crm_lead_label(v_first, v_last, v_company, nullif(v_email, '')),
        'by', v_who, 'event', v_event_name)),
      'lead', v_lead, 'capture:' || v_key::text);
  end if;

  -- ----- note: contact, else account (a lead keeps it in message) -----------
  if v_comment is not null and (v_contact is not null or v_account is not null) then
    if not public.crm_has_permission('activities', 'create') then
      raise exception 'forbidden' using errcode = '42501';
    end if;
    v_target := case when v_contact is not null then 'contact' else 'account' end;
    v_target_id := coalesce(v_contact, v_account);
    insert into public.crm_activities (type, subject, body, status, what_object, what_id, who_contact_id, meta, owner_id)
    values ('note', coalesce(nullif(left(split_part(v_comment, E'\n', 1), 120), ''), 'Capture note'), v_comment,
            'done', v_target, v_target_id, v_contact,
            jsonb_strip_nulls(jsonb_build_object('source', 'capture', 'eventId', v_event)), v_uid)
    returning id into v_note;
  elsif v_comment is not null and v_lead is null then
    raise exception 'validation' using errcode = '22023';
  end if;

  -- ----- event members ------------------------------------------------------
  if v_event is not null then
    for v_target, v_target_id in
      select * from (values ('account', v_account), ('contact', v_contact), ('lead', v_lead)) t(o, i) where i is not null
    loop
      select m.id into v_member from public.crm_event_members m
      where m.event_id = v_event and m.object = v_target and m.record_id = v_target_id and m.deleted_at is null;
      if v_member is null then
        insert into public.crm_event_members (event_id, object, record_id, capture_id, owner_id)
        values (v_event, v_target, v_target_id, v_key, v_uid)
        returning id into v_member;
      end if;
      v_members := v_members || v_member;
      v_member := null;
    end loop;
  end if;

  v_result := jsonb_build_object(
    'accountId', v_account, 'contactId', v_contact, 'leadId', v_lead, 'noteId', v_note,
    'memberIds', to_jsonb(v_members), 'replayed', false);
  update public.crm_captures
  set account_id = v_account, contact_id = v_contact, lead_id = v_lead, note_id = v_note, result = v_result
  where capture_key = v_key;
  return v_result;
end;
$$;

-- ---------------------------------------------------------------------------
-- Soft delete / unlink. Security definer with the same checks as the policies: an UPDATE by a
-- non-admin that sets deleted_at fails the SELECT policy on the new row, so (like crm_soft_delete)
-- it cannot be a plain client UPDATE.
-- ---------------------------------------------------------------------------
create or replace function public.crm_event_soft_delete(p_id uuid)
returns boolean
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_rows integer;
begin
  if auth.uid() is null or not public.crm_can_write() or not public.crm_has_permission('events', 'delete') then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  update public.crm_events set deleted_at = now()
  where id = p_id and deleted_at is null and public.crm_can_see(owner_id);
  get diagnostics v_rows = row_count;
  return v_rows > 0;
end;
$$;

create or replace function public.crm_event_member_unlink(p_event uuid, p_member uuid)
returns boolean
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_rows integer;
begin
  if auth.uid() is null or not public.crm_can_write() or not public.crm_has_permission('events', 'edit') then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  update public.crm_event_members m set deleted_at = now()
  where m.id = p_member and m.event_id = p_event and m.deleted_at is null
    and (m.owner_id = auth.uid() or public.crm_is_admin())
    and exists (select 1 from public.crm_events e where e.id = m.event_id and e.deleted_at is null);
  get diagnostics v_rows = row_count;
  return v_rows > 0;
end;
$$;

-- ---------------------------------------------------------------------------
-- Function grants: authenticated only for the RPCs
-- ---------------------------------------------------------------------------
revoke all on function public.crm_capture_match(text, jsonb, jsonb) from public, anon;
revoke all on function public.crm_capture_commit(jsonb) from public, anon;
grant execute on function public.crm_capture_match(text, jsonb, jsonb) to authenticated, service_role;
grant execute on function public.crm_capture_commit(jsonb) to authenticated, service_role;
revoke all on function public.crm_event_soft_delete(uuid) from public, anon;
revoke all on function public.crm_event_member_unlink(uuid, uuid) from public, anon;
grant execute on function public.crm_event_soft_delete(uuid) to authenticated, service_role;
grant execute on function public.crm_event_member_unlink(uuid, uuid) to authenticated, service_role;
