// Forecast page (needs the demo seed and DEMO_PASSWORD). Two open opportunities owned by
// Lucas are upserted with fixed ids and close dates in the next two months; they are
// soft-deleted afterwards (never hard-deleted). No built-in role lacks opportunities view,
// so the access-denied case is not covered (it would need a custom role fixture).
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { expect, test, type Page } from "@playwright/test";
import { DEMO_EMAILS, requireEnv } from "../tests/support/env";

const FIXTURES = [
  { id: "e2e0f0ec-0000-4000-8000-000000000001", name: "E2E Forecast Next Month", monthOffset: 1, amount: 1000, probability: 50 },
  { id: "e2e0f0ec-0000-4000-8000-000000000002", name: "E2E Forecast In Two Months", monthOffset: 2, amount: 2000, probability: 25 },
];

let db: SupabaseClient;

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

function closeDate(monthOffset: number) {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + monthOffset, 15)).toISOString().slice(0, 10);
}

test.beforeAll(async () => {
  db = createClient(requireEnv("NEXT_PUBLIC_SUPABASE_URL"), requireEnv("SUPABASE_SERVICE_ROLE_KEY"), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const lucas = await db.from("crm_users").select("id").eq("email", DEMO_EMAILS.lucas).single();
  if (lucas.error) throw new Error(`lucas: ${lucas.error.message}`);
  const base = await db
    .from("crm_opportunities")
    .select("account_id, pipeline_id")
    .eq("owner_id", lucas.data.id)
    .is("deleted_at", null)
    .limit(1)
    .single();
  if (base.error) throw new Error(`base opportunity: ${base.error.message}`);
  const stage = await db
    .from("crm_pipeline_stages")
    .select("id")
    .eq("pipeline_id", base.data.pipeline_id)
    .eq("kind", "open")
    .limit(1)
    .single();
  if (stage.error) throw new Error(`open stage: ${stage.error.message}`);

  const up = await db.from("crm_opportunities").upsert(
    FIXTURES.map((f) => ({
      id: f.id,
      name: f.name,
      account_id: base.data.account_id,
      pipeline_id: base.data.pipeline_id,
      stage_id: stage.data.id,
      owner_id: lucas.data.id,
      created_by: lucas.data.id,
      amount: f.amount,
      currency: "USD",
      probability: f.probability,
      close_date: closeDate(f.monthOffset),
      deleted_at: null,
    })),
    { onConflict: "id" },
  );
  if (up.error) throw new Error(`fixtures: ${up.error.message}`);
});

test.afterAll(async () => {
  await db
    .from("crm_opportunities")
    .update({ deleted_at: new Date().toISOString() })
    .in("id", FIXTURES.map((f) => f.id));
});

const monthButtons = (page: Page) => page.getByRole("navigation", { name: "Close months" }).getByRole("button");

async function openForecast(page: Page, baseURL: string | undefined) {
  await login(page, baseURL, DEMO_EMAILS.lucas, requireEnv("DEMO_PASSWORD"));
  await page.goto("/forecasting");
  await expect(page.getByRole("heading", { name: "Forecast", level: 1 })).toBeVisible();
  await expect(monthButtons(page)).toHaveCount(12);
}

test.describe("forecasting", () => {
  test("loads 12 months, drills down, toggles group and metric", async ({ page, baseURL }) => {
    await openForecast(page, baseURL);
    await expectNoHorizontalScroll(page);

    await monthButtons(page).nth(1).click();
    const drill = page.getByTestId("forecast-drilldown");
    await expect(drill).toBeVisible();
    await expect(drill.getByText(FIXTURES[0].name)).toBeVisible();
    await drill.getByRole("button", { name: "Close" }).click();
    await expect(drill).toBeHidden();

    await page.getByRole("button", { name: "Product category" }).click();
    await expect(page).toHaveURL(/group=category/);
    await expect(monthButtons(page)).toHaveCount(12);
    await page.getByRole("button", { name: "Weighted" }).click();
    await expect(page).toHaveURL(/metric=weighted/);
    await page.getByRole("button", { name: "Total", exact: true }).click();
    await expect(page).not.toHaveURL(/metric=weighted/);
  });

  test.describe("mobile 375px", () => {
    test.use({ viewport: { width: 375, height: 812 } });

    test("fits without horizontal scroll, including the drill-down", async ({ page, baseURL }) => {
      await openForecast(page, baseURL);
      await expectNoHorizontalScroll(page);
      await monthButtons(page).nth(1).click();
      await expect(page.getByTestId("forecast-drilldown")).toBeVisible();
      await expectNoHorizontalScroll(page);
    });
  });
});
