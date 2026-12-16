// Contact capture through the real UI (needs the demo seed, DEMO_PASSWORD and the
// crm_events_capture migration). The intake is "Paste text" (no OCR in CI) and Atlas is
// expected to be not configured. A fixed fair is upserted (never deleted) for Lucas; each run
// captures a card with a random company so exact-match blocking never fires on reruns.
// Captured records stay (soft-delete only policy). Repeated at 375px.
import { randomBytes } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { expect, test, type Page } from "@playwright/test";
import { DEMO_EMAILS, requireEnv } from "../tests/support/env";

const EVENT_ID = "e2e0c0de-0000-4000-8000-000000000001";
const EVENT_NAME = "E2E Capture Fair";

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

test.beforeAll(async () => {
  db = createClient(requireEnv("NEXT_PUBLIC_SUPABASE_URL"), requireEnv("SUPABASE_SERVICE_ROLE_KEY"), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const lucas = await db.from("crm_users").select("id").eq("email", DEMO_EMAILS.lucas).single();
  if (lucas.error) throw new Error(`lucas: ${lucas.error.message}`);
  const event = await db.from("crm_events").upsert(
    {
      id: EVENT_ID,
      name: EVENT_NAME,
      type: "exhibition",
      country_code: "BR",
      owner_id: lucas.data.id,
      created_by: lucas.data.id,
      deleted_at: null,
    },
    { onConflict: "id" },
  );
  if (event.error) throw new Error(`event: ${event.error.message}`);
});

async function captureFlow(page: Page, baseURL: string | undefined) {
  const rand = randomBytes(4).toString("hex");
  const company = `E2E Capture ${rand} Ltda`;
  await login(page, baseURL, DEMO_EMAILS.lucas, requireEnv("DEMO_PASSWORD"));

  await page.goto("/capture");
  await expect(page.getByRole("heading", { name: "Capture contacts", level: 1 })).toBeVisible();
  await expectNoHorizontalScroll(page);
  await expect(page.getByTestId("capture-camera")).toHaveAttribute("capture", "environment");
  await expect(page.getByTestId("capture-upload")).toHaveAttribute("accept", "image/*");

  await page.locator("#capture-event").selectOption({ label: EVENT_NAME });

  await page.getByLabel("Paste text", { exact: true }).fill(
    `Marina Costa\nSales Director\n${company}\nmarina.${rand}@e2ecapture.example.com\nTel: +55 11 91234 5678`,
  );
  await page.getByRole("button", { name: "Paste text", exact: true }).click();

  // Review is always shown and editable; pin the fields so the heuristic parser cannot flake the flow.
  await expect(page.locator("#f-company")).toBeVisible();
  await page.locator("#f-company").fill(company);
  await page.locator("#f-firstName").fill("Marina");
  await page.locator("#f-lastName").fill(`Costa${rand}`);
  await page.locator("#f-country").fill("BR");
  await expectNoHorizontalScroll(page);

  // Atlas is not configured here, so it must not block saving.
  await expect(page.getByText("Pick a company in Atlas")).toHaveCount(0);
  const save = page.getByRole("button", { name: "Save", exact: true });
  await expect(save).toBeEnabled();
  await save.click();
  await expect(page.getByText("Saved.", { exact: true })).toBeVisible();
  await expectNoHorizontalScroll(page);

  await page.getByRole("link", { name: "Open event" }).click();
  await page.waitForURL(new RegExp(`/events/${EVENT_ID}`));
  await expect(page.getByRole("heading", { name: EVENT_NAME, level: 1 })).toBeVisible();
  await expect(page.getByText(company).first()).toBeVisible();
  await expectNoHorizontalScroll(page);

  await page.goto("/events");
  await expect(page.getByRole("link", { name: EVENT_NAME })).toBeVisible();
  await expectNoHorizontalScroll(page);
}

test.describe.serial("contact capture and events", () => {
  test("paste a card, review, save to an event", async ({ page, baseURL }) => {
    await captureFlow(page, baseURL);
  });

  test.describe("mobile 375px", () => {
    test.use({ viewport: { width: 375, height: 812 } });

    test("capture flow fits and works", async ({ page, baseURL }) => {
      await captureFlow(page, baseURL);
    });
  });
});
