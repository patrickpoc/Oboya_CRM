/**
 * For the DB tests written before the country wall (migration 20261216000000): they seed records with
 * the service role / superuser and no country. This puts every non-admin user in Brazil (as the
 * migration's backfill does for existing users) and files every new record that has no country under
 * Brazil, so those tests keep testing what they test. Run it once the users have their roles.
 * The wall itself is tested in country-access-db.test.ts.
 */
export const BRAZIL_FIXTURE_SQL = `
  insert into crm_user_countries (user_id, country_code, is_default)
    select id, 'BR', true from crm_users where role <> 'super_admin'
    on conflict (user_id, country_code) do nothing;

  create or replace function test_country_cc() returns trigger language plpgsql as $f$
  begin NEW.country_code := coalesce(NEW.country_code, 'BR'); return NEW; end $f$;
  create or replace function test_country_market() returns trigger language plpgsql as $f$
  begin NEW.market := coalesce(NEW.market, 'BR'); return NEW; end $f$;

  create trigger trg_aaa_test_country before insert on crm_accounts for each row execute function test_country_cc();
  create trigger trg_aaa_test_country before insert on crm_leads for each row execute function test_country_cc();
  create trigger trg_aaa_test_country before insert on crm_contacts for each row execute function test_country_cc();
  create trigger trg_aaa_test_country before insert on crm_opportunities for each row execute function test_country_market();
  create trigger trg_aaa_test_country before insert on crm_activities for each row execute function test_country_market();
  create trigger trg_aaa_test_country before insert on crm_cases for each row execute function test_country_market();
`;