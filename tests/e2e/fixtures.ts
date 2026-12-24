import { test as base, type Cookie, expect, type Page } from "@playwright/test";

type Account = { name: string; email: string; password: string };

/** Seeded by `pnpm db:seed` (packages/db/src/seed.ts). */
export const alice: Account = { name: "Alice", email: "alice@example.com", password: "password123" };
/** The secretary (admin), an instructor (member) and a member with a personal area only, all of Acme. */
export const sara: Account = { name: "Sara", email: "sara@example.com", password: "password123" };
export const ivo: Account = { name: "Ivo", email: "ivo@example.com", password: "password123" };
export const marco: Account = { name: "Marco", email: "marco@example.com", password: "password123" };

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

/**
 * Sign-in is rate-limited, as it should be: three attempts per client, counted until ten seconds
 * pass without one. A refusal is waited out as the server asks.
 */
export async function signIn(page: Page, account: Account) {
  for (const lastTry of [false, true]) {
    await page.goto("/auth/sign-in");
    await hydrated(page);
    const passwordTab = page.getByRole("tab", { name: "Password" });
    if (await passwordTab.isVisible()) await passwordTab.click();
    const panel = (await passwordTab.isVisible()) ? page.getByRole("tabpanel", { name: "Password" }) : page;
    await panel.getByLabel("Email").fill(account.email);
    await panel.getByLabel("Password").fill(account.password);
    const answered = page.waitForResponse((response) => response.url().includes("/api/auth/sign-in/email"));
    await panel.getByRole("button", { name: "Sign in" }).click();
    const response = await answered;
    if (response.status() !== 429 || lastTry) return;
    await page.waitForTimeout(Number(response.headers()["x-retry-after"] ?? 10) * 1000 + 500);
  }
}

const sessions = new Map<string, Cookie[]>();

/** Switches to a seeded person of Acme. Each signs in once: after that their session cookies are put back. */
export async function signInAs(page: Page, account: Account, landing = "/org/acme/bookkeeping") {
  const context = page.context();
  await context.clearCookies();
  const cookies = sessions.get(account.email);
  if (cookies) {
    await context.addCookies(cookies);
  } else {
    await signIn(page, account);
    await expect(page).toHaveURL(/\/org\/acme\//);
    sessions.set(account.email, await context.cookies());
  }
  await page.goto(landing);
  await hydrated(page);
}

/** Finds a person in the directory and opens their balance. */
export async function openStatement(page: Page, name: string) {
  await page.goto("/org/acme/directory");
  await hydrated(page);
  await page.getByLabel("Search by name").fill(name);
  await page.getByRole("main").getByRole("link", { name, exact: true }).click();
  await expect(page.getByRole("heading", { name })).toBeVisible();
  await hydrated(page);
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
