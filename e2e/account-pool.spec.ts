// Account pool flow through the real UI (needs the demo seed, DEMO_PASSWORD and the
// account-pool migration). A temporary super_admin enables the policy (warn >= release is
// rejected), a pooled account is seeded with the service role and locked for its former
// owner (Lucas); Lucas sees the locked banner and requests a reclaim, his manager (Ricardo)
// approves from /accounts/pool?tab=requests and Lucas reads the decision in the bell.
// Repeated at 375px. Data is named "E2E Pool <rand>" and cleaned in afterAll.
import { randomBytes } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { expect, test, type Page } from "@playwright/test";
import { DEMO_EMAILS, requireEnv } from "../tests/support/env";

const RAND = randomBytes(4).toString("hex");
const NAME = `E2E Pool ${RAND}`;
const ADMIN_EMAIL = `e2e-pool-admin-${RAND}@example.com`;
const ADMIN_PASSWORD = `Pw-${randomBytes(9).toString("hex")}`;

let db: SupabaseClient;
let adminId: string | null = null;
let lucasId = "";
let settingsBefore: Record<string, unknown> | null = null;
const accountIds: string[] = [];

async function login(page: Page, baseURL: string | undefined, email: string, password: string) {
  await page.context().clearCookies();
  await page.context().addCookies([{ name: "NEXT_LOCALE", value: "en", url: baseURL ?? "http://127.0.0.1:3100" }]);
  await page.goto("/login");
  await page.waitForLoadState("networkidle");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL(/\/dashboard/);
}

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
}

/** Seeds a pooled account whose former owner (Lucas) is locked out for six months. */
async function seedPooledAccount(suffix: string) {
  const name = `${NAME} ${suffix}`;
  const pooledAt = new Date().toISOString();
  const account = await db
    .from("crm_accounts")
    .insert({ name, owner_id: null, pooled_at: pooledAt, pool_former_owner_id: lucasId, pool_reason: "inactivity", created_by: lucasId })
    .select("id")
    .single();
  if (account.error) throw new Error(`pooled account: ${account.error.message}`);
  accountIds.push(account.data.id);
  const until = new Date(Date.now() + 180 * 86_400_000).toISOString();
  const lock = await db
    .from("crm_account_reclaim_locks")
    .insert({ account_id: account.data.id, user_id: lucasId, released_at: pooledAt, locked_until: until });
  if (lock.error) throw new Error(`lock: ${lock.error.message}`);
  return { id: account.data.id as string, name };
}

test.beforeAll(async () => {
  db = createClient(requireEnv("NEXT_PUBLIC_SUPABASE_URL"), requireEnv("SUPABASE_SERVICE_ROLE_KEY"), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const created = await db.auth.admin.createUser({
    email: ADMIN_EMAIL,
    password: ADMIN_PASSWORD,
    email_confirm: true,
    user_metadata: { full_name: "E2E Pool Admin" },
  });
  if (created.error || !created.data.user) throw new Error(`temp admin: ${created.error?.message}`);
  adminId = created.data.user.id;
  const profile = await db
    .from("crm_users")
    .upsert({ id: adminId, email: ADMIN_EMAIL, full_name: "E2E Pool Admin", role: "super_admin", status: "active", locale: "en" }, { onConflict: "id" });
  if (profile.error) throw new Error(`temp admin profile: ${profile.error.message}`);

  const lucas = await db.from("crm_users").select("id").eq("email", DEMO_EMAILS.lucas).single();
  if (lucas.error) throw new Error(`lucas: ${lucas.error.message}`);
  lucasId = lucas.data.id;

  const settings = await db.from("crm_account_pool_settings").select("*").limit(1).single();
  settingsBefore = settings.data ?? null;
});

test.afterAll(async () => {
  if (accountIds.length) {
    await db.from("crm_account_claim_requests").delete().in("account_id", accountIds);
    await db.from("crm_account_reclaim_locks").delete().in("account_id", accountIds);
    await db.from("crm_accounts").delete().in("id", accountIds);
  }
  if (settingsBefore) {
    await db
      .from("crm_account_pool_settings")
      .update({
        enabled: settingsBefore.enabled,
        warn_after_months: settingsBefore.warn_after_months,
        release_after_months: settingsBefore.release_after_months,
        lock_months: settingsBefore.lock_months,
        notify_manager_on_release: settingsBefore.notify_manager_on_release,
        active_since: settingsBefore.active_since,
      })
      .eq("id", true);
  }
  if (adminId) await db.from("crm_users").delete().eq("id", adminId);
  if (adminId) await db.auth.admin.deleteUser(adminId);
});

/** Lucas (locked former owner) requests a reclaim; Ricardo approves; Lucas reads the bell. */
async function requestAndApprove(page: Page, baseURL: string | undefined, suffix: string) {
  const account = await seedPooledAccount(suffix);
  const password = requireEnv("DEMO_PASSWORD");

  await login(page, baseURL, DEMO_EMAILS.lucas, password);
  await page.goto("/accounts/pool");
  await expect(page.getByText(account.name, { exact: true })).toBeVisible();
  await expectNoHorizontalScroll(page);
  await page.getByRole("button", { name: /Request reclaim/ }).first().click();
  await page.getByLabel("Reason").fill("I still own this relationship");
  await page.getByRole("button", { name: /^(Send|Submit|Request reclaim)$/ }).last().click();

  await login(page, baseURL, DEMO_EMAILS.ricardo, password);
  await page.goto("/accounts/pool?tab=requests");
  await expect(page.getByText(account.name, { exact: true })).toBeVisible();
  await expectNoHorizontalScroll(page);
  await page.getByRole("button", { name: "Approve" }).first().click();
  await page.getByRole("button", { name: "Approve" }).last().click();

  await login(page, baseURL, DEMO_EMAILS.lucas, password);
  await page.getByRole("button", { name: /^Notifications/ }).click();
  await expect(page.getByRole("dialog", { name: "Notifications" }).getByText(account.name).first()).toBeVisible();
  await expectNoHorizontalScroll(page);
}

test.describe.serial("account pool", () => {
  test("admin validates and saves the policy, a locked owner is approved by the manager", async ({ page, baseURL }) => {
    await login(page, baseURL, ADMIN_EMAIL, ADMIN_PASSWORD);
    await page.goto("/automation?tab=account-pool");
    await expect(page.getByRole("heading", { name: "Automation", level: 1 })).toBeVisible();

    await page.getByLabel("Warn the owner after (months)").fill("7");
    await expect(page.getByRole("alert").filter({ hasText: "warning must come before" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Save", exact: true })).toBeDisabled();

    await page.getByLabel("Warn the owner after (months)").fill("5");
    await page.getByLabel("Return to pool after (months)").fill("6");
    await page.getByLabel("Return inactive accounts to the pool").check();
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText("Account pool settings saved")).toBeVisible();

    await requestAndApprove(page, baseURL, "desktop");
  });

  test.describe("mobile 375px", () => {
    test.use({ viewport: { width: 375, height: 812 } });

    test("settings tab fits and the request flow works", async ({ page, baseURL }) => {
      await login(page, baseURL, ADMIN_EMAIL, ADMIN_PASSWORD);
      await page.goto("/automation?tab=account-pool");
      await expect(page.getByLabel("Return to pool after (months)")).toBeVisible();
      await expectNoHorizontalScroll(page);

      await requestAndApprove(page, baseURL, "mobile");
    });
  });
});
