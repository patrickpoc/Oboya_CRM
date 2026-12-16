-- Opportunity product category: one admin-managed picklist value per opportunity (feeds the 12-month forecast).
-- Idempotent; no policy changes (existing audit/meta triggers and RLS cover the new column).
set local lock_timeout = '5s';
set local search_path = public, extensions;

alter table public.crm_opportunities
  add column if not exists product_category text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'crm_opportunities_product_category_check'
      and conrelid = 'public.crm_opportunities'::regclass
  ) then
    alter table public.crm_opportunities
      add constraint crm_opportunities_product_category_check
      check (product_category is null or product_category ~ '^[a-z0-9][a-z0-9_-]{0,39}$');
  end if;
end
$$;

create index if not exists crm_opportunities_category_idx
  on public.crm_opportunities (product_category)
  where deleted_at is null;

insert into public.crm_picklist_values (picklist, value, label, sort_order)
values
  ('product_category', 'pots',     'Pots',     10),
  ('product_category', 'buckets',  'Buckets',  20),
  ('product_category', 'trays',    'Trays',    30),
  ('product_category', 'sleeves',  'Sleeves',  40),
  ('product_category', 'machines', 'Machines', 50),
  ('product_category', 'other',    'Other',    90)
on conflict (picklist, value) do nothing;
