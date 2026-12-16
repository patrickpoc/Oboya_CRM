-- Verifies the signed-in user's current password inside the database, so the
-- change-password route needs no GoTrue password grant (which Supabase CAPTCHA
-- would gate). Rate limited (5 per 15 minutes per user); over the limit it
-- raises 'rate_limited' with SQLSTATE P0429. Only ever reads the caller's own
-- auth.users row. Accounts without a bcrypt hash (e.g. Casdoor-only) get false.
create or replace function public.crm_verify_current_password(p_password text)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_hash text;
begin
  if v_uid is null then
    return false;
  end if;
  if not public.crm_is_active_user() then
    return false;
  end if;
  if not public.crm_rate_limit_hit('change_password', 5, 900) then
    raise exception 'rate_limited' using errcode = 'P0429';
  end if;
  select u.encrypted_password into v_hash from auth.users u where u.id = v_uid;
  if v_hash is null or v_hash = '' or v_hash not like '$2%' or p_password is null then
    return false;
  end if;
  return extensions.crypt(p_password, v_hash) = v_hash;
end;
$$;

revoke all on function public.crm_verify_current_password(text) from public, anon;
grant execute on function public.crm_verify_current_password(text) to authenticated;
