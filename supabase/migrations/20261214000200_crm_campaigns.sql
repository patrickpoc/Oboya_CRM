-- Mail campaigns: `campaigns` permission module, contact opt-out, account product
-- interests, campaign / template / recipient / suppression tables, audience and
-- schedule RPCs (security invoker, so RLS decides who is reachable) and the
-- service-only send queue (claim / record / fail / unsubscribe).
--
-- Queue safety (manual "process now" and the daily Vercel cron may overlap):
--   * claim_batch picks ONE due campaign and locks its claimable recipients with
--     FOR UPDATE SKIP LOCKED, so two runs never claim the same row.
--   * a claimed row is 'sending' with claimed_at (the lease); a lease older than
--     10 minutes is reclaimable, at most 3 attempts per recipient, then 'failed'.
--   * record_results only touches rows still in 'sending'; finalize serialises on
--     the campaign row and derives status/counts from the recipient rows.
--   * the unsubscribe token is generated here (two random uuids = 244 random bits,
--     hex, 64 chars) and only its sha256 is stored; the raw token is returned once,
--     to the service-role runner. Every issued hash is kept in
--     crm_campaign_unsubscribe_tokens, so a link in an earlier (retried) email
--     keeps working.
--
-- Idempotent; no begin/commit (applied as one implicit transaction).

set local lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- Module permission (copy of the automation pattern, with the assertion)
-- ---------------------------------------------------------------------------
update public.crm_access_control
set matrix = public.crm_add_module_permissions(matrix, 'campaigns', $json$
{
  "super_admin": "full",
  "sales_manager": "none",
  "sales_rep": "none",
  "read_only": "none"
}
$json$::jsonb)
where id;

do $$
begin
  if not exists (select 1 from public.crm_access_control where id) then
    raise exception 'crm_access_control has no matrix row; campaigns permission not applied';
  end if;
  if exists (
    select 1
    from public.crm_roles r
    cross join public.crm_access_control ac
    where ac.id and r.system
      and r.id in ('super_admin', 'sales_manager', 'sales_rep', 'read_only')
      and (ac.matrix ? r.id or r.id = 'super_admin')
      and not coalesce((ac.matrix -> r.id) ? 'campaigns', false)
  ) then
    raise exception 'campaigns permission missing for a system role';
  end if;
end;
$$;

-- Audit visibility: copy of 20261128000000 with two extra branches.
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
        when 'activity' then record_id is not null and exists (
          select 1 from public.crm_activities a where a.id = crm_audit_logs.record_id
        )
        else record_id is not null and public.crm_can_see_record(object, record_id)
      end
    )
  );

-- ---------------------------------------------------------------------------
-- Contacts: email opt-out. email_opt_out_at is maintained by trigger only.
-- ---------------------------------------------------------------------------
alter table public.crm_contacts
  add column if not exists email_opt_out boolean not null default false,
  add column if not exists email_opt_out_at timestamptz;

create or replace function public.crm_contacts_opt_out_at()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if not NEW.email_opt_out then
    NEW.email_opt_out_at := null;
  elsif TG_OP = 'INSERT' then
    NEW.email_opt_out_at := now();
  elsif not OLD.email_opt_out then
    NEW.email_opt_out_at := now();
  else
    NEW.email_opt_out_at := OLD.email_opt_out_at;
  end if;
  return NEW;
end;
$$;
revoke all on function public.crm_contacts_opt_out_at() from public, anon, authenticated;
drop trigger if exists trg_crm_contacts_opt_out_at on public.crm_contacts;
create trigger trg_crm_contacts_opt_out_at
before insert or update on public.crm_contacts
for each row execute function public.crm_contacts_opt_out_at();

-- ---------------------------------------------------------------------------
-- Accounts: product interests, validated against the product_interest picklist
-- (a value already stored stays valid even if the picklist entry is retired).
-- ---------------------------------------------------------------------------
alter table public.crm_accounts
  add column if not exists product_interests text[] not null default '{}'::text[];

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'crm_accounts_product_interests_check'
      and conrelid = 'public.crm_accounts'::regclass
  ) then
    alter table public.crm_accounts
      add constraint crm_accounts_product_interests_check
      check (cardinality(product_interests) <= 50);
  end if;
end
$$;

create index if not exists crm_accounts_product_interests_idx
  on public.crm_accounts using gin (product_interests);

create or replace function public.crm_accounts_product_interests_guard()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if exists (
    select 1
    from unnest(NEW.product_interests) v
    where (TG_OP = 'INSERT' or not (v = any (OLD.product_interests)))
      and not exists (
        select 1 from public.crm_picklist_values p
        where p.picklist = 'product_interest' and p.value = v and p.active
      )
  ) then
    raise exception 'Unknown product interest' using errcode = '23514';
  end if;
  return NEW;
end;
$$;
revoke all on function public.crm_accounts_product_interests_guard() from public, anon, authenticated;
drop trigger if exists trg_crm_accounts_product_interests_guard on public.crm_accounts;
create trigger trg_crm_accounts_product_interests_guard
before insert or update of product_interests on public.crm_accounts
for each row execute function public.crm_accounts_product_interests_guard();

insert into public.crm_picklist_values (picklist, value, label, sort_order)
values
  ('product_interest', 'pots',     'Pots',     10),
  ('product_interest', 'buckets',  'Buckets',  20),
  ('product_interest', 'trays',    'Trays',    30),
  ('product_interest', 'sleeves',  'Sleeves',  40),
  ('product_interest', 'machines', 'Machines', 50),
  ('product_interest', 'other',    'Other',    90)
on conflict (picklist, value) do nothing;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
create table if not exists public.crm_campaigns (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) between 1 and 200),
  kind text not null default 'newsletter'
    check (kind in ('newsletter', 'product_info', 'campaign', 'promotion')),
  status text not null default 'draft'
    check (status in ('draft', 'scheduled', 'sending', 'sent', 'cancelled', 'failed')),
  sender_account_id uuid references public.crm_email_accounts (id) on delete set null,
  segment jsonb not null default '{}'::jsonb check (
    jsonb_typeof(segment) = 'object' and octet_length(segment::text) <= 16384
  ),
  product_ids text[] not null default '{}'::text[] check (cardinality(product_ids) <= 50),
  batch_size integer not null default 150 check (batch_size between 10 and 200),
  send_interval_ms integer not null default 250 check (send_interval_ms between 0 and 60000),
  scheduled_at timestamptz,
  scheduled_by uuid references public.crm_users (id) on delete set null,
  started_at timestamptz,
  finished_at timestamptz,
  counts jsonb not null default '{}'::jsonb check (jsonb_typeof(counts) = 'object'),
  owner_id uuid default auth.uid() references public.crm_users (id) on delete set null,
  created_by uuid references public.crm_users (id) on delete set null,
  updated_by uuid references public.crm_users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  deleted_by uuid references public.crm_users (id) on delete set null
);
alter table public.crm_campaigns enable row level security;
create index if not exists crm_campaigns_due_idx
  on public.crm_campaigns (scheduled_at, id)
  where deleted_at is null and status in ('scheduled', 'sending');
create index if not exists crm_campaigns_list_idx
  on public.crm_campaigns (created_at desc, id desc) where deleted_at is null;

create table if not exists public.crm_campaign_templates (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.crm_campaigns (id) on delete cascade,
  locale text not null check (locale in ('en', 'pt-BR', 'es', 'zh-CN')),
  subject text not null check (length(trim(subject)) between 1 and 200),
  preheader text check (preheader is null or length(preheader) <= 300),
  body text not null default '' check (length(body) <= 50000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (campaign_id, locale)
);
alter table public.crm_campaign_templates enable row level security;
drop trigger if exists trg_crm_campaign_templates_touch on public.crm_campaign_templates;
create trigger trg_crm_campaign_templates_touch
before update on public.crm_campaign_templates
for each row execute function public.crm_touch_updated_at();

create table if not exists public.crm_campaign_recipients (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.crm_campaigns (id) on delete cascade,
  contact_id uuid references public.crm_contacts (id) on delete set null,
  email_norm text not null check (email_norm = lower(btrim(email_norm)) and length(email_norm) between 3 and 320),
  locale text not null default 'en' check (locale in ('en', 'pt-BR', 'es', 'zh-CN')),
  status text not null default 'queued'
    check (status in ('queued', 'sending', 'sent', 'failed', 'skipped_suppressed', 'skipped_opt_out')),
  attempts integer not null default 0 check (attempts between 0 and 10),
  next_attempt_at timestamptz not null default now(),
  last_error text check (last_error is null or length(last_error) <= 500),
  message_id text check (message_id is null or length(message_id) <= 255),
  claimed_at timestamptz,
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (campaign_id, email_norm)
);
alter table public.crm_campaign_recipients enable row level security;
create index if not exists crm_campaign_recipients_status_idx
  on public.crm_campaign_recipients (campaign_id, status);
create index if not exists crm_campaign_recipients_claim_idx
  on public.crm_campaign_recipients (campaign_id, next_attempt_at)
  where status in ('queued', 'sending');
drop trigger if exists trg_crm_campaign_recipients_touch on public.crm_campaign_recipients;
create trigger trg_crm_campaign_recipients_touch
before update on public.crm_campaign_recipients
for each row execute function public.crm_touch_updated_at();

-- Every unsubscribe token hash ever issued for a recipient (a retry issues a new
-- token; earlier emails keep theirs). Service role only: no client grant, no policy.
create table if not exists public.crm_campaign_unsubscribe_tokens (
  token_hash text primary key check (token_hash ~ '^[0-9a-f]{64}$'),
  recipient_id uuid not null references public.crm_campaign_recipients (id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.crm_campaign_unsubscribe_tokens enable row level security;
create index if not exists crm_campaign_unsubscribe_tokens_recipient_idx
  on public.crm_campaign_unsubscribe_tokens (recipient_id);
revoke all on public.crm_campaign_unsubscribe_tokens from anon, authenticated;
grant all on public.crm_campaign_unsubscribe_tokens to service_role;

-- System list (no owner / soft delete): removal is a hard delete, audited.
-- `id` exists so audit rows carry a record id; the address is the primary key.
create table if not exists public.crm_email_suppressions (
  email_norm text primary key
    check (email_norm = lower(btrim(email_norm)) and length(email_norm) between 3 and 320 and email_norm like '%@%'),
  id uuid not null default gen_random_uuid() unique,
  reason text not null check (reason in ('unsubscribe', 'bounce', 'complaint', 'manual')),
  campaign_id uuid references public.crm_campaigns (id) on delete set null,
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid() references public.crm_users (id) on delete set null
);
alter table public.crm_email_suppressions enable row level security;

-- ---------------------------------------------------------------------------
-- Grants + RLS. Campaign status/counts/schedule columns are not client-writable;
-- recipients are inserted only by crm_campaign_schedule (GUC crm.campaign_rpc,
-- set by definer/invoker functions only).
-- ---------------------------------------------------------------------------
revoke all on public.crm_campaigns, public.crm_campaign_templates,
  public.crm_campaign_recipients, public.crm_email_suppressions from anon, authenticated;
grant select on public.crm_campaigns, public.crm_campaign_templates,
  public.crm_campaign_recipients, public.crm_email_suppressions to authenticated;
grant insert (name, kind, sender_account_id, segment, product_ids, batch_size, send_interval_ms)
  on public.crm_campaigns to authenticated;
-- Status/counts/schedule columns are updatable only so the invoker schedule RPC
-- can write them; crm_campaigns_guard rejects changes outside the RPCs.
grant update (name, kind, sender_account_id, segment, product_ids, batch_size, send_interval_ms,
              deleted_at, status, counts, scheduled_at, scheduled_by, started_at, finished_at)
  on public.crm_campaigns to authenticated;
grant insert (campaign_id, locale, subject, preheader, body) on public.crm_campaign_templates to authenticated;
grant update (locale, subject, preheader, body) on public.crm_campaign_templates to authenticated;
grant delete on public.crm_campaign_templates to authenticated;
grant insert (campaign_id, contact_id, email_norm, locale)
  on public.crm_campaign_recipients to authenticated;
grant insert (email_norm, reason) on public.crm_email_suppressions to authenticated;
grant delete on public.crm_email_suppressions to authenticated;
grant all on public.crm_campaigns, public.crm_campaign_templates,
  public.crm_campaign_recipients, public.crm_email_suppressions to service_role;

drop policy if exists crm_campaigns_select on public.crm_campaigns;
create policy crm_campaigns_select on public.crm_campaigns
  for select to authenticated
  using (
    (select public.crm_has_permission('campaigns', 'view'))
    and (deleted_at is null or (select public.crm_is_admin()))
  );
drop policy if exists crm_campaigns_insert on public.crm_campaigns;
create policy crm_campaigns_insert on public.crm_campaigns
  for insert to authenticated
  with check (
    (select public.crm_has_permission('campaigns', 'create')) and (select public.crm_can_write())
    and deleted_at is null
  );
-- WITH CHECK allows deleted_at so a draft can be soft-deleted; the guard trigger
-- requires campaigns.delete and a deletable status.
drop policy if exists crm_campaigns_update on public.crm_campaigns;
create policy crm_campaigns_update on public.crm_campaigns
  for update to authenticated
  using (
    (select public.crm_has_permission('campaigns', 'edit')) and (select public.crm_can_write())
    and (deleted_at is null or (select public.crm_is_admin()))
  )
  with check (
    (select public.crm_has_permission('campaigns', 'edit')) and (select public.crm_can_write())
  );

drop policy if exists crm_campaign_templates_select on public.crm_campaign_templates;
create policy crm_campaign_templates_select on public.crm_campaign_templates
  for select to authenticated
  using ((select public.crm_has_permission('campaigns', 'view')));
drop policy if exists crm_campaign_templates_insert on public.crm_campaign_templates;
create policy crm_campaign_templates_insert on public.crm_campaign_templates
  for insert to authenticated
  with check (
    (select public.crm_has_permission('campaigns', 'edit')) and (select public.crm_can_write())
    and exists (
      select 1 from public.crm_campaigns c
      where c.id = campaign_id and c.status = 'draft' and c.deleted_at is null
    )
  );
drop policy if exists crm_campaign_templates_update on public.crm_campaign_templates;
create policy crm_campaign_templates_update on public.crm_campaign_templates
  for update to authenticated
  using (
    (select public.crm_has_permission('campaigns', 'edit')) and (select public.crm_can_write())
    and exists (
      select 1 from public.crm_campaigns c
      where c.id = campaign_id and c.status = 'draft' and c.deleted_at is null
    )
  )
  with check (
    (select public.crm_has_permission('campaigns', 'edit')) and (select public.crm_can_write())
    and exists (
      select 1 from public.crm_campaigns c
      where c.id = campaign_id and c.status = 'draft' and c.deleted_at is null
    )
  );
drop policy if exists crm_campaign_templates_delete on public.crm_campaign_templates;
create policy crm_campaign_templates_delete on public.crm_campaign_templates
  for delete to authenticated
  using (
    (select public.crm_has_permission('campaigns', 'edit')) and (select public.crm_can_write())
    and exists (
      select 1 from public.crm_campaigns c
      where c.id = campaign_id and c.status = 'draft' and c.deleted_at is null
    )
  );

drop policy if exists crm_campaign_recipients_select on public.crm_campaign_recipients;
create policy crm_campaign_recipients_select on public.crm_campaign_recipients
  for select to authenticated
  using (
    (select public.crm_has_permission('campaigns', 'view'))
    and (
      (select public.crm_is_admin())
      or (contact_id is not null and public.crm_can_see_record('contact', contact_id))
    )
  );
drop policy if exists crm_campaign_recipients_insert on public.crm_campaign_recipients;
create policy crm_campaign_recipients_insert on public.crm_campaign_recipients
  for insert to authenticated
  with check (
    coalesce(current_setting('crm.campaign_rpc', true), '') = '1'
    and (select public.crm_has_permission('campaigns', 'edit')) and (select public.crm_can_write())
    and exists (
      select 1 from public.crm_campaigns c
      where c.id = campaign_id and c.status = 'draft' and c.deleted_at is null
    )
  );

drop policy if exists crm_email_suppressions_select on public.crm_email_suppressions;
create policy crm_email_suppressions_select on public.crm_email_suppressions
  for select to authenticated
  using ((select public.crm_has_permission('campaigns', 'view')));
drop policy if exists crm_email_suppressions_insert on public.crm_email_suppressions;
create policy crm_email_suppressions_insert on public.crm_email_suppressions
  for insert to authenticated
  with check (
    reason = 'manual'
    and (select public.crm_has_permission('campaigns', 'edit')) and (select public.crm_can_write())
  );
drop policy if exists crm_email_suppressions_delete on public.crm_email_suppressions;
create policy crm_email_suppressions_delete on public.crm_email_suppressions
  for delete to authenticated
  using (
    reason in ('manual', 'bounce')
    and (select public.crm_has_permission('campaigns', 'delete')) and (select public.crm_can_write())
  );

-- ---------------------------------------------------------------------------
-- Triggers: guard (before meta by name order), meta, audit
-- ---------------------------------------------------------------------------
create or replace function public.crm_campaigns_guard()
returns trigger
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_toggle constant text[] := array['deleted_at', 'deleted_by', 'updated_at', 'updated_by'];
begin
  if public.crm_is_privileged_session()
     or coalesce(current_setting('crm.campaign_rpc', true), '') = '1' then
    return NEW;
  end if;

  -- The sender mailbox must be the caller's own.
  if NEW.sender_account_id is not null
     and (TG_OP = 'INSERT' or NEW.sender_account_id is distinct from OLD.sender_account_id)
     and not exists (
       select 1 from public.crm_email_accounts e
       where e.id = NEW.sender_account_id and e.owner_id = auth.uid() and e.deleted_at is null
     ) then
    raise exception 'sender_not_allowed' using errcode = '42501';
  end if;

  if TG_OP = 'INSERT' then
    NEW.status := 'draft';
    NEW.counts := '{}'::jsonb;
    NEW.scheduled_at := null;
    NEW.scheduled_by := null;
    NEW.started_at := null;
    NEW.finished_at := null;
    return NEW;
  end if;

  if NEW.status is distinct from OLD.status
     or NEW.counts is distinct from OLD.counts
     or NEW.scheduled_at is distinct from OLD.scheduled_at
     or NEW.scheduled_by is distinct from OLD.scheduled_by
     or NEW.started_at is distinct from OLD.started_at
     or NEW.finished_at is distinct from OLD.finished_at then
    raise exception 'campaign_protected_column' using errcode = '42501';
  end if;

  if NEW.deleted_at is not null and OLD.deleted_at is null then
    if not public.crm_has_permission('campaigns', 'delete') then
      raise exception 'Not allowed' using errcode = '42501';
    end if;
    if OLD.status not in ('draft', 'cancelled', 'sent', 'failed') then
      raise exception 'campaign_not_draft' using errcode = 'P0001';
    end if;
  end if;

  if OLD.status <> 'draft'
     and (to_jsonb(NEW) - v_toggle) is distinct from (to_jsonb(OLD) - v_toggle) then
    raise exception 'campaign_not_draft' using errcode = 'P0001';
  end if;
  return NEW;
end;
$$;
revoke all on function public.crm_campaigns_guard() from public, anon, authenticated;

drop trigger if exists trg_crm_campaigns_guard on public.crm_campaigns;
create trigger trg_crm_campaigns_guard
before insert or update on public.crm_campaigns
for each row execute function public.crm_campaigns_guard();
drop trigger if exists trg_crm_campaigns_meta on public.crm_campaigns;
create trigger trg_crm_campaigns_meta
before insert or update on public.crm_campaigns
for each row execute function public.crm_set_record_meta();

-- Queue progress (counts/status churn on every batch) is not audited; user edits
-- and status transitions are.
drop trigger if exists trg_crm_campaigns_audit on public.crm_campaigns;
drop trigger if exists trg_crm_campaigns_audit_ins on public.crm_campaigns;
create trigger trg_crm_campaigns_audit_ins
after insert or delete on public.crm_campaigns
for each row execute function public.crm_audit_trigger('campaign');
drop trigger if exists trg_crm_campaigns_audit_upd on public.crm_campaigns;
create trigger trg_crm_campaigns_audit_upd
after update on public.crm_campaigns
for each row
when ((to_jsonb(OLD) - 'counts' - 'updated_at' - 'updated_by')
      is distinct from (to_jsonb(NEW) - 'counts' - 'updated_at' - 'updated_by'))
execute function public.crm_audit_trigger('campaign');

drop trigger if exists trg_crm_email_suppressions_audit on public.crm_email_suppressions;
create trigger trg_crm_email_suppressions_audit
after insert or update or delete on public.crm_email_suppressions
for each row execute function public.crm_audit_trigger('email_suppression');

-- ---------------------------------------------------------------------------
-- Locale resolution (mirrored by src/lib/crm/campaigns/locale.ts):
-- contact locale if supported; else by country: BR PT AO MZ -> pt-BR; ES and
-- Spanish-speaking LATAM (AR BO CL CO CR CU DO EC SV GQ GT HN MX NI PA PY PE PR
-- UY VE) -> es; CN TW HK MO SG -> zh-CN; anything else -> en.
-- ---------------------------------------------------------------------------
create or replace function public.crm_campaign_locale(p_locale text, p_country text)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select case
    when p_locale in ('en', 'pt-BR', 'es', 'zh-CN') then p_locale
    when upper(coalesce(p_country, '')) in ('BR', 'PT', 'AO', 'MZ') then 'pt-BR'
    when upper(coalesce(p_country, '')) in (
      'ES', 'AR', 'BO', 'CL', 'CO', 'CR', 'CU', 'DO', 'EC', 'SV', 'GQ', 'GT', 'HN',
      'MX', 'NI', 'PA', 'PY', 'PE', 'PR', 'UY', 'VE') then 'es'
    when upper(coalesce(p_country, '')) in ('CN', 'TW', 'HK', 'MO', 'SG') then 'zh-CN'
    else 'en'
  end;
$$;
revoke all on function public.crm_campaign_locale(text, text) from public, anon;
grant execute on function public.crm_campaign_locale(text, text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Audience (security invoker: contacts/accounts RLS decides who is reachable).
-- Segment: { countries[], segments[], industries[], accountTypes[],
-- productInterests[], locales[] }; OR within a filter, AND across, empty = any.
-- One row per matching contact; `excluded` is null for eligible rows (deduped by
-- email) or no_email | suppressed | opt_out.
-- ---------------------------------------------------------------------------
create or replace function public.crm_campaign_audience(p_segment jsonb)
returns table (contact_id uuid, email_norm text, locale text, full_name text, excluded text)
language plpgsql
stable
security invoker
set search_path = public, pg_temp
as $$
#variable_conflict use_column
declare
  v_seg jsonb := coalesce(p_segment, '{}'::jsonb);
  v_countries text[];
  v_segments text[];
  v_industries text[];
  v_types text[];
  v_interests text[];
  v_locales text[];
begin
  if auth.uid() is null or not public.crm_has_permission('campaigns', 'view') then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  if jsonb_typeof(v_seg) <> 'object' then
    raise exception 'invalid_segment' using errcode = '22023';
  end if;
  v_countries := array(select upper(btrim(x)) from jsonb_array_elements_text(v_seg -> 'countries') x);
  v_segments := array(select x from jsonb_array_elements_text(v_seg -> 'segments') x);
  v_industries := array(select x from jsonb_array_elements_text(v_seg -> 'industries') x);
  v_types := array(select x from jsonb_array_elements_text(v_seg -> 'accountTypes') x);
  v_interests := array(select x from jsonb_array_elements_text(v_seg -> 'productInterests') x);
  v_locales := array(select x from jsonb_array_elements_text(v_seg -> 'locales') x);
  if greatest(cardinality(v_countries), cardinality(v_segments), cardinality(v_industries),
              cardinality(v_types), cardinality(v_interests), cardinality(v_locales)) > 50 then
    raise exception 'invalid_segment' using errcode = '22023';
  end if;

  return query
  with base as (
    select c.id as cid,
           nullif(lower(btrim(c.email)), '') as em,
           c.full_name as fname,
           l.loc,
           c.email_opt_out as oo,
           c.created_at as cat
    from public.crm_contacts c
    left join public.crm_accounts a on a.id = c.account_id and a.deleted_at is null
    cross join lateral (
      select public.crm_campaign_locale(c.locale, coalesce(c.country_code, a.country_code)::text) as loc
    ) l
    where c.deleted_at is null
      and (cardinality(v_countries) = 0
           or upper(coalesce(c.country_code, a.country_code)::text) = any (v_countries))
      and (cardinality(v_segments) = 0 or a.segment = any (v_segments))
      and (cardinality(v_industries) = 0 or a.industry = any (v_industries))
      and (cardinality(v_types) = 0 or a.type = any (v_types))
      and (cardinality(v_interests) = 0 or a.product_interests && v_interests)
      and (cardinality(v_locales) = 0 or l.loc = any (v_locales))
  ),
  flagged as (
    select b.*,
           case
             when b.em is null or b.em !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then 'no_email'
             when exists (select 1 from public.crm_email_suppressions s where s.email_norm = b.em) then 'suppressed'
             when b.oo then 'opt_out'
           end as ex
    from base b
  ),
  ranked as (
    select f.*,
           row_number() over (partition by f.em, (f.ex is null) order by f.cat, f.cid) as rn
    from flagged f
  )
  select r.cid, r.em, r.loc, r.fname, r.ex
  from ranked r
  where r.ex is not null or r.rn = 1;
end;
$$;
revoke all on function public.crm_campaign_audience(jsonb) from public, anon;
grant execute on function public.crm_campaign_audience(jsonb) to authenticated, service_role;

create or replace function public.crm_campaign_audience_preview(p_segment jsonb)
returns jsonb
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
  with a as materialized (select * from public.crm_campaign_audience(p_segment))
  select jsonb_build_object(
    'total', (select count(*) from a where a.excluded is null),
    'by_locale', coalesce((
      select jsonb_object_agg(t.locale, t.n)
      from (select a.locale, count(*) as n from a where a.excluded is null group by a.locale) t
    ), '{}'::jsonb),
    'excluded', jsonb_build_object(
      'no_email', (select count(*) from a where a.excluded = 'no_email'),
      'opt_out', (select count(*) from a where a.excluded = 'opt_out'),
      'suppressed', (select count(*) from a where a.excluded = 'suppressed')
    ),
    'sample', coalesce((
      select jsonb_agg(jsonb_build_object(
        'contact_id', s.contact_id, 'name', s.full_name, 'email', s.email_norm, 'locale', s.locale))
      from (
        select * from a where a.excluded is null order by a.full_name, a.contact_id limit 20
      ) s
    ), '[]'::jsonb)
  );
$$;
revoke all on function public.crm_campaign_audience_preview(jsonb) from public, anon;
grant execute on function public.crm_campaign_audience_preview(jsonb) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Schedule (security invoker): snapshots the caller-visible audience.
-- Errors (P0001 unless noted): record_not_found (P0002), campaign_not_draft,
-- en_template_required, sender_required, audience_empty, audience_too_large.
-- ---------------------------------------------------------------------------
create or replace function public.crm_campaign_schedule(p_id uuid, p_at timestamptz default null)
returns jsonb
language plpgsql
volatile
security invoker
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_c public.crm_campaigns%rowtype;
  v_at timestamptz := greatest(coalesce(p_at, now()), now());
  v_total integer;
begin
  if v_uid is null or not public.crm_is_active_user() or not public.crm_can_write()
     or not public.crm_has_permission('campaigns', 'edit') then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  if v_at > now() + interval '1 year' then
    raise exception 'invalid_schedule' using errcode = '22023';
  end if;

  select * into v_c from public.crm_campaigns where id = p_id and deleted_at is null for update;
  if not found then
    raise exception 'record_not_found' using errcode = 'P0002';
  end if;
  if v_c.status <> 'draft' then
    raise exception 'campaign_not_draft' using errcode = 'P0001';
  end if;
  if not exists (
    select 1 from public.crm_campaign_templates t
    where t.campaign_id = p_id and t.locale = 'en'
      and length(trim(t.subject)) > 0 and length(trim(t.body)) > 0
  ) then
    raise exception 'en_template_required' using errcode = 'P0001';
  end if;
  if v_c.sender_account_id is null or not exists (
    select 1 from public.crm_email_accounts e
    where e.id = v_c.sender_account_id and e.owner_id = v_uid and e.enabled and e.deleted_at is null
  ) then
    raise exception 'sender_required' using errcode = 'P0001';
  end if;

  select count(*) into v_total from public.crm_campaign_audience(v_c.segment) a where a.excluded is null;
  if v_total = 0 then
    raise exception 'audience_empty' using errcode = 'P0001';
  end if;
  if v_total > 20000 then
    raise exception 'audience_too_large' using errcode = 'P0001';
  end if;

  perform set_config('crm.campaign_rpc', '1', true);
  insert into public.crm_campaign_recipients (campaign_id, contact_id, email_norm, locale)
  select p_id, a.contact_id, a.email_norm,
         case when exists (
           select 1 from public.crm_campaign_templates t
           where t.campaign_id = p_id and t.locale = a.locale
         ) then a.locale else 'en' end
  from public.crm_campaign_audience(v_c.segment) a
  where a.excluded is null;

  update public.crm_campaigns
  set status = 'scheduled', scheduled_at = v_at, scheduled_by = v_uid,
      started_at = null, finished_at = null,
      counts = jsonb_build_object('total', v_total, 'queued', v_total, 'sending', 0, 'sent', 0,
                                  'failed', 0, 'skipped_suppressed', 0, 'skipped_opt_out', 0)
  where id = p_id;
  perform set_config('crm.campaign_rpc', '', true);

  return jsonb_build_object('total', v_total, 'scheduled_at', v_at);
end;
$$;
revoke all on function public.crm_campaign_schedule(uuid, timestamptz) from public, anon;
grant execute on function public.crm_campaign_schedule(uuid, timestamptz) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Internal: recompute counts and close the campaign. Serialises on the campaign
-- row. Service/definer callers only.
-- ---------------------------------------------------------------------------
create or replace function public.crm_campaign_finalize(p_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_c public.crm_campaigns%rowtype;
  v_prev text := coalesce(current_setting('crm.campaign_rpc', true), '');
  v_counts jsonb;
  v_open integer;
  v_sent integer;
  v_failed integer;
  v_status text;
begin
  select * into v_c from public.crm_campaigns where id = p_id for update;
  if not found then
    return;
  end if;
  select jsonb_build_object(
           'total', count(*),
           'queued', count(*) filter (where r.status = 'queued'),
           'sending', count(*) filter (where r.status = 'sending'),
           'sent', count(*) filter (where r.status = 'sent'),
           'failed', count(*) filter (where r.status = 'failed'),
           'skipped_suppressed', count(*) filter (where r.status = 'skipped_suppressed'),
           'skipped_opt_out', count(*) filter (where r.status = 'skipped_opt_out')),
         count(*) filter (where r.status in ('queued', 'sending')),
         count(*) filter (where r.status = 'sent'),
         count(*) filter (where r.status = 'failed')
  into v_counts, v_open, v_sent, v_failed
  from public.crm_campaign_recipients r
  where r.campaign_id = p_id;

  v_status := v_c.status;
  if v_c.status in ('scheduled', 'sending') and v_open = 0 then
    v_status := case when v_sent = 0 and v_failed > 0 then 'failed' else 'sent' end;
  end if;

  perform set_config('crm.campaign_rpc', '1', true);
  update public.crm_campaigns
  set counts = v_counts,
      status = v_status,
      finished_at = case
        when v_status in ('sent', 'failed') and v_c.status <> v_status then now()
        else finished_at end
  where id = p_id and (counts is distinct from v_counts or status is distinct from v_status);
  perform set_config('crm.campaign_rpc', v_prev, true);
end;
$$;
revoke all on function public.crm_campaign_finalize(uuid) from public, anon, authenticated;
grant execute on function public.crm_campaign_finalize(uuid) to service_role;

-- Cancel (definer: the caller has no write access to status columns). Rows already
-- claimed ('sending') may still go out; nothing new is claimed afterwards.
create or replace function public.crm_campaign_cancel(p_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_c public.crm_campaigns%rowtype;
begin
  if auth.uid() is null or not public.crm_is_active_user() or not public.crm_can_write()
     or not public.crm_has_permission('campaigns', 'edit') then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  select * into v_c from public.crm_campaigns where id = p_id and deleted_at is null for update;
  if not found then
    raise exception 'record_not_found' using errcode = 'P0002';
  end if;
  if v_c.status not in ('scheduled', 'sending') then
    raise exception 'campaign_not_cancellable' using errcode = 'P0001';
  end if;
  perform set_config('crm.campaign_rpc', '1', true);
  update public.crm_campaigns set status = 'cancelled', finished_at = now() where id = p_id;
  perform public.crm_campaign_finalize(p_id);
  perform set_config('crm.campaign_rpc', '', true);
  return jsonb_build_object('status', 'cancelled');
end;
$$;
revoke all on function public.crm_campaign_cancel(uuid) from public, anon;
grant execute on function public.crm_campaign_cancel(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Send queue (service role only)
-- ---------------------------------------------------------------------------

-- Claims up to least(p_limit, campaign.batch_size) recipients of ONE due campaign
-- (p_campaign_id, or the oldest due one). Suppressed / opted-out rows are closed
-- here and not returned. Returns
-- { campaign_id, sender_account_id, scheduled_by, send_interval_ms, product_ids,
--   recipients: [{ id, contact_id, email, locale, attempts, unsubscribe_token,
--                  first_name, last_name, account_name }] }.
create or replace function public.crm_campaign_claim_batch(
  p_campaign_id uuid default null, p_limit integer default 50
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_lim integer := least(greatest(coalesce(p_limit, 50), 1), 200);
  v_stale constant interval := interval '10 minutes';
  v_c record;
  v_rows jsonb;
  v_failed uuid[];
  v_id uuid;
begin
  -- Expired leases that already used all attempts end as failed.
  select coalesce(array_agg(distinct r.campaign_id), '{}') into v_failed
  from public.crm_campaign_recipients r
  join public.crm_campaigns c on c.id = r.campaign_id
  where r.status = 'sending' and r.claimed_at < now() - v_stale and r.attempts >= 3
    and c.deleted_at is null and c.status in ('scheduled', 'sending')
    and (p_campaign_id is null or c.id = p_campaign_id);
  if cardinality(v_failed) > 0 then
    update public.crm_campaign_recipients r
    set status = 'failed', last_error = 'lease_expired', claimed_at = null
    where r.campaign_id = any (v_failed)
      and r.status = 'sending' and r.claimed_at < now() - v_stale and r.attempts >= 3;
    foreach v_id in array v_failed loop
      perform public.crm_campaign_finalize(v_id);
    end loop;
  end if;

  select c.id, c.batch_size, c.sender_account_id, c.scheduled_by, c.send_interval_ms, c.product_ids
  into v_c
  from public.crm_campaigns c
  where c.deleted_at is null and c.status in ('scheduled', 'sending') and c.scheduled_at <= now()
    and (p_campaign_id is null or c.id = p_campaign_id)
    and exists (
      select 1 from public.crm_campaign_recipients r
      where r.campaign_id = c.id
        and ((r.status = 'queued' and r.next_attempt_at <= now())
             or (r.status = 'sending' and r.claimed_at < now() - v_stale))
    )
  order by c.scheduled_at, c.id
  limit 1;

  if v_c.id is null then
    return jsonb_build_object('campaign_id', null, 'recipients', '[]'::jsonb);
  end if;

  -- First claim moves scheduled -> sending (conditional, so no lock once sending).
  perform set_config('crm.campaign_rpc', '1', true);
  update public.crm_campaigns
  set status = 'sending', started_at = coalesce(started_at, now())
  where id = v_c.id and status = 'scheduled';
  perform set_config('crm.campaign_rpc', '', true);

  with picked as (
    select r.id
    from public.crm_campaign_recipients r
    where r.campaign_id = v_c.id
      and ((r.status = 'queued' and r.next_attempt_at <= now())
           or (r.status = 'sending' and r.claimed_at < now() - v_stale and r.attempts < 3))
    order by r.created_at, r.id
    limit least(v_lim, v_c.batch_size)
    for update skip locked
  ),
  chk as (
    select r.id,
           case
             when exists (select 1 from public.crm_email_suppressions s where s.email_norm = r.email_norm)
               then 'skipped_suppressed'
             when exists (
               select 1 from public.crm_contacts ct
               where ct.deleted_at is null and ct.email_opt_out and lower(btrim(ct.email)) = r.email_norm
             ) then 'skipped_opt_out'
           end as skip,
           replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '') as tok
    from public.crm_campaign_recipients r
    join picked p on p.id = r.id
  ),
  upd as (
    update public.crm_campaign_recipients r
    set status = coalesce(k.skip, 'sending'),
        claimed_at = case when k.skip is null then now() end,
        attempts = r.attempts + case when k.skip is null then 1 else 0 end
    from chk k
    where r.id = k.id
    returning r.id, r.status, r.contact_id, r.email_norm, r.locale, r.attempts, k.tok
  ),
  issued as (
    insert into public.crm_campaign_unsubscribe_tokens (token_hash, recipient_id)
    select encode(sha256(convert_to(k.tok, 'UTF8')), 'hex'), k.id
    from chk k
    where k.skip is null
    returning 1
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', u.id, 'contact_id', u.contact_id, 'email', u.email_norm, 'locale', u.locale,
           'attempts', u.attempts, 'unsubscribe_token', u.tok,
           'first_name', ct.first_name, 'last_name', ct.last_name, 'account_name', a.name)
         order by u.id), '[]'::jsonb)
  into v_rows
  from upd u
  left join public.crm_contacts ct on ct.id = u.contact_id
  left join public.crm_accounts a on a.id = ct.account_id
  where u.status = 'sending';

  perform public.crm_campaign_finalize(v_c.id);

  return jsonb_build_object(
    'campaign_id', v_c.id,
    'sender_account_id', v_c.sender_account_id,
    'scheduled_by', v_c.scheduled_by,
    'send_interval_ms', v_c.send_interval_ms,
    'product_ids', to_jsonb(v_c.product_ids),
    'recipients', v_rows);
end;
$$;
revoke all on function public.crm_campaign_claim_batch(uuid, integer) from public, anon, authenticated;
grant execute on function public.crm_campaign_claim_batch(uuid, integer) to service_role;

-- p_results: [{ id, outcome: 'sent'|'retry'|'failed', message_id?, error?, retry_after_seconds? }].
-- Only rows still 'sending' change. 'retry' re-queues (after a delay) until 3 attempts.
create or replace function public.crm_campaign_record_results(p_results jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_item jsonb;
  v_updated integer := 0;
  v_n integer;
  v_cids uuid[] := '{}';
  v_cid uuid;
  v_outcome text;
begin
  if p_results is null or jsonb_typeof(p_results) <> 'array' or jsonb_array_length(p_results) > 500 then
    raise exception 'invalid_results' using errcode = '22023';
  end if;
  for v_item in select * from jsonb_array_elements(p_results) loop
    v_outcome := v_item ->> 'outcome';
    if v_outcome not in ('sent', 'retry', 'failed') or (v_item ->> 'id') is null then
      raise exception 'invalid_results' using errcode = '22023';
    end if;
    update public.crm_campaign_recipients r
    set status = case
          when v_outcome = 'sent' then 'sent'
          when v_outcome = 'retry' and r.attempts < 3 then 'queued'
          else 'failed' end,
        sent_at = case when v_outcome = 'sent' then now() else r.sent_at end,
        message_id = case when v_outcome = 'sent' then left(v_item ->> 'message_id', 255) else r.message_id end,
        last_error = case when v_outcome = 'sent' then null else left(v_item ->> 'error', 500) end,
        next_attempt_at = case
          when v_outcome = 'retry' and r.attempts < 3 then now() + make_interval(
            secs => least(greatest(coalesce((v_item ->> 'retry_after_seconds')::integer, 300), 30), 3600))
          else r.next_attempt_at end,
        claimed_at = null
    where r.id = (v_item ->> 'id')::uuid and r.status = 'sending'
    returning r.campaign_id into v_cid;
    get diagnostics v_n = row_count;
    if v_n > 0 then
      v_updated := v_updated + v_n;
      if not (v_cid = any (v_cids)) then
        v_cids := v_cids || v_cid;
      end if;
    end if;
  end loop;
  foreach v_cid in array v_cids loop
    perform public.crm_campaign_finalize(v_cid);
  end loop;
  return jsonb_build_object('updated', v_updated);
end;
$$;
revoke all on function public.crm_campaign_record_results(jsonb) from public, anon, authenticated;
grant execute on function public.crm_campaign_record_results(jsonb) to service_role;

-- Fails every unsent recipient (e.g. sender mailbox disabled or deleted).
create or replace function public.crm_campaign_fail(p_campaign_id uuid, p_error text)
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
begin
  update public.crm_campaign_recipients r
  set status = 'failed', last_error = left(coalesce(p_error, 'failed'), 500), claimed_at = null
  where r.campaign_id = p_campaign_id and r.status in ('queued', 'sending');
  perform public.crm_campaign_finalize(p_campaign_id);
end;
$$;
revoke all on function public.crm_campaign_fail(uuid, text) from public, anon, authenticated;
grant execute on function public.crm_campaign_fail(uuid, text) to service_role;

-- Unsubscribe by token hash. Unknown/malformed hashes return found=false (the
-- endpoint answers identically). Idempotent.
create or replace function public.crm_campaign_unsubscribe_lookup(p_token_hash text)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(
    (select jsonb_build_object('found', true, 'locale', r.locale)
     from public.crm_campaign_unsubscribe_tokens t
     join public.crm_campaign_recipients r on r.id = t.recipient_id
     where p_token_hash ~ '^[0-9a-f]{64}$' and t.token_hash = p_token_hash),
    jsonb_build_object('found', false));
$$;
revoke all on function public.crm_campaign_unsubscribe_lookup(text) from public, anon, authenticated;
grant execute on function public.crm_campaign_unsubscribe_lookup(text) to service_role;

create or replace function public.crm_campaign_unsubscribe(p_token_hash text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_r record;
  v_prev jsonb;
begin
  if p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('found', false);
  end if;
  select r.email_norm, r.campaign_id, r.locale into v_r
  from public.crm_campaign_unsubscribe_tokens t
  join public.crm_campaign_recipients r on r.id = t.recipient_id
  where t.token_hash = p_token_hash;
  if not found then
    return jsonb_build_object('found', false);
  end if;
  insert into public.crm_email_suppressions (email_norm, reason, campaign_id)
  values (v_r.email_norm, 'unsubscribe', v_r.campaign_id)
  on conflict (email_norm) do update
    set reason = 'unsubscribe', campaign_id = excluded.campaign_id
    where crm_email_suppressions.reason in ('manual', 'bounce');
  -- Attribute the opt-out to automation, not to a staff user.
  v_prev := public.crm_automation_begin(jsonb_build_object('kind', 'unsubscribe'));
  update public.crm_contacts
  set email_opt_out = true
  where deleted_at is null and not email_opt_out and lower(btrim(email)) = v_r.email_norm;
  perform public.crm_automation_end(v_prev);
  return jsonb_build_object('found', true, 'locale', v_r.locale);
end;
$$;
revoke all on function public.crm_campaign_unsubscribe(text) from public, anon, authenticated;
grant execute on function public.crm_campaign_unsubscribe(text) to service_role;
