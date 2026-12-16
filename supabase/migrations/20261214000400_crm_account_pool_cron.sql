-- Schedule the account-pool runner daily at 02:15 with pg_cron. pg_cron is
-- optional: without it the daily Vercel cron (/api/crm/automation/cron) also
-- calls the runner. Same job name = upsert, so re-running cannot duplicate it.
-- No begin/commit; idempotent.

do $cron$
begin
  begin
    create extension if not exists pg_cron with schema pg_catalog;
  exception when others then
    raise notice 'pg_cron unavailable; the account pool runs only from the daily Vercel cron';
  end;
end
$cron$;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule(
      'crm-account-pool-run',
      '15 2 * * *',
      $cmd$select public.crm_run_account_pool(now(), 'pg_cron', null);$cmd$
    );
  else
    raise notice 'pg_cron not installed; crm-account-pool-run not scheduled';
  end if;
exception when others then
  raise notice 'pg_cron scheduling skipped: %', sqlerrm;
end;
$$;
