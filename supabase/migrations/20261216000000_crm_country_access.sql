-- Oboya CRM: access by country (BR, US, ZA, ...).
--
-- One CRM, one workspace per country. Each country has its own people, its own group
-- companies and its own pipelines, and a person only sees the countries they were given.
--
--   crm_countries        the countries the CRM runs in (active = open for work)
--   crm_user_countries   who may work in which country (+ the country they open first)
--   super_admin          sees every country, no rows needed
--
-- Enforcement is in the database, not in the screens: one RESTRICTIVE policy per object table
-- is AND-ed with the existing owner/team policies (which stay untouched), so a person who is
-- not in a country cannot read or write its rows through any route (page, API, report, export).
-- The country on the page ("active country") only narrows lists further for people with
-- more than one country.
--
--   leads, accounts, contacts   country_code   (already existed)
--   opportunities, activities, cases   market  (new, filled from the parent record)
--
-- A row without a country is "unassigned": only super_admin sees it. New rows get the country
-- of their account, else of the author's default country, so they are never left unassigned
-- by a normal user.
--
-- Backfill (assumption, documented in docs/COUNTRY-ACCESS.md): every record that had no
-- country belongs to Brazil (the CRM was Brazil-only until now), and every existing user
-- gets Brazil. Everything else (US, ZA) arrives from Atlas with its country set.

begin;
set local lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- Countries and who may work in them
-- ---------------------------------------------------------------------------
create table if not exists public.crm_countries (
  code char(2) primary key check (code ~ '^[A-Z]{2}$'),
  name text not null check (length(trim(name)) between 1 and 80),
  active boolean not null default true,
  sort_order integer not null default 100,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.crm_countries enable row level security;

drop trigger if exists trg_crm_countries_touch on public.crm_countries;
create trigger trg_crm_countries_touch
before update on public.crm_countries
for each row execute function public.crm_touch_updated_at();

insert into public.crm_countries (code, name, sort_order)
values ('BR', 'Brasil', 10), ('US', 'United States', 20), ('ZA', 'South Africa', 30)
on conflict (code) do nothing;

create table if not exists public.crm_user_countries (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.crm_users (id) on delete cascade,
  country_code char(2) not null references public.crm_countries (code) on update cascade on delete cascade,
  is_default boolean not null default false,
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid() references public.crm_users (id) on delete set null,
  unique (user_id, country_code)
);
alter table public.crm_user_countries enable row level security;

create unique index if not exists crm_user_countries_one_default
  on public.crm_user_countries (user_id) where is_default;
create index if not exists crm_user_countries_country_idx
  on public.crm_user_countries (country_code);

-- ---------------------------------------------------------------------------
-- Helpers (security definer: they read the tables above whatever the caller may read)
-- ---------------------------------------------------------------------------

-- May the current user work in country p_code? NULL (a row with no country) is for super_admin only.
create or replace function public.crm_can_country(p_code text)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select auth.uid() is not null and (
    public.crm_is_admin()
    or (
      p_code is not null
      and exists (
        select 1
        from public.crm_user_countries uc
        join public.crm_countries c on c.code = uc.country_code and c.active
        join public.crm_users u on u.id = uc.user_id and u.status = 'active'
        where uc.user_id = auth.uid() and uc.country_code = upper(p_code)
      )
    )
  );
$$;

-- The country a new record goes to when nobody says: the user's default, else their only one.
create or replace function public.crm_default_country()
returns text
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(
    (select uc.country_code::text
       from public.crm_user_countries uc
       join public.crm_countries c on c.code = uc.country_code and c.active
      where uc.user_id = auth.uid() and uc.is_default
      limit 1),
    (select min(uc.country_code::text)
       from public.crm_user_countries uc
       join public.crm_countries c on c.code = uc.country_code and c.active
      where uc.user_id = auth.uid()
      having count(*) = 1)
  );
$$;

-- Used by Atlas to check that an owner can open the records of the country they own.
create or replace function public.crm_user_has_country(p_user uuid, p_code text)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (select 1 from public.crm_users u where u.id = p_user and u.status = 'active' and u.role = 'super_admin')
      or exists (
        select 1
        from public.crm_user_countries uc
        join public.crm_countries c on c.code = uc.country_code and c.active
        where uc.user_id = p_user and uc.country_code = upper(p_code)
      );
$$;

revoke all on function public.crm_can_country(text) from public, anon;
revoke all on function public.crm_default_country() from public, anon;
revoke all on function public.crm_user_has_country(uuid, text) from public, anon, authenticated;
grant execute on function public.crm_can_country(text) to authenticated, service_role;
grant execute on function public.crm_default_country() to authenticated, service_role;
grant execute on function public.crm_user_has_country(uuid, text) to service_role;

-- Replaces the countries of one person in one transaction (Setup -> Countries). super_admin only.
create or replace function public.crm_set_user_countries(p_user uuid, p_codes text[], p_default text)
returns void
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_codes text[];
begin
  if not public.crm_is_admin() then
    raise exception 'Forbidden' using errcode = '42501';
  end if;
  if not exists (select 1 from public.crm_users u where u.id = p_user) then
    raise exception 'Unknown user' using errcode = 'P0002';
  end if;

  select coalesce(array_agg(distinct upper(c)), '{}'::text[]) into v_codes from unnest(coalesce(p_codes, '{}'::text[])) c;
  if exists (select 1 from unnest(v_codes) c where not exists (select 1 from public.crm_countries k where k.code = c)) then
    raise exception 'Unknown country' using errcode = '23503';
  end if;
  if p_default is not null and not (upper(p_default) = any (v_codes)) then
    raise exception 'The default country must be one of the countries' using errcode = '22023';
  end if;

  delete from public.crm_user_countries where user_id = p_user and country_code::text <> all (v_codes);
  update public.crm_user_countries set is_default = false where user_id = p_user and is_default;
  insert into public.crm_user_countries (user_id, country_code, is_default)
  select p_user, c, p_default is not null and c = upper(p_default) from unnest(v_codes) c
  on conflict (user_id, country_code) do update set is_default = excluded.is_default;
end;
$$;

revoke all on function public.crm_set_user_countries(uuid, text[], text) from public, anon;
grant execute on function public.crm_set_user_countries(uuid, text[], text) to authenticated, service_role;

-- A country gets its own pipeline: a copy of the shared one (stages included), marked as the default of that country.
-- Opportunities already in the shared pipeline stay where they are. super_admin only.
create or replace function public.crm_create_country_pipeline(p_country text)
returns uuid
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_cc text := upper(p_country);
  v_src public.crm_pipelines;
  v_new uuid;
begin
  if not public.crm_is_admin() then
    raise exception 'Forbidden' using errcode = '42501';
  end if;
  if not exists (select 1 from public.crm_countries c where c.code = v_cc) then
    raise exception 'Unknown country' using errcode = '23503';
  end if;
  if exists (select 1 from public.crm_pipelines p where p.country_code = v_cc and p.active) then
    raise exception 'The country already has a pipeline' using errcode = '23505';
  end if;
  select * into v_src from public.crm_pipelines p
   where p.country_code is null and p.active order by p.is_default desc, p.sort_order limit 1;
  if not found then
    raise exception 'No shared pipeline to copy' using errcode = 'P0002';
  end if;

  insert into public.crm_pipelines (name, is_default, active, sort_order, country_code)
  values (v_src.name || ' (' || v_cc || ')', true, true, v_src.sort_order, v_cc)
  returning id into v_new;

  insert into public.crm_pipeline_stages (pipeline_id, label, probability, sort_order, color_token, kind, active)
  select v_new, s.label, s.probability, s.sort_order, s.color_token, s.kind, s.active
    from public.crm_pipeline_stages s where s.pipeline_id = v_src.id;
  return v_new;
end;
$$;

revoke all on function public.crm_create_country_pipeline(text) from public, anon;
grant execute on function public.crm_create_country_pipeline(text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Policies of the two new tables
-- ---------------------------------------------------------------------------
drop policy if exists crm_countries_select on public.crm_countries;
create policy crm_countries_select on public.crm_countries
  for select to authenticated using ((select public.crm_is_active_user()));
drop policy if exists crm_countries_admin_insert on public.crm_countries;
create policy crm_countries_admin_insert on public.crm_countries
  for insert to authenticated with check ((select public.crm_is_admin()));
drop policy if exists crm_countries_admin_update on public.crm_countries;
create policy crm_countries_admin_update on public.crm_countries
  for update to authenticated using ((select public.crm_is_admin())) with check ((select public.crm_is_admin()));
drop policy if exists crm_countries_admin_delete on public.crm_countries;
create policy crm_countries_admin_delete on public.crm_countries
  for delete to authenticated using ((select public.crm_is_admin()));

-- Everybody reads their own rows (to know their countries); only super_admin reads and writes the rest.
drop policy if exists crm_user_countries_select on public.crm_user_countries;
create policy crm_user_countries_select on public.crm_user_countries
  for select to authenticated using (user_id = (select auth.uid()) or (select public.crm_is_admin()));
drop policy if exists crm_user_countries_admin_insert on public.crm_user_countries;
create policy crm_user_countries_admin_insert on public.crm_user_countries
  for insert to authenticated with check ((select public.crm_is_admin()));
drop policy if exists crm_user_countries_admin_update on public.crm_user_countries;
create policy crm_user_countries_admin_update on public.crm_user_countries
  for update to authenticated using ((select public.crm_is_admin())) with check ((select public.crm_is_admin()));
drop policy if exists crm_user_countries_admin_delete on public.crm_user_countries;
create policy crm_user_countries_admin_delete on public.crm_user_countries
  for delete to authenticated using ((select public.crm_is_admin()));

drop trigger if exists trg_crm_user_countries_audit on public.crm_user_countries;
create trigger trg_crm_user_countries_audit
after insert or update or delete on public.crm_user_countries
for each row execute function public.crm_audit_trigger('user_country');

-- ---------------------------------------------------------------------------
-- New columns: the market of opportunities, activities and cases; the country of a pipeline
-- ---------------------------------------------------------------------------
alter table public.crm_opportunities add column if not exists market char(2)
  check (market is null or market ~ '^[A-Z]{2}$');
alter table public.crm_activities add column if not exists market char(2)
  check (market is null or market ~ '^[A-Z]{2}$');
alter table public.crm_cases add column if not exists market char(2)
  check (market is null or market ~ '^[A-Z]{2}$');

-- NULL = shared by every country.
alter table public.crm_pipelines add column if not exists country_code char(2)
  check (country_code is null or country_code ~ '^[A-Z]{2}$');

-- One default pipeline per country (and one shared default), instead of one in the whole CRM.
drop index if exists public.crm_pipelines_one_default;
create unique index if not exists crm_pipelines_one_default_per_country
  on public.crm_pipelines ((coalesce(country_code::text, '--'))) where is_default;

-- ---------------------------------------------------------------------------
-- Backfill. User triggers are off so it writes no audit rows and moves no updated_at.
-- ---------------------------------------------------------------------------
alter table public.crm_accounts disable trigger user;
alter table public.crm_leads disable trigger user;
alter table public.crm_contacts disable trigger user;
alter table public.crm_opportunities disable trigger user;
alter table public.crm_activities disable trigger user;
alter table public.crm_cases disable trigger user;

update public.crm_accounts set country_code = 'BR' where country_code is null;
update public.crm_leads set country_code = 'BR' where country_code is null;
update public.crm_contacts c
   set country_code = coalesce((select a.country_code from public.crm_accounts a where a.id = c.account_id), 'BR')
 where c.country_code is null;

update public.crm_opportunities o
   set market = coalesce(
     (select a.country_code from public.crm_accounts a where a.id = o.account_id),
     (select e.country_code from public.crm_entities e where e.id = o.entity_id),
     'BR')
 where o.market is null;

update public.crm_cases k
   set market = coalesce((select a.country_code from public.crm_accounts a where a.id = k.account_id), 'BR')
 where k.market is null;

update public.crm_activities x
   set market = coalesce(
     case x.what_object
       when 'account' then (select a.country_code from public.crm_accounts a where a.id = x.what_id)
       when 'lead' then (select l.country_code from public.crm_leads l where l.id = x.what_id)
       when 'contact' then (select c.country_code from public.crm_contacts c where c.id = x.what_id)
       when 'opportunity' then (select o.market from public.crm_opportunities o where o.id = x.what_id)
     end,
     'BR')
 where x.market is null;

alter table public.crm_accounts enable trigger user;
alter table public.crm_leads enable trigger user;
alter table public.crm_contacts enable trigger user;
alter table public.crm_opportunities enable trigger user;
alter table public.crm_activities enable trigger user;
alter table public.crm_cases enable trigger user;

-- The seeded "Oboya Horticulture" (USD, no country) is the United States company.
update public.crm_entities set country_code = 'US'
 where id = '00000000-0000-4000-8000-000000000201' and country_code is null;

-- Everyone who exists today works in Brazil; super_admin needs no rows.
insert into public.crm_user_countries (user_id, country_code, is_default)
select u.id, 'BR', true from public.crm_users u where u.role <> 'super_admin'
on conflict (user_id, country_code) do nothing;

create index if not exists crm_opportunities_market_idx on public.crm_opportunities (market) where deleted_at is null;
create index if not exists crm_activities_market_idx on public.crm_activities (market) where deleted_at is null;
create index if not exists crm_cases_market_idx on public.crm_cases (market) where deleted_at is null;
create index if not exists crm_accounts_country_idx on public.crm_accounts (country_code) where deleted_at is null;
create index if not exists crm_leads_country_idx on public.crm_leads (country_code) where deleted_at is null;
create index if not exists crm_contacts_country_idx on public.crm_contacts (country_code) where deleted_at is null;

-- ---------------------------------------------------------------------------
-- New rows get a country (a user of the CRM; the service role, i.e. Atlas and imports, sets its own)
-- ---------------------------------------------------------------------------
create or replace function public.crm_fill_country()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_object text := TG_ARGV[0];
  -- the same function serves six tables that do not share columns: read the new row as json
  v_row jsonb := to_jsonb(NEW);
  v_account uuid := nullif(v_row ->> 'account_id', '')::uuid;
  v_entity uuid := nullif(v_row ->> 'entity_id', '')::uuid;
  v_what uuid := nullif(v_row ->> 'what_id', '')::uuid;
  v_from text;
begin
  if v_object in ('account', 'lead', 'contact') then
    if NEW.country_code is null then
      if v_object = 'contact' and v_account is not null then
        select a.country_code::text into v_from from public.crm_accounts a where a.id = v_account;
      end if;
      if v_from is null and auth.uid() is not null then
        v_from := public.crm_default_country();
      end if;
      NEW.country_code := v_from;
    end if;
  else
    -- the market follows the record it belongs to (the account, or what the activity is about); only without one does it come from
    -- what was sent, the company, or the author's default country
    if v_object in ('opportunity', 'case') and v_account is not null then
      select a.country_code::text into v_from from public.crm_accounts a where a.id = v_account;
    end if;
    if v_from is null and v_object = 'activity' and v_what is not null then
      v_from := case v_row ->> 'what_object'
        when 'account' then (select a.country_code::text from public.crm_accounts a where a.id = v_what)
        when 'lead' then (select l.country_code::text from public.crm_leads l where l.id = v_what)
        when 'contact' then (select c.country_code::text from public.crm_contacts c where c.id = v_what)
        when 'opportunity' then (select o.market::text from public.crm_opportunities o where o.id = v_what)
        when 'case' then (select k.market::text from public.crm_cases k where k.id = v_what)
      end;
    end if;
    if v_from is null then
      v_from := nullif(v_row ->> 'market', '');
    end if;
    if v_from is null and v_object = 'opportunity' and v_entity is not null then
      select e.country_code::text into v_from from public.crm_entities e where e.id = v_entity;
    end if;
    if v_from is null and auth.uid() is not null then
      v_from := public.crm_default_country();
    end if;
    NEW.market := v_from;
  end if;
  return NEW;
end;
$$;

revoke all on function public.crm_fill_country() from public, anon, authenticated;

drop trigger if exists trg_crm_accounts_country on public.crm_accounts;
create trigger trg_crm_accounts_country before insert on public.crm_accounts
for each row execute function public.crm_fill_country('account');
drop trigger if exists trg_crm_leads_country on public.crm_leads;
create trigger trg_crm_leads_country before insert on public.crm_leads
for each row execute function public.crm_fill_country('lead');
drop trigger if exists trg_crm_contacts_country on public.crm_contacts;
create trigger trg_crm_contacts_country before insert on public.crm_contacts
for each row execute function public.crm_fill_country('contact');
drop trigger if exists trg_crm_opportunities_market on public.crm_opportunities;
create trigger trg_crm_opportunities_market before insert on public.crm_opportunities
for each row execute function public.crm_fill_country('opportunity');
drop trigger if exists trg_crm_activities_market on public.crm_activities;
create trigger trg_crm_activities_market before insert on public.crm_activities
for each row execute function public.crm_fill_country('activity');
drop trigger if exists trg_crm_cases_market on public.crm_cases;
create trigger trg_crm_cases_market before insert on public.crm_cases
for each row execute function public.crm_fill_country('case');

-- Somebody who works in the CRM cannot hand a record to a person who cannot open its country (they would own something they cannot see).
-- Only for changes made by a signed-in user; Atlas, imports and inbound leads (service role) are checked by their own code.
create or replace function public.crm_owner_country_guard()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_row jsonb := to_jsonb(NEW);
  v_cc text := coalesce(v_row ->> 'country_code', v_row ->> 'market');
  v_old jsonb := case when TG_OP = 'UPDATE' then to_jsonb(OLD) end;
begin
  if auth.uid() is null or v_cc is null or NEW.owner_id is null then
    return NEW;
  end if;
  -- only when the owner or the country changes: an old record is not blocked for something it already was
  if v_old is not null
     and (v_old ->> 'owner_id') is not distinct from (v_row ->> 'owner_id')
     and coalesce(v_old ->> 'country_code', v_old ->> 'market') is not distinct from v_cc then
    return NEW;
  end if;
  if not public.crm_user_has_country(NEW.owner_id, v_cc) then
    raise exception 'owner_without_country';
  end if;
  return NEW;
end;
$$;

revoke all on function public.crm_owner_country_guard() from public, anon, authenticated;

drop trigger if exists trg_crm_accounts_owner_country on public.crm_accounts;
create trigger trg_crm_accounts_owner_country before insert or update of owner_id, country_code on public.crm_accounts
for each row execute function public.crm_owner_country_guard();
drop trigger if exists trg_crm_leads_owner_country on public.crm_leads;
create trigger trg_crm_leads_owner_country before insert or update of owner_id, country_code on public.crm_leads
for each row execute function public.crm_owner_country_guard();
drop trigger if exists trg_crm_contacts_owner_country on public.crm_contacts;
create trigger trg_crm_contacts_owner_country before insert or update of owner_id, country_code on public.crm_contacts
for each row execute function public.crm_owner_country_guard();
drop trigger if exists trg_crm_opportunities_owner_country on public.crm_opportunities;
create trigger trg_crm_opportunities_owner_country before insert or update of owner_id, market on public.crm_opportunities
for each row execute function public.crm_owner_country_guard();
drop trigger if exists trg_crm_cases_owner_country on public.crm_cases;
create trigger trg_crm_cases_owner_country before insert or update of owner_id, market on public.crm_cases
for each row execute function public.crm_owner_country_guard();

-- ---------------------------------------------------------------------------
-- The wall: restrictive policies, AND-ed with every permissive policy of the table.
-- ---------------------------------------------------------------------------
drop policy if exists crm_accounts_country on public.crm_accounts;
create policy crm_accounts_country on public.crm_accounts
  as restrictive for all to authenticated
  using ((select public.crm_can_country(country_code::text)))
  with check ((select public.crm_can_country(country_code::text)));

drop policy if exists crm_leads_country on public.crm_leads;
create policy crm_leads_country on public.crm_leads
  as restrictive for all to authenticated
  using ((select public.crm_can_country(country_code::text)))
  with check ((select public.crm_can_country(country_code::text)));

drop policy if exists crm_contacts_country on public.crm_contacts;
create policy crm_contacts_country on public.crm_contacts
  as restrictive for all to authenticated
  using ((select public.crm_can_country(country_code::text)))
  with check ((select public.crm_can_country(country_code::text)));

drop policy if exists crm_opportunities_country on public.crm_opportunities;
create policy crm_opportunities_country on public.crm_opportunities
  as restrictive for all to authenticated
  using ((select public.crm_can_country(market::text)))
  with check ((select public.crm_can_country(market::text)));

drop policy if exists crm_activities_country on public.crm_activities;
create policy crm_activities_country on public.crm_activities
  as restrictive for all to authenticated
  using ((select public.crm_can_country(market::text)))
  with check ((select public.crm_can_country(market::text)));

drop policy if exists crm_cases_country on public.crm_cases;
create policy crm_cases_country on public.crm_cases
  as restrictive for all to authenticated
  using ((select public.crm_can_country(market::text)))
  with check ((select public.crm_can_country(market::text)));

commit;
