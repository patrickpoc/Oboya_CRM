-- Oboya CRM: repair of the country access (follows 20261216000100_crm_country_access.sql).
--
-- What went wrong: the first country migration assumed the CRM was Brazil-only and knew three countries (BR, US, ZA).
-- But the CRM already held records of many other countries (website leads, XBB import, Atlas), and every existing
-- user was given Brazil only. The restrictive row-level-security policy then hid every record whose country the
-- person did not have, and the screens narrowed lists to one country at a time.
--
-- This migration (idempotent, safe to run more than once):
--   1. creates every country of the Atlas menu (47), open for work, even those without data yet;
--   2. creates any other country code already present in the data (name = the code until an admin renames it);
--   3. gives back to the people who only received the automatic "Brazil" access what they could see before, country by
--      country: the countries of the records each person could already open before the country wall (the ones they own,
--      those of their team when they manage one, everything when their role sees all). Brazil stays their default.
--      An admin adjusts it afterwards in Setup > Countries. People whose access was set by an admin, and super admins,
--      are not touched.
-- Nothing is deleted and no record is changed.

begin;
set local lock_timeout = '5s';
insert into public.crm_countries (code, name, sort_order)
values
  ('BR', 'Brasil', 10),
  ('US', 'United States', 20),
  ('ZA', 'South Africa', 30),
  ('CA', 'Canada', 104),
  ('MX', 'Mexico', 105),
  ('CR', 'Costa Rica', 106),
  ('PA', 'Panama', 107),
  ('GT', 'Guatemala', 108),
  ('DO', 'Dominican Republic', 109),
  ('AR', 'Argentina', 110),
  ('CL', 'Chile', 111),
  ('CO', 'Colombia', 112),
  ('PE', 'Peru', 113),
  ('UY', 'Uruguay', 114),
  ('PY', 'Paraguay', 115),
  ('BO', 'Bolivia', 116),
  ('EC', 'Ecuador', 117),
  ('VE', 'Venezuela', 118),
  ('NL', 'Netherlands', 119),
  ('DE', 'Germany', 120),
  ('FR', 'France', 121),
  ('ES', 'Spain', 122),
  ('PT', 'Portugal', 123),
  ('IT', 'Italy', 124),
  ('GB', 'United Kingdom', 125),
  ('PL', 'Poland', 126),
  ('BE', 'Belgium', 127),
  ('DK', 'Denmark', 128),
  ('IE', 'Ireland', 129),
  ('CN', 'China', 130),
  ('JP', 'Japan', 131),
  ('IN', 'India', 132),
  ('KR', 'South Korea', 133),
  ('TH', 'Thailand', 134),
  ('VN', 'Vietnam', 135),
  ('ID', 'Indonesia', 136),
  ('TR', 'Turkey', 137),
  ('SA', 'Saudi Arabia', 138),
  ('AE', 'United Arab Emirates', 139),
  ('IL', 'Israel', 140),
  ('KE', 'Kenya', 141),
  ('EG', 'Egypt', 142),
  ('MA', 'Morocco', 143),
  ('NG', 'Nigeria', 144),
  ('ET', 'Ethiopia', 145),
  ('AU', 'Australia', 146),
  ('NZ', 'New Zealand', 147)

on conflict (code) do nothing;

-- Countries that already appear in the data but are not in the list above.
insert into public.crm_countries (code, name, sort_order)
select t.code, t.code, 900
  from (
    select country_code::text as code from public.crm_accounts
    union select billing_country_code::text from public.crm_accounts
    union select country_code::text from public.crm_leads
    union select country_code::text from public.crm_contacts
    union select country_code::text from public.crm_entities
    union select country_code::text from public.crm_pipelines
    union select market::text from public.crm_opportunities
    union select market::text from public.crm_activities
    union select market::text from public.crm_cases
  ) t
 where t.code ~ '^[A-Z]{2}$'
on conflict (code) do nothing;

-- Whoever only has the automatic Brazil access (marked by no author) and nothing set by an admin gets the countries of the
-- records they could already open. "Could open" is asked of the same function the policies use (crm_can_see), as that person.
create temporary table crm_repair_pairs on commit drop as
select owner_id, country_code::text as cc from public.crm_accounts where deleted_at is null and owner_id is not null and country_code is not null
union select owner_id, country_code::text from public.crm_leads where deleted_at is null and owner_id is not null and country_code is not null
union select owner_id, country_code::text from public.crm_contacts where deleted_at is null and owner_id is not null and country_code is not null
union select owner_id, market::text from public.crm_opportunities where deleted_at is null and owner_id is not null and market is not null
union select owner_id, market::text from public.crm_activities where deleted_at is null and owner_id is not null and market is not null
union select owner_id, market::text from public.crm_cases where deleted_at is null and owner_id is not null and market is not null;
-- A temporary table (only this session sees it, dropped at commit), never reachable through the API; RLS on anyway, so there is
-- nothing to flag. The owner running this migration is not affected by it.
alter table crm_repair_pairs enable row level security;

do $$
declare
  v_user record;
begin
  for v_user in
    select u.id
      from public.crm_users u
     where u.role <> 'super_admin'
       and exists (
         select 1 from public.crm_user_countries a
          where a.user_id = u.id and a.country_code = 'BR' and a.is_default and a.created_by is null)
       and not exists (
         select 1 from public.crm_user_countries b
          where b.user_id = u.id and b.created_by is not null)
  loop
    -- act as that person for crm_can_see (it reads auth.uid())
    perform set_config('request.jwt.claims', json_build_object('sub', v_user.id, 'role', 'authenticated')::text, true);
    perform set_config('request.jwt.claim.sub', v_user.id::text, true);

    insert into public.crm_user_countries (user_id, country_code, is_default)
    select v_user.id, c.code, false
      from (select distinct p.cc from crm_repair_pairs p where public.crm_can_see(p.owner_id)) seen
      join public.crm_countries c on c.code = seen.cc and c.active
    on conflict (user_id, country_code) do nothing;
  end loop;
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
end
$$;

commit;