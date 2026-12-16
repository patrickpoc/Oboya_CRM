-- XBB import: a merge (or retry fallback) into a pooled account returns the row code 'pooled'
-- instead of writing. Same function as 20261205000000_crm_xbb_import.sql except for the two
-- marked lines. Idempotent (create or replace); grants re-asserted.
set local lock_timeout = '5s';

create or replace function public.crm_import_accounts_batch(p_rows jsonb, p_entity_id uuid)
returns jsonb
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_row jsonb;
  v_f jsonb;
  v_c jsonb;
  v_key text;
  v_action text;
  v_ref text;
  v_owner uuid;
  v_acc uuid;
  v_old public.crm_accounts%rowtype;
  v_created boolean;
  v_filled text[];
  v_ref_set boolean;
  v_contacts_created int;
  v_contacts_skipped int;
  v_results jsonb := '[]'::jsonb;
  v_code text;
  v_state text;
  v_msg text;
  n_website text; n_phone text; n_email text; n_cc text; n_street text; n_city text;
  n_state text; n_postal text; n_bcc text; n_desc text;
  c_first text; c_last text; c_email text; c_full text;
begin
  if not public.crm_has_permission('setup_import', 'create') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  -- The importer must be an active user whose role sees everything.
  if not exists (
    select 1
    from public.crm_users u
    join public.crm_roles r on r.id = u.role
    where u.id = auth.uid() and u.status = 'active' and r.visibility_scope = 'all'
  ) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_entity_id is not null
     and not exists (select 1 from public.crm_entities where id = p_entity_id and active) then
    raise exception 'invalid entity' using errcode = '22023';
  end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) > 25 then
    raise exception 'batch too large' using errcode = '22023';
  end if;

  for v_row in select value from jsonb_array_elements(p_rows) loop
    v_key := v_row ->> 'clientKey';
    v_f := coalesce(v_row -> 'fields', '{}'::jsonb);
    v_action := v_row ->> 'action';
    v_ref := nullif(btrim(v_row ->> 'externalRef'), '');
    v_owner := null; v_acc := null; v_created := false; v_filled := '{}'; v_ref_set := false;
    v_contacts_created := 0; v_contacts_skipped := 0;

    begin
      v_owner := (v_row ->> 'ownerId')::uuid;
      if v_action not in ('create', 'merge') or v_ref is null then
        raise exception 'failed' using errcode = 'P0001';
      end if;
      if not exists (select 1 from public.crm_users where id = v_owner and status = 'active') then
        raise exception 'invalid_owner' using errcode = 'P0001';
      end if;
      if jsonb_typeof(v_row -> 'contacts') = 'array' and jsonb_array_length(v_row -> 'contacts') > 30 then
        raise exception 'failed' using errcode = 'P0001';
      end if;

      if v_action = 'merge' then
        select * into v_old from public.crm_accounts
        where id = (v_row ->> 'matchId')::uuid and deleted_at is null
        for update;
        if not found then raise exception 'match_not_found' using errcode = 'P0001'; end if;
        v_acc := v_old.id;
      else
        insert into public.crm_accounts (
          name, type, country_code, billing_country_code, website, phone, email,
          billing_street, billing_city, billing_state, billing_postal_code,
          description, external_ref, owner_id
        ) values (
          btrim(v_f ->> 'name'), v_f ->> 'type',
          nullif(v_f ->> 'countryCode', ''), nullif(v_f ->> 'billingCountryCode', ''),
          nullif(btrim(v_f ->> 'website'), ''), nullif(btrim(v_f ->> 'phone'), ''),
          nullif(btrim(v_f ->> 'email'), ''),
          nullif(btrim(v_f ->> 'billingStreet'), ''), nullif(btrim(v_f ->> 'billingCity'), ''),
          nullif(btrim(v_f ->> 'billingState'), ''), nullif(btrim(v_f ->> 'billingPostalCode'), ''),
          nullif(btrim(v_f ->> 'description'), ''), v_ref, v_owner
        )
        on conflict (external_ref) where external_ref is not null and deleted_at is null do nothing
        returning id into v_acc;

        if v_acc is not null then
          v_created := true;
        else
          -- Only a retry by the same importer may take over the holder; an
          -- account pre-claimed by anyone else is reported as a duplicate.
          select * into v_old from public.crm_accounts
          where external_ref = v_ref and deleted_at is null and created_by = auth.uid()
            and owner_id = v_owner
          for update;
          if not found then raise exception 'duplicate' using errcode = 'P0001'; end if;
          v_acc := v_old.id;
        end if;
      end if;

      if not v_created then
        if v_old.pooled_at is not null then raise exception 'pooled' using errcode = 'P0001'; end if; -- added
        n_website := public.crm_import_fill(v_old.website, nullif(btrim(v_f ->> 'website'), ''));
        n_phone   := public.crm_import_fill(v_old.phone, nullif(btrim(v_f ->> 'phone'), ''));
        n_email   := public.crm_import_fill(v_old.email, nullif(btrim(v_f ->> 'email'), ''));
        n_cc      := public.crm_import_fill(v_old.country_code::text, nullif(v_f ->> 'countryCode', ''));
        n_street  := public.crm_import_fill(v_old.billing_street, nullif(btrim(v_f ->> 'billingStreet'), ''));
        n_city    := public.crm_import_fill(v_old.billing_city, nullif(btrim(v_f ->> 'billingCity'), ''));
        n_state   := public.crm_import_fill(v_old.billing_state, nullif(btrim(v_f ->> 'billingState'), ''));
        n_postal  := public.crm_import_fill(v_old.billing_postal_code, nullif(btrim(v_f ->> 'billingPostalCode'), ''));
        n_bcc     := public.crm_import_fill(v_old.billing_country_code::text, nullif(v_f ->> 'billingCountryCode', ''));
        n_desc    := public.crm_import_fill(v_old.description, nullif(btrim(v_f ->> 'description'), ''));

        if n_website is distinct from v_old.website then v_filled := array_append(v_filled, 'website'::text); end if;
        if n_phone   is distinct from v_old.phone then v_filled := array_append(v_filled, 'phone'::text); end if;
        if n_email   is distinct from v_old.email then v_filled := array_append(v_filled, 'email'::text); end if;
        if n_cc      is distinct from v_old.country_code::text then v_filled := array_append(v_filled, 'country_code'::text); end if;
        if n_street  is distinct from v_old.billing_street then v_filled := array_append(v_filled, 'billing_street'::text); end if;
        if n_city    is distinct from v_old.billing_city then v_filled := array_append(v_filled, 'billing_city'::text); end if;
        if n_state   is distinct from v_old.billing_state then v_filled := array_append(v_filled, 'billing_state'::text); end if;
        if n_postal  is distinct from v_old.billing_postal_code then v_filled := array_append(v_filled, 'billing_postal_code'::text); end if;
        if n_bcc     is distinct from v_old.billing_country_code::text then v_filled := array_append(v_filled, 'billing_country_code'::text); end if;
        if n_desc    is distinct from v_old.description then v_filled := array_append(v_filled, 'description'::text); end if;

        v_ref_set := v_old.external_ref is null
          and not exists (
            select 1 from public.crm_accounts a
            where a.external_ref = v_ref and a.deleted_at is null and a.id <> v_acc
          );

        if cardinality(v_filled) > 0 or v_ref_set then
          -- name, type, owner_id, parent_account_id, segment, industry and tax_id are never touched.
          update public.crm_accounts set
            website = n_website, phone = n_phone, email = n_email,
            country_code = n_cc, billing_street = n_street, billing_city = n_city,
            billing_state = n_state, billing_postal_code = n_postal,
            billing_country_code = n_bcc, description = n_desc,
            external_ref = case when v_ref_set then v_ref else external_ref end
          where id = v_acc and deleted_at is null;
          if not found then raise exception 'forbidden' using errcode = 'P0001'; end if;
        end if;
      end if;

      if p_entity_id is not null
         and not exists (select 1 from public.crm_account_entities where account_id = v_acc) then
        insert into public.crm_account_entities (account_id, entity_id, is_primary)
        values (v_acc, p_entity_id, true);
      end if;

      -- Contacts: owner and country follow the account as it is now.
      select owner_id, country_code::text into v_owner, n_cc from public.crm_accounts where id = v_acc;
      for v_c in select value from jsonb_array_elements(coalesce(v_row -> 'contacts', '[]'::jsonb)) loop
        c_first := nullif(btrim(v_c ->> 'firstName'), '');
        c_last := btrim(v_c ->> 'lastName');
        c_email := lower(nullif(btrim(v_c ->> 'email'), ''));
        c_full := lower(trim(coalesce(c_first, '') || ' ' || c_last));
        if exists (
          select 1 from public.crm_contacts k
          where k.account_id = v_acc and k.deleted_at is null
            and ((c_email is not null and lower(k.email) = c_email) or lower(k.full_name) = c_full)
        ) then
          v_contacts_skipped := v_contacts_skipped + 1;
        else
          insert into public.crm_contacts (
            account_id, first_name, last_name, email, phone, mobile, title, department,
            country_code, description, owner_id
          ) values (
            v_acc, c_first, c_last, c_email,
            nullif(btrim(v_c ->> 'phone'), ''), nullif(btrim(v_c ->> 'mobile'), ''),
            nullif(btrim(v_c ->> 'title'), ''), nullif(btrim(v_c ->> 'department'), ''),
            n_cc, nullif(btrim(v_c ->> 'description'), ''), v_owner
          );
          v_contacts_created := v_contacts_created + 1;
        end if;
      end loop;

      v_results := v_results || jsonb_build_array(jsonb_build_object(
        'clientKey', v_key,
        'status', case
          when v_created then 'created'
          when cardinality(v_filled) > 0 or v_ref_set or v_contacts_created > 0 then 'updated'
          else 'unchanged' end,
        'accountId', v_acc,
        'contactsCreated', v_contacts_created,
        'contactsSkipped', v_contacts_skipped,
        'filledFields', to_jsonb(v_filled),
        'errorCode', null
      ));
    exception when others then
      get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
      v_code := case
        when v_msg in ('invalid_owner', 'match_not_found', 'forbidden', 'duplicate', 'pooled', 'failed') then v_msg
        when v_state = '42501' then 'forbidden'
        when v_state = '23505' then 'duplicate'
        when v_state like '22%' or v_state like '23%' or v_state = 'P0001' then 'constraint'
        else 'failed' end;
      v_results := v_results || jsonb_build_array(jsonb_build_object(
        'clientKey', v_key,
        'status', 'error',
        'accountId', null,
        'contactsCreated', 0,
        'contactsSkipped', 0,
        'filledFields', '[]'::jsonb,
        'errorCode', v_code
      ));
    end;
  end loop;

  return v_results;
end;
$$;

revoke all on function public.crm_import_accounts_batch(jsonb, uuid) from public, anon;
grant execute on function public.crm_import_accounts_batch(jsonb, uuid) to authenticated;
