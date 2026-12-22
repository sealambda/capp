import { expect, hydrated, hydrationProblems, italian, test } from "./fixtures.ts";

test("the language switcher changes what the server renders, without a hydration mismatch", async ({ page }) => {
  const problems = hydrationProblems(page);

  await page.goto("/");
  await hydrated(page);
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(page.getByRole("heading", { name: /One workspace per team/ })).toBeVisible();

  // Choosing a language sets the cookie and reloads the page.
  await page.getByRole("button", { name: "Language: English" }).click();
  await page.getByRole("menuitemradio", { name: "Italiano" }).click();
  await expect(page.locator("html")).toHaveAttribute("lang", "it");
  await hydrated(page);
  await expect(page.getByRole("heading", { name: /Uno spazio di lavoro per ogni team/ })).toBeVisible();

  await page.reload();
  await hydrated(page);
  await expect(page.locator("html")).toHaveAttribute("lang", "it");
  await expect(page.getByRole("button", { name: "Lingua: Italiano" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Crea un account" })).toBeVisible();

  // The Italian copy is in the HTML the server sent, not patched in by the browser afterwards.
  const html = await (await page.request.get("/")).text();
  expect(html).toContain('<html lang="it" dir="ltr">');
  expect(html).toContain("Uno spazio di lavoro per ogni team");

  expect(problems).toEqual([]);
});

test("an account created in Italian works in Italian, and its saved language follows it", async ({
  page,
  context,
  account,
  suffix,
}) => {
  const problems = hydrationProblems(page);
  const slug = `acme-${suffix}`;
  await context.addCookies([italian]);

  await test.step("sign up and create an organization in Italian", async () => {
    await page.goto("/auth/sign-up");
    await hydrated(page);
    await page.getByLabel("Email").fill("not-an-email");
    await page.getByLabel("Password").fill(account.password);
    await expect(page.getByText("Inserisci un indirizzo email valido")).toBeVisible();
    await page.getByLabel("Nome").fill(account.name);
    await page.getByLabel("Email").fill(account.email);
    await page.getByRole("button", { name: "Crea account" }).click();
    await expect(page.getByRole("heading", { name: "Crea la tua prima organizzazione" })).toBeVisible();
    await page.getByLabel("Nome dell’organizzazione").fill(`Acme ${suffix}`);
    await page.getByRole("button", { name: "Crea organizzazione" }).click();
    await expect(page).toHaveURL(`/org/${slug}/bookkeeping`);
  });

  await test.step("an /api/rpc mutation works with the Italian cookie", async () => {
    await hydrated(page);
    await page.getByRole("link", { name: "Rubrica" }).click();
    await hydrated(page);
    await page.getByRole("button", { name: "Aggiungi" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Nome", { exact: true }).fill("Ines");
    await dialog.getByLabel("Cognome", { exact: true }).fill("Istruttrice");
    await dialog.getByRole("button", { name: "Istruttore" }).click();
    const created = page.waitForResponse((response) => response.url().includes("/api/rpc/directory/createParty"));
    await dialog.getByRole("button", { name: "Aggiungi" }).click();
    expect((await created).status()).toBe(200);
    await expect(page.getByText("Ines Istruttrice aggiunto")).toBeVisible();
    await page.getByRole("link", { name: "Contabilità" }).click();
  });

  await test.step("switching in the account menu saves the language on the user", async () => {
    await page.getByRole("button", { name: "Menu account" }).click();
    const saved = page.waitForResponse((response) => response.url().includes("/api/rpc/user/updateLocale"));
    await page.getByRole("menuitemradio", { name: "English" }).click();
    expect((await saved).status()).toBe(200);
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await hydrated(page);
    await expect(page.getByRole("heading", { name: "Bookkeeping" })).toBeVisible();
  });

  await test.step("signing in from an Italian browser brings the saved English back", async () => {
    await page.getByRole("button", { name: "Account menu" }).click();
    await page.getByRole("menuitem", { name: "Sign out" }).click();
    await expect(page.getByRole("heading", { name: /One workspace per team/ })).toBeVisible();
    await context.addCookies([italian]);
    await page.goto("/auth/sign-in");
    await expect(page.locator("html")).toHaveAttribute("lang", "it");
    await hydrated(page);
    await page.getByRole("tab", { name: "Password" }).click();
    const panel = page.getByRole("tabpanel", { name: "Password" });
    await panel.getByLabel("Email").fill(account.email);
    await panel.getByLabel("Password").fill(account.password);
    await panel.getByRole("button", { name: "Accedi" }).click();
    await expect(page).toHaveURL(`/org/${slug}/bookkeeping`);
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await hydrated(page);
    await expect(page.getByRole("heading", { name: "Bookkeeping" })).toBeVisible();
  });

  expect(problems).toEqual([]);
});

// The Workers-pool test (apps/web/test/i18n.test.ts) cannot load the real entry, so the built
// Worker is checked here too: full server renders, interleaved, each in its own language.
test("concurrent requests to the Worker never bleed locales", async ({ request }) => {
  const title = { en: "<h1>Sign in</h1>", it: "<h1>Accedi</h1>" };
  const pages = await Promise.all(
    Array.from({ length: 40 }, async (_, index) => {
      const locale = index % 2 ? "it" : "en";
      const headers: Record<string, string> =
        index % 4 < 2 ? { cookie: `PARAGLIDE_LOCALE=${locale}` } : { "accept-language": locale };
      return { locale, html: await (await request.get("/auth/sign-in", { headers })).text() } as const;
    }),
  );
  for (const { locale, html } of pages) {
    expect(html).toContain(`<html lang="${locale}" dir="ltr">`);
    expect(html).toContain(title[locale]);
  }
});
