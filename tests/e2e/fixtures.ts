import { test as base, expect, type Page } from "@playwright/test";

type Account = { name: string; email: string; password: string };

/** Seeded by `pnpm db:seed` (packages/db/src/seed.ts). */
export const alice: Account = { name: "Alice", email: "alice@example.com", password: "password123" };

/** Resolves once React has hydrated the server-rendered page. Call it after `goto`/`reload`, before clicking. */
export const hydrated = (page: Page) => page.locator("body[data-hydrated]").waitFor();

/** The cookie that makes the server render in Italian. */
export const italian = { name: "PARAGLIDE_LOCALE", value: "it", url: "http://localhost:3000" };

/**
 * Collects what a hydration mismatch produces. The build under test is a production one, where
 * React reports it as "Minified React error #418" (and friends), not as a readable warning.
 */
export function hydrationProblems(page: Page) {
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => {
    const serious = message.type() === "error" || message.type() === "warning";
    if (serious && /hydrat|Minified React error/i.test(message.text())) problems.push(message.text());
  });
  return problems;
}

export async function signUp(page: Page, account: Account) {
  await page.goto("/auth/sign-up");
  await page.getByLabel("Name").fill(account.name);
  await page.getByLabel("Email").fill(account.email);
  await page.getByLabel("Password").fill(account.password);
  await page.getByRole("button", { name: "Create account" }).click();
}

export async function signIn(page: Page, account: Account) {
  await page.goto("/auth/sign-in");
  await hydrated(page);
  const passwordTab = page.getByRole("tab", { name: "Password" });
  if (await passwordTab.isVisible()) await passwordTab.click();
  const panel = (await passwordTab.isVisible()) ? page.getByRole("tabpanel", { name: "Password" }) : page;
  await panel.getByLabel("Email").fill(account.email);
  await panel.getByLabel("Password").fill(account.password);
  await panel.getByRole("button", { name: "Sign in" }).click();
}

export const test = base.extend<{ account: Account; suffix: string; cspViolations: string[] }>({
  /** Unique per test, so runs never collide in the shared local database. */
  suffix: async ({ page: _ }, use) => use(crypto.randomUUID().slice(0, 8)),
  /** Credentials for a user that does not exist yet. */
  account: async ({ suffix }, use) =>
    use({ name: "Taylor Tester", email: `taylor-${suffix}@example.com`, password: "correct-horse-battery" }),
  /** Every test fails if the browser reports a Content-Security-Policy violation. */
  cspViolations: [
    async ({ page }, use) => {
      const violations: string[] = [];
      page.on("console", (message) => {
        if (message.text().includes("Content Security Policy")) violations.push(message.text());
      });
      await use(violations);
      expect(violations).toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };
