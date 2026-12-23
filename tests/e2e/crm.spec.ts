import type { BrowserContext, Page } from "@playwright/test";
import { alice, expect, hydrated, signIn, test } from "./fixtures.ts";

const marco = { name: "Marco", email: "marco@example.com", password: "password123" };
const QUIET_MS = 10_000;
const sessions = new Map<string, Awaited<ReturnType<BrowserContext["cookies"]>>>();
let lastSignIn = 0;

test.afterAll(() => new Promise((resolve) => setTimeout(resolve, Math.max(0, lastSignIn + QUIET_MS - Date.now()))));

async function signInAs(page: Page, account: typeof alice, landing = "/org/acme/directory") {
  const context = page.context();
  await context.clearCookies();
  const cookies = sessions.get(account.email);
  if (cookies) {
    await context.addCookies(cookies);
  } else {
    for (const lastTry of [false, true]) {
      const answered = page.waitForResponse((response) => response.url().includes("/api/auth/sign-in/email"));
      await signIn(page, account);
      const response = await answered;
      if (response.status() !== 429 || lastTry) break;
      await page.waitForTimeout(Number(response.headers()["x-retry-after"] ?? 10) * 1000 + 500);
    }
    await expect(page).toHaveURL(/\/org\/acme\//);
    sessions.set(account.email, await context.cookies());
    lastSignIn = Date.now();
  }
  await page.goto(landing);
  await hydrated(page);
}

test("CRM: custom consent purpose on join form, decoupled preferred email in portal, and configurable segment export", async ({
  page,
  suffix,
}) => {
  const main = page.getByRole("main");
  const purposeCode = `clinic_${suffix.toLowerCase().replace(/[^a-z0-9]/g, "")}`;
  const purposeName = `Clinic alerts ${suffix}`;
  const preferredEmail = `marco.crm.${suffix.toLowerCase()}@example.com`;
  const segmentName = `CRM Base Offer ${suffix}`;

  await test.step("officer adds a configurable consent purpose in Settings", async () => {
    await signInAs(page, alice, "/org/acme/settings");
    const consentsCard = main.locator('[data-slot="card"]', {
      has: page.getByRole("button", { name: "Add consent purpose" }),
    });
    await consentsCard.getByLabel("Code").fill(purposeCode);
    await consentsCard.getByLabel("Label").fill(purposeName);
    await consentsCard.getByRole("button", { name: "Add consent purpose" }).click();
    await expect(main.getByText(purposeName)).toBeVisible();
  });

  await test.step("public join form renders the configured consent purpose", async () => {
    await page.context().clearCookies();
    await page.goto("/join/acme");
    await hydrated(page);
    await expect(page.getByRole("checkbox", { name: new RegExp(purposeName) })).toBeVisible();
  });

  await test.step("member sets a preferred contact email separate from sign-in email and opts in", async () => {
    await signInAs(page, marco, "/org/acme/me");
    await page.getByRole("tab", { name: "Profile" }).click();
    await expect(main.getByText("Sign-in email")).toBeVisible();
    await expect(main.getByText("marco@example.com")).toBeVisible();
    await main.getByRole("button", { name: "Add email" }).click();
    const emailInputs = main.getByRole("textbox", { name: /Email addresses/ });
    await emailInputs.last().fill(preferredEmail);
    await main.getByRole("checkbox", { name: new RegExp(purposeName) }).check();
    // Mark the newly added email as preferred.
    const newEmailRow = main
      .locator("div")
      .filter({ has: page.locator(`input[value="${preferredEmail}"]`) })
      .last();
    await newEmailRow.getByRole("checkbox", { name: "Preferred" }).check();
    await main.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByText("Saved")).toBeVisible();
  });

  await test.step("officer creates a configurable segment matching the consent and sees preferred email", async () => {
    await signInAs(page, alice, "/org/acme/directory/audiences");
    await page.getByLabel("Segment name").fill(segmentName);
    await page.getByRole("button", { name: "Add rule" }).click();
    await page.getByLabel("Rule type 1").selectOption("consent");
    await page.getByLabel("Consent purpose 1").selectOption(purposeCode);
    await expect(main.getByText(preferredEmail)).toBeVisible();
    await expect(main.getByText("≠ login")).toBeVisible();
    await page.getByRole("button", { name: "Save segment" }).click();
    await expect(page.getByText("Saved")).toBeVisible();
    await expect(main.getByRole("button", { name: new RegExp(segmentName) })).toBeVisible();
  });
});
