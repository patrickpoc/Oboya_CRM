// Campaigns through the real UI (needs the demo seed, DEMO_PASSWORD and the campaigns
// migration). A rep (Lucas) has no `campaigns` permission: no nav item, /campaigns is
// access-denied. A temporary super_admin creates a draft, sees an audience count, saves an
// English template and reloads it. Repeated at 375px. Data is named "E2E Campaign <rand>"
// and removed in afterAll (the temp admin owns it).
import { randomBytes } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { expect, test, type Page } from "@playwright/test";
import { DEMO_EMAILS, requireEnv } from "../tests/support/env";

const RAND = randomBytes(4).toString("hex");
const NAME = `E2E Campaign ${RAND}`;
const ADMIN_EMAIL = `e2e-campaigns-admin-${RAND}@example.com`;
const ADMIN_PASSWORD = `Pw-${randomBytes(9).toString("hex")}`;

let db: SupabaseClient;
let adminId: string | null = null;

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

test.beforeAll(async () => {
  db = createClient(requireEnv("NEXT_PUBLIC_SUPABASE_URL"), requireEnv("SUPABASE_SERVICE_ROLE_KEY"), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const created = await db.auth.admin.createUser({
    email: ADMIN_EMAIL,
    password: ADMIN_PASSWORD,
    email_confirm: true,
    user_metadata: { full_name: "E2E Campaigns Admin" },
  });
  if (created.error || !created.data.user) throw new Error(`temp admin: ${created.error?.message}`);
  adminId = created.data.user.id;
  const profile = await db
    .from("crm_users")
    .upsert({ id: adminId, email: ADMIN_EMAIL, full_name: "E2E Campaigns Admin", role: "super_admin", status: "active", locale: "en" }, { onConflict: "id" });
  if (profile.error) throw new Error(`temp admin profile: ${profile.error.message}`);
});

test.afterAll(async () => {
  const campaigns = await db.from("crm_campaigns").select("id").like("name", `${NAME}%`);
  const ids = (campaigns.data ?? []).map((c) => c.id as string);
  if (ids.length) {
    await db.from("crm_campaign_recipients").delete().in("campaign_id", ids);
    await db.from("crm_campaign_templates").delete().in("campaign_id", ids);
    await db.from("crm_campaigns").delete().in("id", ids);
  }
  if (adminId) await db.from("crm_users").delete().eq("id", adminId);
  if (adminId) await db.auth.admin.deleteUser(adminId);
});

test("a rep without the campaigns permission sees no nav item and an access-denied page", async ({ page, baseURL }) => {
  await login(page, baseURL, DEMO_EMAILS.lucas, requireEnv("DEMO_PASSWORD"));
  await expect(page.getByRole("link", { name: "Campaigns", exact: true })).toHaveCount(0);
  await page.goto("/campaigns");
  await expect(page.getByRole("heading", { name: "Campaigns", exact: true })).toHaveCount(0);
  await expect(page.getByText("You do not have access", { exact: false })).toBeVisible();
});

for (const viewport of [{ width: 1280, height: 800 }, { width: 375, height: 800 }]) {
  test(`super_admin creates a draft, previews the audience and saves an English template at ${viewport.width}px`, async ({ page, baseURL }) => {
    await page.setViewportSize(viewport);
    await login(page, baseURL, ADMIN_EMAIL, ADMIN_PASSWORD);
    const name = `${NAME} ${viewport.width}`;

    await page.goto("/campaigns");
    await expect(page.getByRole("heading", { name: "Campaigns", exact: true })).toBeVisible();
    await page.goto("/campaigns/new");
    await page.getByLabel("Name", { exact: true }).fill(name);

    // The audience preview answers with a plural-formatted count (no filters = every visible contact).
    await expect(page.getByTestId("audience-count")).toContainText(/recipient/);
    expect(Number((await page.getByTestId("audience-count").innerText()).match(/\d+/)?.[0] ?? "0")).toBeGreaterThan(0);

    await page.getByLabel("Subject").fill(`Hello ${RAND}`);
    await page.getByLabel("Message").fill("Hello {{firstName}}");
    await page.getByRole("button", { name: "Save draft" }).click();
    await page.waitForURL(/\/campaigns\/[0-9a-f-]{36}$/);

    await page.reload();
    await expect(page.getByLabel("Name", { exact: true })).toHaveValue(name);
    await expect(page.getByLabel("Subject")).toHaveValue(`Hello ${RAND}`);
    await expectNoHorizontalScroll(page);
  });
}
